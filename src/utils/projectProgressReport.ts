import { ProgressEvent, ProgressTimeline } from './progressTimeline';

function repositoryLabel(repository: ProgressTimeline['repositories'][number]): string {
	return repository.branch ? `${repository.name} (${repository.branch})` : repository.name;
}

function eventLinkSummary(event: ProgressEvent): string | undefined {
	const parts: string[] = [];
	if (event.links.commit) {
		parts.push(`commit ${event.links.commit}`);
	}
	if (event.links.file) {
		parts.push(`file ${event.links.file}`);
	}
	if (event.links.diff) {
		parts.push(`diff ${event.links.diff.base}..${event.links.diff.head}`);
	}
	if (event.links.graphFocus?.commit) {
		parts.push(`DiffGraph ${event.links.graphFocus.commit}`);
	}
	if (event.links.graphFocus?.paths?.length) {
		parts.push(`DiffGraph paths ${event.links.graphFocus.paths.join(', ')}`);
	}
	return parts.length > 0 ? parts.join('; ') : undefined;
}

/**
 * Format local, observed progress evidence for VS Code's output channel.
 * The caller owns opening the channel; this formatter performs no I/O and
 * deliberately contains no provider, telemetry, or source-content output.
 */
export function formatProjectProgressReport(timeline: ProgressTimeline): string {
	const repositories = new Map(timeline.repositories.map(repository => [repository.id, repositoryLabel(repository)]));
	const lines = [
		'WildestAI Project Progress (local-only)',
		`Timeline version: ${timeline.version}`,
		`Active repository: ${timeline.activeRepositoryId ? repositories.get(timeline.activeRepositoryId) ?? timeline.activeRepositoryId : 'none'}`,
		`Repositories: ${timeline.repositories.map(repositoryLabel).join(', ') || 'none'}`,
		'',
		'Needs attention:',
	];
	if (timeline.attention.length === 0) {
		lines.push('- Nothing currently needs attention from observed local evidence.');
	} else {
		for (const item of timeline.attention) {
			const event = timeline.events.find(candidate => candidate.id === item.eventId);
			if (event) {
				lines.push(`- ${event.summary} (${item.reason.replace('-', ' ')})`);
			}
		}
	}
	lines.push('', 'Recent evidence:');
	if (timeline.events.length === 0) {
		lines.push('- No local Git evidence is available yet.');
	} else {
		for (const event of timeline.events) {
			const repository = repositories.get(event.repositoryId) ?? event.repositoryId;
			const checkStatus = event.checkStatus ? ` [${event.checkStatus}]` : '';
			lines.push(`- ${event.occurredAt} | ${repository} | ${event.kind}${checkStatus}: ${event.summary}`);
			const links = eventLinkSummary(event);
			if (links) {
				lines.push(`  ${links}`);
			}
		}
	}
	return lines.join('\n');
}
