import * as assert from 'assert';
import { redactDiagnostics } from '../utils/redactDiagnostics';

suite('redactDiagnostics', () => {
	test('redacts credentials from common diagnostic error formats', () => {
		const detail = [
			'Authorization: Bearer token-value-123',
			'Authorization: Bearer "quoted-token-value-456"',
			'Authorization: Basic dXNlcjpwYXNzd29yZA==',
			'OPENAI_API_KEY=sk-secret_value-123456',
			'"apiKey": "json-secret-value-789". Remediation: update the API key, then retry.',
			'https://alice:password@example.test/v1',
			'https://example.test/v1?api_key=secret&token=another-secret',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		assert.ok(!redacted.includes('token-value-123'));
		assert.ok(!redacted.includes('quoted-token-value-456'));
		assert.ok(!redacted.includes('dXNlcjpwYXNzd29yZA=='));
		assert.ok(!redacted.includes('sk-secret_value-123456'));
		assert.ok(!redacted.includes('json-secret-value-789'));
		assert.ok(!redacted.includes('alice:password'));
		assert.ok(!redacted.includes('another-secret'));
		assert.match(
			redacted,
			/Authorization: \[REDACTED\]\nAuthorization: \[REDACTED\]\nAuthorization: \[REDACTED\]/,
		);
		assert.match(redacted, /OPENAI_API_KEY=\[REDACTED\]/);
		assert.match(
			redacted,
			/"apiKey": \[REDACTED\]\. Remediation: update the API key, then retry\./,
		);
		assert.match(redacted, /https:\/\/\[REDACTED\]:\[REDACTED\]@example\.test/);
		assert.match(redacted, /api_key=\[REDACTED\]&token=\[REDACTED\]/);
	});

	test('redacts local account names while preserving actionable path suffixes', () => {
		const detail = [
			'CLI path: /home/Alice Smith/.vscode/extensions/wild/bin/wild-linux-x64',
			'Workspace: /Users/Bob Jones/Library/Caches/wildestai-runtime-probe-123',
			'Windows CLI: C:\\Users\\Carol White\\.vscode\\extensions\\wild-win.exe',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		assert.ok(!redacted.includes('Alice Smith'));
		assert.ok(!redacted.includes('Bob Jones'));
		assert.ok(!redacted.includes('Carol White'));
		assert.match(redacted, /\/home\/\[REDACTED\]\/.vscode\/extensions\/wild\/bin\/wild-linux-x64/);
		assert.match(redacted, /\/Users\/\[REDACTED\]\/Library\/Caches\/wildestai-runtime-probe-123/);
		assert.match(redacted, /C:\\Users\\\[REDACTED\]\\.vscode\\extensions\\wild-win\.exe/);
	});

	test('preserves non-sensitive remediation context', () => {
		const detail = 'The CLI health probe failed. Reinstall the extension and run wild --version.';
		assert.strictEqual(redactDiagnostics(detail), detail);
	});

	test('redacts indented credential continuations without consuming report labels', () => {
		const detail = [
			'Authorization:\n  Basic private-basic-credential',
			'"token":\n  "private-json-credential"',
			'token="first-private-line\n  second-private-line"',
			'Provider readiness: ready',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'private-basic-credential',
			'private-json-credential',
			'first-private-line',
			'second-private-line',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /Authorization:\n  \[REDACTED\]/);
		assert.match(redacted, /"token":\n  \[REDACTED\]/);
			assert.match(redacted, /token=\[REDACTED\]\nProvider readiness: ready/);
	});

	test('redacts scheme and quoted continuations without leaking unindented credential tails', () => {
		const detail = [
			'Authorization: Basic \n  scheme-continuation-secret',
			'token="first-provider-model-secret\nsecond-provider-model-secret"',
			'Provider readiness: ready',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'scheme-continuation-secret',
			'first-provider-model-secret',
			'second-provider-model-secret',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /Authorization: \[REDACTED\]/);
		assert.match(redacted, /token=\[REDACTED\]\nProvider readiness: ready/);
	});

	test('redacts jammed credential assignments without hiding later keys', () => {
		const detail = [
			'Authorization: "first-authorization-secret"token": "second-json-secret"',
			'Authorization: Basic "dXNlcjpwYXNz=="token": "second-padded-authorization-secret"',
			'"token": "first-json-secret"password": "second-password-secret"',
			'token="first-environment-secret"PASSWORD="second-environment-secret"',
			'token="first-padded-secret = "password": "second-padded-secret"',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'first-authorization-secret',
			'second-json-secret',
			'second-padded-authorization-secret',
			'first-json-secret',
			'second-password-secret',
			'first-environment-secret',
			'second-environment-secret',
			'first-padded-secret',
			'second-padded-secret',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /Authorization: \[REDACTED\]/);
		assert.match(redacted, /token": \[REDACTED\]/);
		assert.match(redacted, /password": \[REDACTED\]/);
		assert.match(redacted, /PASSWORD=\[REDACTED\]/);
	});

	test('does not split a quoted credential value before its first newline', () => {
		const detail = 'password="\ntoken=first-private-part';

		const redacted = redactDiagnostics(detail);

		assert.ok(!redacted.includes('first-private-part'));
		assert.match(redacted, /password=\[REDACTED\]/);
	});

	test('redacts complete quoted credentials without splitting their values', () => {
		const detail = [
			'password="***REDACTED_SECRET_ASSIGNMENT*** horse battery staple"',
			'token="***REDACTED_SECRET_ASSIGNMENT***second-private-part"',
			'Details: "token": "[REDACTED]"',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of ['horse battery staple', 'second-private-part']) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /password=\[REDACTED\]/);
		assert.match(redacted, /token=\[REDACTED\]/);
		assert.match(redacted, /Details: "token": \[REDACTED\]/);
	});


	test('redacts multiline JSON values that begin with an assignment-shaped secret', () => {
		const detail = '"password": "token=first-private-part\nsecond-private-part"';

		const redacted = redactDiagnostics(detail);

		for (const secret of ['first-private-part', 'second-private-part']) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /"password": \[REDACTED\]/);
	});


	test('preserves an adjacent JSON credential key after a multiline value', () => {
		const detail = '"token": "first-json-secret\nsecond-json-secret"password": "second-password-secret"';

		const redacted = redactDiagnostics(detail);

		for (const secret of ['first-json-secret', 'second-json-secret', 'second-password-secret']) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /"token": \[REDACTED\]/);
		assert.match(redacted, /password": \[REDACTED\]/);
	});

	test('redacts complete quoted credentials containing lone carriage returns', () => {
		const detail = [
			'Authorization: Bearer "first-authorization-secret\rsecond-authorization-secret"',
			'"token": "first-json-secret\rsecond-json-secret"',
			'password="first-password-secret\rsecond-password-secret"',
			"Authorization: Bearer 'first-single-authorization-secret\rsecond-single-authorization-secret'",
			"'token': 'first-single-json-secret\rsecond-single-json-secret'",
			"password='first-single-password-secret\rsecond-single-password-secret'",
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'first-authorization-secret',
			'second-authorization-secret',
			'first-json-secret',
			'second-json-secret',
			'first-password-secret',
			'second-password-secret',
			'first-single-authorization-secret',
			'second-single-authorization-secret',
			'first-single-json-secret',
			'second-single-json-secret',
			'first-single-password-secret',
			'second-single-password-secret',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /Authorization: \[REDACTED\]/);
		assert.match(redacted, /"token": \[REDACTED\]/);
		assert.match(redacted, /password=\[REDACTED\]/);
	});

	test('redacts assignments jammed after an existing marker', () => {
		const detail = [
			'Authorization: "[REDACTED]"token": "second-json-secret"',
			'"token": "[REDACTED]"password": "second-password-secret"',
			'token="[REDACTED]PASSWORD="second-environment-secret"',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'second-json-secret',
			'second-password-secret',
			'second-environment-secret',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /token": \[REDACTED\]/);
		assert.match(redacted, /password": \[REDACTED\]/);
		assert.match(redacted, /PASSWORD=\[REDACTED\]/);
	});

	 test('keeps report labels and redacts quoted credentials across empty continuation lines', () => {
		const detail = [
			'Authorization:\n  Basic\nProvider readiness: ready',
			'Authorization: Bearer "first-authorization-secret\n\n  second-authorization-secret"',
			'"token": "first-json-secret\n\n  second-json-secret"',
			'token="first-environment-secret\n\n  second-environment-secret"',
			'Provider details: ready',
		].join('\n');

		const redacted = redactDiagnostics(detail);

		for (const secret of [
			'first-authorization-secret',
			'second-authorization-secret',
			'first-json-secret',
			'second-json-secret',
			'first-environment-secret',
			'second-environment-secret',
		]) {
			assert.ok(!redacted.includes(secret), `diagnostics leaked ${secret}`);
		}
		assert.match(redacted, /Authorization:\n  \[REDACTED\]\nProvider readiness: ready/);
		assert.match(redacted, /Provider details: ready/);
	});
});
