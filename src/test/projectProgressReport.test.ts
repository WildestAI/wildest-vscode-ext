import * as assert from 'assert';
import { formatProjectProgressReport } from '../utils/projectProgressReport';
import { buildProgressTimeline } from '../utils/progressTimeline';

suite('project progress report', () => {
	test('renders local-only observed evidence and actionable attention', () => {
		const report = formatProjectProgressReport(buildProgressTimeline({
			repositories: [{ id: 'app', name: 'app' }],
			events: [
				{ id: 'commit:app:abc123', repositoryId: 'app', kind: 'commit', occurredAt: '2026-12-05T15:00:00Z', summary: 'Add progress view', links: { commit: 'abc123' } },
				{ id: 'worktree:app', repositoryId: 'app', kind: 'working-tree', occurredAt: '2026-12-05T15:01:00Z', summary: '1 uncommitted change', links: {} },
			],
		}));

		assert.match(report, /^WildestAI local project progress/m);
		assert.match(report, /Privacy: local-only/);
		assert.match(report, /Needs attention: uncommitted changes/);
		assert.match(report, /app — commit: Add progress view \(abc123\)/);
		assert.match(report, /app — working-tree: 1 uncommitted change/);
	});

	test('explains an empty workspace without inventing status', () => {
		const report = formatProjectProgressReport(buildProgressTimeline({ repositories: [], events: [] }));
		assert.match(report, /Repositories: none detected/);
		assert.match(report, /No Git activity observed/);
	});
});
