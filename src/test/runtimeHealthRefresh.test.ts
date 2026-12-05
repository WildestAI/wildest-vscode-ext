import * as assert from 'assert';
import { createLatestRequestGate } from '../utils/runtimeHealthRefresh';

suite('createLatestRequestGate', () => {
	test('rejects an older result after a newer refresh starts', () => {
		const gate = createLatestRequestGate();
		const isFirstCurrent = gate.start();
		const isSecondCurrent = gate.start();

		assert.strictEqual(isFirstCurrent(), false);
		assert.strictEqual(isSecondCurrent(), true);
	});
});
