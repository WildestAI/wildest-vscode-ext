// Copyright (C) 2025  Wildest AI
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { GitCommandError, GitService } from '../services/GitService';

suite('GitService Test Suite', () => {
	test('selects the active editor repository without crossing path-prefix boundaries', () => {
		const repositories = [
			{ repository: {} as any, repoRoot: '/workspace/api' },
			{ repository: {} as any, repoRoot: '/workspace/api-client' },
		];

		assert.strictEqual(
			GitService.findRepositoryForPath(repositories, '/workspace/api-client/src/index.ts')?.repoRoot,
			'/workspace/api-client',
		);
		assert.strictEqual(
			GitService.findRepositoryForPath(repositories, '/workspace/apiary/src/index.ts'),
			undefined,
		);
	});

	test('selects the most-specific nested repository for the active editor', () => {
		const repositories = [
			{ repository: {} as any, repoRoot: '/workspace' },
			{ repository: {} as any, repoRoot: '/workspace/packages/extension' },
		];

		assert.strictEqual(
			GitService.findRepositoryForPath(repositories, '/workspace/packages/extension/src/extension.ts')?.repoRoot,
			'/workspace/packages/extension',
		);
	});

	test('reads history through native Git without the bundled wild CLI', async () => {
		const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-'));
		try {
			execFileSync('git', ['init', '--quiet', repoRoot]);
			execFileSync('git', ['config', 'user.name', 'Wildest test'], { cwd: repoRoot });
			execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoRoot });
			await fs.writeFile(path.join(repoRoot, 'history.txt'), 'initial\n');
			execFileSync('git', ['add', 'history.txt'], { cwd: repoRoot });
			execFileSync('git', ['commit', '--quiet', '-m', 'Native history'], { cwd: repoRoot });

			const output = await GitService.runGit(repoRoot, ['log', '-n', '1', '--format=%s']);
			assert.strictEqual(output.trim(), 'Native history');
		} finally {
			await fs.rm(repoRoot, { recursive: true, force: true });
		}
	});

	test('retains the Git exit status when a command fails', async () => {
		const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-'));
		try {
			execFileSync('git', ['init', '--quiet', repoRoot]);
			execFileSync('git', ['config', 'user.name', 'Wildest test'], { cwd: repoRoot });
			execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repoRoot });
			await fs.writeFile(path.join(repoRoot, 'initial.txt'), 'initial\n');
			execFileSync('git', ['add', 'initial.txt'], { cwd: repoRoot });
			execFileSync('git', ['commit', '--quiet', '-m', 'Initial commit'], { cwd: repoRoot });
			execFileSync('git', ['checkout', '--detach', '--quiet'], { cwd: repoRoot });

			await assert.rejects(
				GitService.runGit(repoRoot, ['symbolic-ref', '--quiet', 'HEAD']),
				(error: unknown) => error instanceof GitCommandError && error.exitCode === 1,
			);
		} finally {
			await fs.rm(repoRoot, { recursive: true, force: true });
		}
	});

	test('fingerprints an untracked repository-root filename beginning with two dots', async () => {
		const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-'));
		try {
			execFileSync('git', ['init', '--quiet', repoRoot]);
			await fs.writeFile(path.join(repoRoot, '..notes'), 'untracked content');

			const initialFingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);
			await fs.writeFile(path.join(repoRoot, '..notes'), 'updated untracked content');
			const updatedFingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);

			assert.match(initialFingerprint, /^[a-f0-9]{64}$/);
			assert.notStrictEqual(updatedFingerprint, initialFingerprint);
		} finally {
			await fs.rm(repoRoot, { recursive: true, force: true });
		}
	});

	test('fingerprints an untracked symlink by its link target without reading its destination', async () => {
		const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-'));
		const externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-external-'));
		try {
			execFileSync('git', ['init', '--quiet', repoRoot]);
			const firstTarget = path.join(externalRoot, 'first.txt');
			const secondTarget = path.join(externalRoot, 'second.txt');
			await fs.writeFile(firstTarget, 'first external content');
			await fs.writeFile(secondTarget, 'second external content');
			const linkPath = path.join(repoRoot, 'outside-link');
			await fs.symlink(firstTarget, linkPath);

			const initialFingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);
			await fs.writeFile(firstTarget, 'changed external content');
			const unchangedLinkFingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);
			await fs.unlink(linkPath);
			await fs.symlink(secondTarget, linkPath);
			const changedLinkFingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);

			assert.strictEqual(unchangedLinkFingerprint, initialFingerprint, 'external destination bytes must not affect the worktree fingerprint');
			assert.notStrictEqual(changedLinkFingerprint, initialFingerprint, 'the link target itself is part of the worktree input');
		} finally {
			await fs.rm(repoRoot, { recursive: true, force: true });
			await fs.rm(externalRoot, { recursive: true, force: true });
		}
	});

	test('fingerprints binary diffs larger than the previous exec buffer limit', async function () {
		this.timeout(10_000);
		const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'wildest-git-service-'));
		try {
			execFileSync('git', ['init', '--quiet', repoRoot]);
			const largeFile = path.join(repoRoot, 'large.txt');
			await fs.writeFile(largeFile, 'baseline\n');
			execFileSync('git', ['add', 'large.txt'], { cwd: repoRoot });
			await fs.writeFile(largeFile, 'x'.repeat(21 * 1024 * 1024));

			const fingerprint = await GitService.getDiffContentFingerprint(repoRoot, false);

			assert.match(fingerprint, /^[a-f0-9]{64}$/);
		} finally {
			await fs.rm(repoRoot, { recursive: true, force: true });
		}
	});
});
