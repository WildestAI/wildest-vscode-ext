import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs/promises';
import { createReadStream } from 'fs';
import { createHash } from 'crypto';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { GitInfo } from '../utils/types';

const execFileAsync = promisify(execFile);

/** Raised when a local Git process is stopped because its view was refreshed. */
export class GitCommandCancelledError extends Error {
	public constructor() {
		super('Git operation was cancelled.');
		this.name = 'GitCommandCancelledError';
	}
}

/** A failed local Git command, retaining its process exit status for callers. */
export class GitCommandError extends Error {
	public constructor(public readonly exitCode: number | null, message: string) {
		super(message);
		this.name = 'GitCommandError';
	}
}

export class GitService {
	private static gitAPI: any;
	private static initializationPromise: Promise<void> | undefined;
	private static stateChangeDisposable: vscode.Disposable | undefined;

	private static async waitForGitInitialization(maxAttempts: number = 10, delayMs: number = 1000): Promise<void> {
		if (!this.initializationPromise) {
			this.initializationPromise = this.performGitInitialization(maxAttempts, delayMs);
		}

		return this.initializationPromise;
	}

	private static async performGitInitialization(maxAttempts: number, delayMs: number): Promise<void> {
		const gitExtension = vscode.extensions.getExtension('vscode.git');
		if (!gitExtension) {
			throw new Error('Git extension not found. Please ensure Git is enabled in VS Code.');
		}

		// Activate the extension if it's not already active
		if (!gitExtension.isActive) {
			await gitExtension.activate();
		}

		this.gitAPI = gitExtension.exports.getAPI(1);

		// Dispose previous subscription to prevent memory leaks on re-initialization
		this.stateChangeDisposable?.dispose();

		// Subscribe to repository change events
		this.stateChangeDisposable = this.gitAPI.onDidChangeState(() => {
			// TODO: Future feature - Auto-generate wild diff on git state changes (behind feature flag)
			// When implementing:
			// 1. Add a VSCode extension setting for enabling auto-diff generation
			// 2. Check the feature flag from extension settings
			// 3. If enabled, trigger CliService.generateDiff() for affected repositories
		});

		let attempts = 0;
		const checkRepositories = async (): Promise<void> => {
			if (this.gitAPI.repositories.length > 0) {
				return;
			}

			if (attempts >= maxAttempts) {
				throw new Error('Timeout waiting for Git repositories to be initialized.');
			}

			attempts++;
			await new Promise(r => setTimeout(r, delayMs));
			await checkRepositories();
		};

		await checkRepositories();
	}

	public static async getRepositories(): Promise<GitInfo[]> {
		try {
			await this.waitForGitInitialization();

			if (!this.gitAPI?.repositories?.length) {
				throw new Error('No Git repositories found in the workspace.');
			}

			return this.gitAPI.repositories.map((repository: any) => {
				const repoRoot = repository.rootUri.fsPath;
				return { repository, repoRoot };
			});
		} catch (error) {
			if (error instanceof Error) {
				throw error;
			}
			throw new Error('Failed to get Git repositories');
		}
	}

	/**
	 * Subscribe to the built-in Git extension's repository-state notifications.
	 * These notifications include ref updates (such as fetches) and do not honor
	 * a user's workspace file-watcher exclusions.
	 */
	public static async onDidChangeRepositoryState(
		repoRoot: string,
		listener: () => void,
	): Promise<vscode.Disposable | undefined> {
		await this.waitForGitInitialization();
		const repository = this.gitAPI?.repositories?.find((candidate: any) => candidate.rootUri?.fsPath === repoRoot);
		return repository?.state?.onDidChange?.(listener);
	}

	/**
	 * Run a local Git command without depending on the bundled wild CLI.
	 * History remains available while the CLI is unavailable or being upgraded.
	 */
	public static async runGit(
		repoRoot: string,
		args: string[],
		cancellationToken?: vscode.CancellationToken,
	): Promise<string> {
		if (cancellationToken?.isCancellationRequested) {
			throw new GitCommandCancelledError();
		}

		return new Promise<string>((resolve, reject) => {
			const child = spawn('git', args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
			let stdout = '';
			let stderr = '';
			let settled = false;
			let cancellationSubscription: vscode.Disposable | undefined;
			const settle = (error?: Error) => {
				if (settled) { return; }
				settled = true;
				cancellationSubscription?.dispose();
				error ? reject(error) : resolve(stdout);
			};

			child.stdout.setEncoding('utf8');
			child.stderr.setEncoding('utf8');
			child.stdout.on('data', (data: string) => { stdout += data; });
			child.stderr.on('data', (data: string) => { stderr += data; });
			child.on('error', error => settle(error));
			child.on('close', code => {
				if (code === 0) {
					settle();
				} else {
					settle(new GitCommandError(code, stderr.trim() || `git exited with status ${code}`));
				}
			});
			cancellationSubscription = cancellationToken?.onCancellationRequested(() => {
				child.kill();
				settle(new GitCommandCancelledError());
			});
		});
	}

	/**
	 * Get repository path from parameter or user selection
	 */
	public static async getRepositoryPath(treeItemOrRepoPath?: string | { repoPath: string }): Promise<string | undefined> {
		// Extract repoPath from parameter (string or tree item object)
		const repoPath = typeof treeItemOrRepoPath === 'string' ? treeItemOrRepoPath : treeItemOrRepoPath?.repoPath;

		if (repoPath) {
			return repoPath;
		}

		// No repoPath provided, show quick pick for user to select
		let repositories: GitInfo[] = [];
		try {
			repositories = await this.getRepositories();
		} catch (err: any) {
			vscode.window.showErrorMessage(err?.message ?? 'No Git repositories found');
			return undefined;
		}

		if (repositories.length === 0) {
			vscode.window.showErrorMessage('No Git repositories found');
			return undefined;
		}

		if (repositories.length === 1) {
			return repositories[0].repoRoot;
		}

		const activeEditor = vscode.window.activeTextEditor;
		const activeRepository = activeEditor?.document.uri.scheme === 'file'
			? this.findRepositoryForPath(repositories, activeEditor.document.uri.fsPath)
			: undefined;
		if (activeRepository) {
			return activeRepository.repoRoot;
		}

		// No active editor belongs to a workspace repository, so ask rather than
		// silently selecting the first repository in a multi-root workspace.
		interface RepoQuickPickItem extends vscode.QuickPickItem {
			repoPath: string;
		}
		const quickPickItems: RepoQuickPickItem[] = repositories.map(repo => ({
			label: path.basename(repo.repoRoot),
			description: repo.repoRoot,
			repoPath: repo.repoRoot
		}));

		const selected = await vscode.window.showQuickPick<RepoQuickPickItem>(quickPickItems, {
			placeHolder: 'Select a repository'
		});

		return selected?.repoPath;
	}

	/**
	 * Find the most-specific repository containing a local file. A path prefix
	 * comparison would incorrectly treat `/workspace/api-client` as belonging to
	 * `/workspace/api`; path.relative keeps repository boundaries intact.
	 */
	public static findRepositoryForPath(repositories: GitInfo[], filePath: string): GitInfo | undefined {
		const matches = repositories.filter(({ repoRoot }) => {
			const relativePath = path.relative(repoRoot, filePath);
			return relativePath === '' || (
				relativePath !== '..' &&
				!relativePath.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(relativePath)
			);
		});

		return matches.sort((left, right) => right.repoRoot.length - left.repoRoot.length)[0];
	}

	/**
	 * Return a content address for the exact input to a staged or unstaged
	 * DiffGraph. Git's binary diff preserves mode, rename, and blob changes;
	 * unstaged fingerprints additionally include untracked file bytes because
	 * the CLI represents those snapshots too.
	 */
	public static async getDiffContentFingerprint(repoRoot: string, staged: boolean): Promise<string> {
		const args = ['diff', '--binary', '--no-ext-diff'];
		if (staged) {
			args.push('--cached');
		}
		const hash = createHash('sha256');
		hash.update(staged ? 'staged\0' : 'unstaged\0');
		await this.hashGitDiff(repoRoot, args, hash);

		if (!staged) {
			const { stdout: untracked } = await execFileAsync(
				'git', ['ls-files', '--others', '--exclude-standard', '-z'],
				{ cwd: repoRoot, encoding: 'buffer', maxBuffer: 20 * 1024 * 1024 }
			);
			for (const relativePath of (untracked as Buffer).toString('utf8').split('\0').filter(Boolean).sort()) {
				const filePath = path.resolve(repoRoot, relativePath);
				const relativeToRepo = path.relative(repoRoot, filePath);
				if (
					relativeToRepo === '..' ||
					relativeToRepo.startsWith(`..${path.sep}`) ||
					path.isAbsolute(relativeToRepo)
				) {
					throw new Error(`Git returned an untracked path outside the repository: ${relativePath}`);
				}
				hash.update(relativePath);
				hash.update('\0');
				const stats = await fs.lstat(filePath);
				if (stats.isSymbolicLink()) {
					// Preserve the link itself as Git does. Following an untracked link
					// could read a file outside the repository and would make this cache
					// key depend on content the worktree does not own.
					hash.update('symlink\0');
					hash.update(await fs.readlink(filePath));
				} else {
					hash.update('file\0');
					for await (const chunk of createReadStream(filePath)) {
						hash.update(chunk);
					}
				}
				hash.update('\0');
			}
		}

		return hash.digest('hex');
	}

	/** Stream Git's binary diff directly into a hash to avoid a fixed output limit. */
	private static async hashGitDiff(repoRoot: string, args: string[], hash: ReturnType<typeof createHash>): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			const child = spawn('git', args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
			let stderr = '';
			child.stdout.on('data', (chunk: Buffer) => hash.update(chunk));
			child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
			child.once('error', reject);
			child.once('close', (code) => {
				if (code === 0) {
					resolve();
				} else {
					reject(new Error(`git ${args.join(' ')} failed with exit code ${code}: ${stderr.trim()}`));
				}
			});
		});
	}
}
