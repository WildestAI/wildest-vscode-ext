import * as assert from 'assert';
import { formatProjectProgressReport } from '../utils/projectProgressReport';
import { ProgressTimeline } from '../utils/progressTimeline';

suite('formatProjectProgressReport', () => {
	test('renders local-only attention and linkable deterministic evidence', () => {
		const report = formatProjectProgressReport({
			version: 1,
			privacy: 'local-only',
			repositories: [{ id: 'extension', name: 'wildest-vscode-ext', branch: 'feature/progress' }],
			activeRepositoryId: 'extension',
			attention: [{ eventId: 'worktree:extension', reason: 'uncommitted-changes' }],
			events: [
				{
					id: 'worktree:extension', repositoryId: 'extension', kind: 'working-tree', occurredAt: '2026-12-05T03:30:00.000Z',
					summary: '2 uncommitted changes', links: {},
				},
				{
					id: 'commit:extension:abc123', repositoryId: 'extension', kind: 'commit', occurredAt: '2026-12-05T03:00:00.000Z',
					summary: 'Add deterministic project progress',
					links: { commit: 'abc123', graphFocus: { commit: 'abc123', paths: ['src/extension.ts'] } },
				},
			],
		} satisfies ProgressTimeline);

		assert.match(report, /^WildestAI Project Progress \(local-only\)/);
		assert.match(report, /Active repository: wildest-vscode-ext \(feature\/progress\)/);
		assert.match(report, /Repositories: wildest-vscode-ext \(feature\/progress\)/);
		assert.match(report, /2 uncommitted changes \(uncommitted changes\)/);
		assert.match(report, /commit abc123; DiffGraph abc123; DiffGraph paths src\/extension\.ts/);
		assert.ok(!report.includes('http://'));
	});

	test('uses explicit empty-state text without inferring task status', () => {
		const report = formatProjectProgressReport({
			version: 1,
			privacy: 'local-only',
			repositories: [],
			attention: [],
			events: [],
		} satisfies ProgressTimeline);

		assert.match(report, /Nothing currently needs attention from observed local evidence/);
		assert.match(report, /No local Git evidence is available yet/);
	});
});
