import * as assert from 'assert';
import { formatRuntimeDiagnosticsReport, getRuntimeDiagnosticsRecommendation, getRuntimeSelectionPolicy } from '../utils/runtimeDiagnosticsReport';

suite('formatRuntimeDiagnosticsReport', () => {
	test('includes actionable runtime state while redacting credentials', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3',
			diagnostics: {
				source: 'packaged binary',
				status: 'permission-denied',
				platform: 'linux',
				architecture: 'x64',
				executable: '/extension/token=runtime-path-secret/bin/wild-linux-x64',
				detail: 'Authorization: Bearer runtime-secret',
			},
			probe: {
				status: 'unavailable',
				cliVersion: 'not available',
				schemaSupport: 'not checked',
				detail: 'OPENAI_API_KEY=probe-secret',
			},
			provider: 'openai-compatible',
			providerModel: 'local-model token=provider-model-secret',
			providerReadiness: 'ready',
			providerDetail: 'https://user:provider-secret@example.test/v1',
		});

		assert.match(report, /Extension version: 1\.2\.3/);
		assert.match(report, /Runtime selection policy: Production selects only this release's verified packaged CLI; PATH discovery and runtime downloads are disabled\./);
		assert.match(report, /CLI status: permission-denied/);
		assert.match(report, /CLI path: \/extension\/token=\[REDACTED\]/);
		assert.match(report, /Provider: openai-compatible/);
		assert.match(report, /Provider model: local-model token=\[REDACTED\](?:\n|$)/);
		assert.ok(!report.includes('[REDACTED]]'));
		assert.ok(!report.includes('runtime-path-secret'));
		assert.ok(!report.includes('provider-model-secret'));
		assert.ok(!report.includes('runtime-secret'));
		assert.ok(!report.includes('probe-secret'));
		assert.ok(!report.includes('user:provider-secret'));
		assert.match(report, /Authorization: \[REDACTED\]/);
		assert.match(report, /Recommended next step: Open Runtime Diagnostics and choose Restore Execute Permission/);
		assert.match(report, /OPENAI_API_KEY=\[REDACTED\]/);
	});

	test('makes explicit development runtime selection distinct from production packaging', () => {
		assert.strictEqual(
			getRuntimeSelectionPolicy('development environment'),
			'Explicit development mode uses WILDEST_VENV_PATH when set; otherwise it selects the default development environment (../wild/.venv). Packaged runtime discovery is disabled.',
		);
		assert.match(
			getRuntimeSelectionPolicy('packaged binary'),
			/verified packaged CLI; PATH discovery and runtime downloads are disabled/,
		);
	});

	test('does not let a trailing credential key consume the next report label', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3',
			diagnostics: {
				source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
			},
			probe: {
				status: 'compatible', cliVersion: '2.0.0', schemaSupport: 'schema v2', detail: 'Compatible.',
			},
			provider: 'local',
			providerModel: 'local-model token=',
			providerReadiness: 'ready',
			providerDetail: 'Ready.',
		});

		assert.match(report, /Provider model: local-model token=\n/);
		assert.match(report, /Provider readiness: ready\n/);
	});

	test('redacts a credential value on the next line without consuming report labels', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3',
			diagnostics: {
				source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
			},
			probe: {
				status: 'compatible', cliVersion: '2.0.0', schemaSupport: 'schema v2', detail: 'Compatible.',
			},
			provider: 'local',
			providerModel: 'local-model api_key:\n  multiline-private-value',
			providerReadiness: 'ready',
			providerDetail: 'Ready.',
		});

		assert.ok(!report.includes('multiline-private-value'));
		assert.match(report, /Provider model: local-model api_key:\n  \[REDACTED\]\n/);
		assert.match(report, /Provider readiness: ready\n/);
	});

	test('redacts an unterminated quoted credential without consuming later report fields', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3',
			diagnostics: {
				source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
			},
			probe: {
				status: 'compatible', cliVersion: '2.0.0', schemaSupport: 'schema v2', detail: 'Compatible.',
			},
			provider: 'local',
			providerModel: 'local-model token="unterminated-private-value',
			providerReadiness: 'ready',
			providerDetail: 'quoted" detail',
		});

		assert.ok(!report.includes('unterminated-private-value'));
		assert.match(report, /Provider model: local-model token=\[REDACTED\]\n/);
		assert.match(report, /Provider readiness: ready\n/);
		assert.match(report, /Provider details: quoted" detail\n/);
	});

	test('scrubs credentials from every report field before copying', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3 token=extension-secret',
			diagnostics: {
				source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64',
				detail: 'Ready.',
			},
			probe: {
				status: 'compatible', cliVersion: '2.0.0 token=version-secret', schemaSupport: 'schema v2 token=schema-secret', detail: 'Compatible.',
			},
			provider: 'openai-compatible token=provider-secret',
			providerReadiness: 'ready token=readiness-secret',
			providerDetail: 'Ready.',
		});

		for (const secret of ['extension-secret', 'version-secret', 'schema-secret', 'provider-secret', 'readiness-secret']) {
			assert.ok(!report.includes(secret), `report leaked ${secret}`);
		}
		assert.match(report, /Provider: openai-compatible token=\[REDACTED\]/);
	});

	test('redacts padded quoted credentials without consuming the adjacent report key', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: '1.2.3',
			diagnostics: {
				source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64',
				detail: 'token="first-padded-report-secret = "password": "second-padded-report-secret"',
			},
			probe: { status: 'compatible', cliVersion: '2.0.0', schemaSupport: 'schema v2', detail: 'Compatible.' },
			provider: 'disabled',
			providerReadiness: 'disabled',
			providerDetail: 'AI prose is disabled.',
		});

		assert.ok(!report.includes('first-padded-report-secret'));
		assert.ok(!report.includes('second-padded-report-secret'));
		assert.match(report, /Details: token=\[REDACTED\]/);
		assert.match(report, /password": \[REDACTED\]/);
	});

	test('uses explicit fallbacks for unavailable runtime fields', () => {
		const report = formatRuntimeDiagnosticsReport({
			extensionVersion: 'unknown',
			diagnostics: {
				source: 'packaged binary', status: 'unsupported', platform: 'win32', architecture: 'arm64',
				detail: 'No packaged CLI is available.',
			},
			probe: { status: 'unavailable', cliVersion: 'not available', schemaSupport: 'not checked', detail: 'Not run.' },
			provider: 'disabled',
			providerReadiness: 'disabled',
			providerDetail: 'AI prose is disabled.',
		});

		assert.match(report, /CLI path: not available/);
		assert.match(report, /Provider model: not applicable/);
	});

	test('recommends a safe, deterministic path when optional AI is not configured', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
		}, {
			status: 'compatible', cliVersion: '1.2.3', schemaSupport: 'schema v2', detail: 'Compatible.',
		}, 'needs-configuration');

		assert.strictEqual(recommendation, 'Configure an optional AI prose provider, or disable AI prose to continue with deterministic Git and DiffGraph workflows.');
	});

	test('distinguishes a timed-out compatibility probe from a schema mismatch', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
		}, {
			status: 'timed-out', cliVersion: 'unknown', schemaSupport: 'not checked', detail: 'Timed out.',
		}, 'ready');

		assert.match(recommendation, /without network access/);
	});

	test('keeps quarantine remediation safe and explicit', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'quarantined', platform: 'darwin', architecture: 'arm64', detail: 'Blocked.',
		}, {
			status: 'unavailable', cliVersion: 'not available', schemaSupport: 'not checked', detail: 'Not run.',
		}, 'ready');

		assert.match(recommendation, /reinstall the extension from a trusted source/i);
		assert.match(recommendation, /Do not bypass macOS quarantine/);
	});

	test('refuses to remediate a packaged CLI with an integrity mismatch', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'integrity-mismatch', platform: 'linux', architecture: 'x64', detail: 'Checksum mismatch.',
		}, {
			status: 'unavailable', cliVersion: 'not available', schemaSupport: 'not checked', detail: 'Not run.',
		}, 'ready');

		assert.match(recommendation, /checksum does not match/);
		assert.match(recommendation, /Do not run or restore permission/);
	});

	test('directs architecture mismatches to a matching extension artifact', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'architecture-mismatch', platform: 'linux', architecture: 'arm64', detail: 'Wrong architecture.',
		}, {
			status: 'unavailable', cliVersion: 'not available', schemaSupport: 'not checked', detail: 'Not run.',
		}, 'ready');

		assert.match(recommendation, /matches this machine architecture/);
	});

	for (const status of ['missing', 'invalid'] as const) {
		test(`recommends repairing a ${status} development environment instead of reinstalling the extension`, () => {
			const recommendation = getRuntimeDiagnosticsRecommendation({
				source: 'development environment', status, platform: 'linux', architecture: 'x64', detail: `${status}.`,
			}, {
				status: 'unavailable', cliVersion: 'not available', schemaSupport: 'not checked', detail: 'Not run.',
			}, 'ready');

			assert.match(recommendation, /WILDEST_VENV_PATH/);
			assert.match(recommendation, /development virtual environment/);
		});
	}

	test('recommends local probe troubleshooting when schema compatibility was not checked', () => {
		const recommendation = getRuntimeDiagnosticsRecommendation({
			source: 'packaged binary', status: 'ready', platform: 'linux', architecture: 'x64', detail: 'Ready.',
		}, {
			status: 'unavailable', cliVersion: 'unknown', schemaSupport: 'not checked', detail: 'Probe failed.',
		}, 'ready');

		assert.match(recommendation, /wild diff --format json/);
		assert.ok(!recommendation.includes('compatible versioned DiffGraph JSON schema'));
	});
});
