import * as assert from 'assert';
import { presentRuntimeHealthFailure } from '../utils/runtimeHealthFailurePresentation';

suite('presentRuntimeHealthFailure', () => {
	test('keeps the status actionable while redacting unexpected error credentials', () => {
		const presentation = presentRuntimeHealthFailure(
			new Error('authorization: Basic basic-value; authorization: Bearer bearer-value at /home/alice/.vscode/extensions'),
		);

		assert.strictEqual(presentation.text, '$(warning) WildestAI CLI: check failed');
		assert.match(presentation.diagnostics, /^WildestAI runtime diagnostics\n/);
		assert.match(presentation.tooltip, /Open Runtime Diagnostics and recheck/);
		assert.doesNotMatch(presentation.diagnostics, /basic-value|bearer-value|alice/);
		assert.match(presentation.diagnostics, /authorization: \[REDACTED\]; authorization: \[REDACTED\]/i);
	});
});
