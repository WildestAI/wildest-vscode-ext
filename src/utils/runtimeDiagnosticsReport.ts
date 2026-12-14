import { CliRuntimeDiagnostics, CliRuntimeProbe } from '../services/CliService';
import { redactDiagnostics } from './redactDiagnostics';

export function getRuntimeDiagnosticsRecommendation(
	diagnostics: CliRuntimeDiagnostics,
	probe: CliRuntimeProbe,
	providerReadiness: string,
): string {
	if (diagnostics.status !== 'ready') {
		if (diagnostics.source === 'development environment' && (diagnostics.status === 'missing' || diagnostics.status === 'invalid')) {
			return 'Correct WILDEST_VENV_PATH or recreate the development virtual environment, then recheck Runtime Health.';
		}
		if (diagnostics.status === 'permission-denied') {
			return diagnostics.source === 'packaged binary'
				? 'Open Runtime Diagnostics and choose Restore Execute Permission. If repair is unavailable, reinstall the extension from a trusted source, then recheck.'
				: 'Restore execute permission for the development CLI or recreate its virtual environment, then recheck.';
		}
		if (diagnostics.status === 'quarantined') {
			return 'Reinstall the extension from a trusted source, then reopen VS Code. Do not bypass macOS quarantine for an unverified binary.';
		}
		if (diagnostics.status === 'integrity-mismatch') {
			return 'Reinstall the extension from a trusted source. Do not run or restore permission on a packaged CLI whose checksum does not match.';
		}
		if (diagnostics.status === 'architecture-mismatch') {
			return 'Reinstall the extension release that matches this machine architecture, then recheck Runtime Health.';
		}
		if (diagnostics.status === 'unsupported') {
			return 'Use a supported macOS, Windows, or Linux architecture, then reinstall the matching extension release.';
		}
		return 'Reinstall the extension from a trusted source to restore its packaged CLI, then recheck Runtime Health.';
	}

	if (probe.status === 'unavailable') {
		return 'Recheck Runtime Health. If the probe still fails, run the selected CLI with --version and test wild diff --format json in a Git repository.';
	}

	if (probe.status !== 'compatible') {
		return probe.status === 'timed-out'
			? 'Recheck Runtime Health. If the probe keeps timing out, verify that the packaged CLI can run locally without network access.'
			: 'Install a CLI release with a compatible versioned DiffGraph JSON schema, then recheck Runtime Health.';
	}

	if (providerReadiness === 'needs-configuration') {
		return 'Configure an optional AI prose provider, or disable AI prose to continue with deterministic Git and DiffGraph workflows.';
	}

	return providerReadiness === 'disabled'
		? 'AI prose is intentionally off; deterministic Git and DiffGraph workflows are ready.'
		: 'Runtime health checks passed.';
}

/**
 * Makes runtime precedence explicit in the user-visible, support-safe report.
 * Production intentionally never discovers a PATH binary or downloads one: it
 * uses only the verified release artifact bundled with the extension.
 */
export function getRuntimeSelectionPolicy(source: CliRuntimeDiagnostics['source']): string {
	return source === 'development environment'
		? 'Explicit development mode uses WILDEST_VENV_PATH when set; otherwise it selects the default development environment (../wild/.venv). Packaged runtime discovery is disabled.'
		: 'Production selects only this release\'s verified packaged CLI; PATH discovery and runtime downloads are disabled.';
}

export interface RuntimeDiagnosticsReportInput {
	extensionVersion: string;
	diagnostics: CliRuntimeDiagnostics;
	probe: CliRuntimeProbe;
	provider: string;
	providerModel?: string;
	providerReadiness: string;
	providerDetail: string;
}

/**
 * Format a support-safe runtime report. Keep all credential-bearing fields
 * redacted here so every diagnostics surface uses the same safe output.
 */
export function formatRuntimeDiagnosticsReport(input: RuntimeDiagnosticsReportInput): string {
	const { diagnostics, probe } = input;
	const report = [
		'WildestAI runtime diagnostics',
		`Extension version: ${input.extensionVersion}`,
		`Runtime selection policy: ${getRuntimeSelectionPolicy(diagnostics.source)}`,
		`CLI source: ${diagnostics.source}`,
		`CLI status: ${diagnostics.status}`,
		`Platform: ${diagnostics.platform}/${diagnostics.architecture}`,
		`CLI path: ${diagnostics.executable ? redactDiagnostics(diagnostics.executable) : 'not available'}`,
		`CLI version: ${probe.cliVersion}`,
		`Artifact compatibility: ${probe.status}`,
		`Schema support: ${probe.schemaSupport}`,
		`Details: ${redactDiagnostics(diagnostics.detail)}`,
		`Probe details: ${redactDiagnostics(probe.detail)}`,
		`Provider: ${input.provider}`,
		`Provider model: ${input.providerModel ? redactDiagnostics(input.providerModel) : 'not applicable'}`,
		`Provider readiness: ${input.providerReadiness}`,
		`Provider details: ${redactDiagnostics(input.providerDetail)}`,
		`Recommended next step: ${getRuntimeDiagnosticsRecommendation(diagnostics, probe, input.providerReadiness)}`,
	].join('\n');

	// Treat the report as a whole as an external-support surface. Individual
	// fields are currently constrained, but applying the final scrub prevents a
	// future provider, version, or readiness value from accidentally becoming a
	// credential-bearing escape hatch.
	return redactDiagnostics(report);
}
