/**
 * Ensures an asynchronous request cannot replace a newer result.
 */
export function createLatestRequestGate() {
	let latestRequest = 0;

	return {
		start(): () => boolean {
			const request = ++latestRequest;
			return () => request === latestRequest;
		},
	};
}
