import * as assert from 'assert';
import {
	collectProgressTimeline,
	countWorkingTreeChanges,
	LocalGitRunner,
} from '../services/ProjectProgressService';
import { GitCommandError } from '../services/GitService';

suite('ProjectProgressService', () => {
	test('counts porcelain records without double-counting rename source paths', () => {
		const porcelain = [
			'M  src/changed.ts',
			'R  src/new-name.ts',
			' M src/old-name.ts',
			' T src/type-changed.ts',
			'T  src/other-type-change.ts',
			'?? untracked.ts',
		].join('\0') + '\0';

		assert.strictEqual(countWorkingTreeChanges(porcelain), 5);
	});

	test('collects native-Git commit and working-tree evidence across repositories', async () => {
		const calls: Array<{ repoRoot: string; args: string[] }> = [];
		const runGit: LocalGitRunner = async (repoRoot, args) => {
			calls.push({ repoRoot, args });
			if (args[0] === 'log') {
				return repoRoot === '/workspace/app'
					? ['app-head', '2026-11-19T15:30:00Z', 'Implement local progress'].join('\0')
					: ['docs-head', '2026-11-19T15:00:00Z', 'Document workflow'].join('\0');
			}
			if (args[0] === 'symbolic-ref') {
				return repoRoot === '/workspace/app' ? 'refs/heads/feature/progress\u00a0\n' : 'refs/heads/main\n';
			}
			return repoRoot === '/workspace/app'
				? ' M src/extension.ts\0?? notes.md\0'
				: '';
		};

		const timeline = await collectProgressTimeline(
			[
				{ repoRoot: '/workspace/app', name: 'app' },
				{ repoRoot: '/workspace/docs', name: 'docs' },
			],
			runGit,
			() => new Date('2026-11-19T15:31:00Z'),
		);

		assert.deepStrictEqual(calls, [
			{ repoRoot: '/workspace/app', args: ['log', '-1', '--format=%H%x00%aI%x00%s'] },
			{ repoRoot: '/workspace/app', args: ['status', '--porcelain=v1', '-z'] },
			{ repoRoot: '/workspace/app', args: ['symbolic-ref', '--quiet', 'HEAD'] },
			{ repoRoot: '/workspace/docs', args: ['log', '-1', '--format=%H%x00%aI%x00%s'] },
			{ repoRoot: '/workspace/docs', args: ['status', '--porcelain=v1', '-z'] },
			{ repoRoot: '/workspace/docs', args: ['symbolic-ref', '--quiet', 'HEAD'] },
		]);
		assert.strictEqual(timeline.privacy, 'local-only');
		assert.strictEqual(timeline.activeRepositoryId, encodeURIComponent('/workspace/app'));
		assert.deepStrictEqual(timeline.repositories, [
			{ id: encodeURIComponent('/workspace/app'), name: 'app', branch: 'feature/progress\u00a0' },
			{ id: encodeURIComponent('/workspace/docs'), name: 'docs', branch: 'main' },
		]);
		assert.deepStrictEqual(timeline.events.map(event => [event.kind, event.summary]), [
			['working-tree', '2 uncommitted changes'],
			['commit', 'Implement local progress'],
			['commit', 'Document workflow'],
		]);
		assert.deepStrictEqual(timeline.attention, [{
			eventId: `worktree:${encodeURIComponent('/workspace/app')}`,
			reason: 'uncommitted-changes',
		}]);
	});

	test('keeps repositories with no commits visible while recording dirty evidence', async () => {
		const calls: string[] = [];
		const timeline = await collectProgressTimeline(
			[{ repoRoot: '/workspace/new', name: 'new' }],
			async (_repoRoot, args) => {
				calls.push(args[0]);
				if (args[0] === 'log') {
					throw new Error("fatal: your current branch 'main' does not have any commits yet");
				}
				if (args[0] === 'symbolic-ref') {
					return 'refs/heads/main\n';
				}
				return '?? README.md\0';
			},
			() => new Date('2026-11-19T15:31:00Z'),
		);

		assert.deepStrictEqual(calls, ['log', 'status', 'symbolic-ref']);
		assert.deepStrictEqual(timeline.repositories, [{ id: encodeURIComponent('/workspace/new'), name: 'new', branch: 'main' }]);
		assert.deepStrictEqual(timeline.events.map(event => event.kind), ['working-tree']);
	});

	test('propagates Git errors other than an unborn HEAD', async () => {
		await assert.rejects(
			collectProgressTimeline(
				[{ repoRoot: '/workspace/broken', name: 'broken' }],
				async () => { throw new Error('fatal: not a git repository'); },
			),
			/fatal: not a git repository/,
		);
	});

	test('keeps detached and non-local symbolic HEADs branchless', async () => {
		const detached = await collectProgressTimeline(
			[{ repoRoot: '/workspace/detached', name: 'detached' }],
			async (_repoRoot, args) => {
				if (args[0] === 'log') { return ['head', '2026-11-19T15:30:00Z', 'Detached'].join('\0'); }
				if (args[0] === 'symbolic-ref') { throw new GitCommandError(1, 'warning: deprecated setting'); }
				return '';
			},
		);
		assert.deepStrictEqual(detached.repositories, [{ id: encodeURIComponent('/workspace/detached'), name: 'detached', branch: undefined }]);

		const remoteHead = await collectProgressTimeline(
			[{ repoRoot: '/workspace/remote-head', name: 'remote-head' }],
			async (_repoRoot, args) => {
				if (args[0] === 'log') { return ['head', '2026-11-19T15:30:00Z', 'Remote'].join('\0'); }
				if (args[0] === 'symbolic-ref') { return 'refs/remotes/origin/main\n'; }
				return '';
			},
		);
		assert.deepStrictEqual(remoteHead.repositories, [{ id: encodeURIComponent('/workspace/remote-head'), name: 'remote-head', branch: undefined }]);

		await assert.rejects(
			collectProgressTimeline(
				[{ repoRoot: '/workspace/failing', name: 'failing' }],
				async (_repoRoot, args) => {
					if (args[0] === 'log') { return ['head', '2026-11-19T15:30:00Z', 'Failure'].join('\0'); }
					if (args[0] === 'symbolic-ref') { throw new GitCommandError(128, 'fatal: broken HEAD'); }
					return '';
				},
			),
			/fatal: broken HEAD/,
		);
	});

	test('uses the fallback for blank commit subjects and trims ordinary subjects', async () => {
		const timeline = await collectProgressTimeline(
			[{ repoRoot: '/workspace/app', name: 'app' }],
			async (_repoRoot, args) => args[0] === 'log'
				? ['head', '2026-11-19T15:30:00Z', '  Shipped evidence  \n'].join('\0')
				: '',
		);
		assert.strictEqual(timeline.events[0].summary, 'Shipped evidence');

		const blankSubject = await collectProgressTimeline(
			[{ repoRoot: '/workspace/blank', name: 'blank' }],
			async (_repoRoot, args) => args[0] === 'log'
				? ['head', '2026-11-19T15:30:00Z', '\n'].join('\0')
				: '',
		);
		assert.strictEqual(blankSubject.events[0].summary, 'Commit with no subject');
	});
});
