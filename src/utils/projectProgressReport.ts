import { ProgressTimeline } from './progressTimeline';

/**
 * Render the observed project-progress timeline for VS Code's local Output
 * panel. The report is intentionally a local view: it performs no network
 * request, task-status inference, or telemetry collection.
 */
export function formatProjectProgressReport(timeline: ProgressTimeline): string {
	const repositories = new Map(timeline.repositories.map(repository => [repository.id, repository.name]));
	const lines = [
		'WildestAI local project progress',
		`Timeline schema: v${timeline.version}`,
		'Privacy: local-only (no source, commit, or telemetry data is sent by this report)',
		`Repositories: ${timeline.repositories.map(repository => repository.name).join(', ') || 'none detected'}`,
		`Needs attention: ${timeline.attention.length === 0 ? 'nothing observed' : timeline.attention.map(item => item.reason.replace('-', ' ')).join(', ')}`,
		'',
	];

	if (timeline.events.length === 0) {
		lines.push('No Git activity observed in the open workspace repositories.');
		return lines.join('\n');
	}

	lines.push('Observed evidence (newest first):');
	for (const event of timeline.events) {
		const repository = repositories.get(event.repositoryId) ?? 'unknown repository';
		const status = event.checkStatus ? ` [${event.checkStatus}]` : '';
		const commit = event.links.commit ? ` (${event.links.commit})` : '';
		lines.push(`- ${event.occurredAt} — ${repository} — ${event.kind}${status}: ${event.summary}${commit}`);
	}
	return lines.join('\n');
}
