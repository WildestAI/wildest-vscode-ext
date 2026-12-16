import * as assert from 'assert';
import * as http from 'http';
import { AiProviderProfileService } from '../services/AiProviderProfileService';

suite('AiProviderProfileService', () => {
	test('defaults to deterministic AI-off operation', () => {
		assert.deepStrictEqual(AiProviderProfileService.normalize(undefined), {
			provider: 'disabled', capabilities: [], authSource: 'none',
		});
	});

	test('recovers a disabled profile for the configuration picker when saved settings are invalid', () => {
		const configuration = {
			get: () => ({ provider: 'openai', apiKey: 'never-in-settings' }),
		} as any;

		assert.throws(() => AiProviderProfileService.getProfile(configuration), /Store API keys using SecretStorage/);
		assert.deepStrictEqual(AiProviderProfileService.getProfileOrDefault(configuration), {
			provider: 'disabled', capabilities: [], authSource: 'none',
		});
	});

	test('normalizes a direct provider without accepting a key in settings', () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', model: 'gpt-4.1', capabilities: ['prose'], authSource: 'secret-storage',
		});
		assert.strictEqual(profile.baseUrl, 'https://api.openai.com/v1');
		assert.strictEqual(profile.model, 'gpt-4.1');
		assert.strictEqual(profile.authSource, 'secret-storage');
		assert.throws(() => AiProviderProfileService.normalize({
			provider: 'openai', apiKey: 'never-in-settings', capabilities: ['prose'], authSource: 'secret-storage',
		}), /Store API keys using SecretStorage/);
	});

	test('requires a valid HTTP(S) base URL for OpenAI-compatible providers', () => {
		assert.throws(() => AiProviderProfileService.normalize({
			provider: 'openai-compatible', model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage',
		}), /needs a baseUrl/);
		for (const baseUrl of [
			'https://',
			'https://.',
			'ftp://localhost:11434/v1',
			'https://api-key@gateway.example.com/v1',
			'https://user:password@gateway.example.com/v1',
			'https://gateway.example.com/v1?api_key=never-in-settings',
			'https://gateway.example.com/v1?access-token=never-in-settings',
			'https://gateway.example.com/v1#never-in-settings',
			'not-a-url',
		]) {
			assert.throws(() => AiProviderProfileService.normalize({
				provider: 'openai-compatible', baseUrl, model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage',
			}), /baseUrl must be an http\(s\) URL/);
		}
		for (const baseUrl of [
			'http://127.0.0.1:11434/v1',
			'https://gateway.example.com/v1?api-version=2024-01-01',
			'https://gateway.example.com/v1?tokenizer=cl100k_base',
		]) {
			const profile = AiProviderProfileService.normalize({
				provider: 'openai-compatible', baseUrl, model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage',
			});
			assert.strictEqual(profile.baseUrl, baseUrl);
		}
	});


	test('permits a credential-free loopback OpenAI-compatible provider only', () => {
		const local = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		});
		assert.strictEqual(local.authSource, 'none');
		assert.throws(() => AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'https://gateway.example.com/v1', model: 'remote-model', capabilities: ['prose'], authSource: 'none',
		}), /loopback endpoints/);
		assert.throws(() => AiProviderProfileService.normalize({
			provider: 'openai', capabilities: ['prose'], authSource: 'none',
		}), /loopback endpoints/);
		assert.throws(() => AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.999.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		}), /baseUrl must be an http\(s\) URL/);
	});

	test('preflights credential-free local endpoints without a SecretStorage lookup or authorization header', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		});
		let readSecret = false;
		let headers: Record<string, string> | undefined;
		const result = await AiProviderProfileService.preflight(profile, { get: async () => { readSecret = true; return 'unused'; } } as any, async (_url, requestHeaders) => {
			headers = requestHeaders;
			return 200;
		});
		assert.strictEqual(result.status, 'ready');
		assert.strictEqual(readSecret, false);
		assert.deepStrictEqual(headers, {});
	});

	test('stores enabled-provider credentials before publishing profile configuration', async () => {
		const events: string[] = [];
		const secrets = { store: async () => { events.push('store'); } } as any;
		const configuration = { update: async () => { events.push('update'); } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await AiProviderProfileService.saveProfile(profile, secrets, 'test-key', configuration);
		assert.deepStrictEqual(events, ['store', 'update']);
	});

	test('removes a stale key when configuring a credential-free local provider', async () => {
		const events: string[] = [];
		const secrets = { delete: async (key: string) => { events.push(`delete:${key}`); } } as any;
		const configuration = {
			get: () => ({ provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage' }),
			update: async (key: string, value: unknown) => { events.push(`update:${key}:${JSON.stringify(value)}`); },
		} as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		});

		await AiProviderProfileService.saveProfile(profile, secrets, undefined, configuration);

		assert.deepStrictEqual(events, [
			'update:ai.providerProfile:{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:11434/v1","model":"local-model","capabilities":["prose"],"authSource":"none"}',
			'delete:wildestai.ai.provider-key.openai-compatible',
		]);
	});

	test('restores the previous profile when stale local-provider key removal fails', async () => {
		const events: string[] = [];
		const previous = { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage' };
		const secrets = { delete: async () => { events.push('delete'); throw new Error('SecretStorage unavailable'); } } as any;
		const configuration = {
			get: () => previous,
			update: async (key: string, value: unknown) => { events.push(`update:${key}:${JSON.stringify(value)}`); },
		} as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		});

		await assert.rejects(
			AiProviderProfileService.saveProfile(profile, secrets, undefined, configuration),
			/SecretStorage unavailable/,
		);
		assert.deepStrictEqual(events, [
			'update:ai.providerProfile:{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:11434/v1","model":"local-model","capabilities":["prose"],"authSource":"none"}',
			'delete',
			'update:ai.providerProfile:{"provider":"openai-compatible","baseUrl":"http://127.0.0.1:11434/v1","model":"local-model","capabilities":["prose"],"authSource":"secret-storage"}',
		]);
	});

	test('disables optional AI and removes only the active provider key', async () => {
		const events: string[] = [];
		const secrets = { delete: async (key: string) => { events.push(`delete:${key}`); } } as any;
		const configuration = { update: async (key: string, value: unknown) => { events.push(`update:${key}:${JSON.stringify(value)}`); } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await AiProviderProfileService.disableAndRemoveActiveKey(profile, secrets, configuration);

		assert.deepStrictEqual(events, [
			'update:ai.providerProfile:{"provider":"disabled","capabilities":[],"authSource":"none"}',
			'delete:wildestai.ai.provider-key.openai-compatible',
		]);
	});

	test('removes a legacy key when disabling a credential-free local provider', async () => {
		const events: string[] = [];
		const secrets = { delete: async (key: string) => { events.push(`delete:${key}`); } } as any;
		const configuration = { update: async (key: string, value: unknown) => { events.push(`update:${key}:${JSON.stringify(value)}`); } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model', capabilities: ['prose'], authSource: 'none',
		});

		await AiProviderProfileService.disableAndRemoveActiveKey(profile, secrets, configuration);

		assert.deepStrictEqual(events, [
			'update:ai.providerProfile:{"provider":"disabled","capabilities":[],"authSource":"none"}',
			'delete:wildestai.ai.provider-key.openai-compatible',
		]);
	});

	test('retains the active key when disabling cannot be persisted', async () => {
		let deleted = false;
		const secrets = { delete: async () => { deleted = true; } } as any;
		const configuration = { update: async () => { throw new Error('Settings write failed'); } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await assert.rejects(
			AiProviderProfileService.disableAndRemoveActiveKey(profile, secrets, configuration),
			/Settings write failed/,
		);
		assert.strictEqual(deleted, false);
	});

	test('restores the active profile when credential removal fails', async () => {
		const events: string[] = [];
		const secrets = { delete: async () => { events.push('delete'); throw new Error('SecretStorage unavailable'); } } as any;
		const configuration = { update: async (key: string, value: unknown) => { events.push(`update:${key}:${JSON.stringify(value)}`); } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', model: 'gpt-4.1', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await assert.rejects(
			AiProviderProfileService.disableAndRemoveActiveKey(profile, secrets, configuration),
			/SecretStorage unavailable/,
		);
		assert.deepStrictEqual(events, [
			'update:ai.providerProfile:{"provider":"disabled","capabilities":[],"authSource":"none"}',
			'delete',
			'update:ai.providerProfile:{"provider":"openai","baseUrl":"https://api.openai.com/v1","model":"gpt-4.1","capabilities":["prose"],"authSource":"secret-storage"}',
		]);
	});

	test('preserves deletion failure and recovery guidance when profile restoration also fails', async () => {
		const secrets = { delete: async () => { throw new Error('SecretStorage unavailable'); } } as any;
		const configuration = {
			update: async (_key: string, value: { provider: string }) => {
				if (value.provider === 'openai') {
					throw new Error('Settings write unavailable');
				}
			},
		} as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', model: 'gpt-4.1', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await assert.rejects(
			AiProviderProfileService.disableAndRemoveActiveKey(profile, secrets, configuration),
			/Could not remove the openai key: SecretStorage unavailable\. The provider profile could not be restored: Settings write unavailable\. The key may still be stored; configure openai again, then retry disabling AI\./,
		);
	});

	test('disabling an already-disabled profile does not delete any credential', async () => {
		const events: string[] = [];
		const secrets = { delete: async () => { events.push('delete'); } } as any;
		const configuration = { update: async () => { events.push('update'); } } as any;

		await AiProviderProfileService.disableAndRemoveActiveKey(
			AiProviderProfileService.normalize(undefined), secrets, configuration,
		);

		assert.deepStrictEqual(events, ['update']);
	});

	test('does not publish an enabled profile without a stored credential', async () => {
		let updated = false;
		const secrets = { store: async () => { throw new Error('SecretStorage unavailable'); } } as any;
		const configuration = { update: async () => { updated = true; } } as any;
		const profile = AiProviderProfileService.normalize({
			provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage',
		});

		await assert.rejects(
			AiProviderProfileService.saveProfile(profile, secrets, 'test-key', configuration),
			/SecretStorage unavailable/,
		);
		assert.strictEqual(updated, false);
		await assert.rejects(
			AiProviderProfileService.saveProfile(profile, secrets, undefined, configuration),
			/API key is required/,
		);
	});

	test('reports disabled and missing-secret readiness without exposing secrets', async () => {
		const secrets = { get: async () => undefined } as any;
		const disabled = await AiProviderProfileService.readiness(AiProviderProfileService.normalize(undefined), secrets);
		assert.strictEqual(disabled.status, 'disabled');
		const missing = await AiProviderProfileService.readiness(AiProviderProfileService.normalize({
			provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage',
		}), secrets);
		assert.strictEqual(missing.status, 'needs-configuration');
		assert.match(missing.detail, /SecretStorage/);
	});
	test('reports a provider without a model as needing configuration', async () => {
		const readiness = await AiProviderProfileService.readiness(AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', capabilities: ['prose'], authSource: 'secret-storage',
		}), { get: async () => 'stored-secret' } as any);
		assert.strictEqual(readiness.status, 'needs-configuration');
		assert.match(readiness.detail, /No model is configured/);
	});
	test('preflights only the configured model and maps provider failures to actionable safe results', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local/model', capabilities: ['prose'], authSource: 'secret-storage',
		});
		const secrets = { get: async () => 'private-key' } as any;
		let requestedUrl = '';
		let requestedAuthorization = '';
		const ready = await AiProviderProfileService.preflight(profile, secrets, async (url, headers) => {
			requestedUrl = url.toString();
			requestedAuthorization = headers.authorization;
			return 200;
		});
		assert.strictEqual(ready.status, 'ready');
		assert.strictEqual(requestedUrl, 'http://127.0.0.1:11434/v1/models/local%2Fmodel');
		assert.strictEqual(requestedAuthorization, 'Bearer private-key');

		for (const [statusCode, expected] of [[401, 'credentials-rejected'], [402, 'credits-unavailable'], [404, 'unsupported-model'], [429, 'rate-limited'], [503, 'provider-unavailable']] as const) {
			const result = await AiProviderProfileService.preflight(profile, secrets, async () => statusCode);
			assert.strictEqual(result.status, expected);
			assert.ok(!result.detail.includes('private-key'));
			if (statusCode === 402) {
				assert.match(result.detail, /expired account credits/i);
				assert.match(result.detail, /Deterministic Git and DiffGraph workflows remain available/);
			}
		}
	});



	test('uses the credential saved by this configuration run when a later run replaces the provider secret', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'https://first.example.com/v1', model: 'first-model', capabilities: ['prose'], authSource: 'secret-storage',
		});
		let secretRead = false;
		let authorization = '';
		const result = await AiProviderProfileService.preflight(profile, {
			get: async () => { secretRead = true; return 'second-run-key'; },
		} as any, async (_url, headers) => {
			authorization = headers.authorization;
			return 200;
		}, 'first-run-key');

		assert.strictEqual(result.status, 'ready');
		assert.strictEqual(secretRead, false);
		assert.strictEqual(authorization, 'Bearer first-run-key');
	});

	test('direct-provider preflight uses each provider’s authenticated model check without exposing keys in the result', async () => {
		for (const provider of ['openai', 'anthropic'] as const) {
			const profile = AiProviderProfileService.normalize({
				provider, capabilities: ['prose'], authSource: 'secret-storage',
			});
			let observedUrl: URL | undefined;
			let observedHeaders: Record<string, string> | undefined;
			let observedOptions: { method: string; body?: string } | undefined;
			const result = await AiProviderProfileService.preflight(profile, { get: async () => 'stored-secret-value' } as any, async (url, headers, options) => {
				observedUrl = url;
				observedHeaders = headers;
				observedOptions = options;
				return 200;
			});
			assert.strictEqual(result.status, 'ready');
			assert.ok(!result.detail.includes('stored-secret-value'));
			if (provider === 'openai') {
				assert.strictEqual(observedUrl?.toString(), 'https://api.openai.com/v1/models/gpt-4.1-mini');
				assert.deepStrictEqual(observedHeaders, { authorization: 'Bearer stored-secret-value' });
				assert.deepStrictEqual(observedOptions, { method: 'GET' });
			} else {
				assert.strictEqual(observedUrl?.toString(), 'https://api.anthropic.com/v1/messages');
				assert.deepStrictEqual(observedHeaders, {
					'content-type': 'application/json',
					'x-api-key': 'stored-secret-value',
					'anthropic-version': '2023-06-01',
				});
				assert.deepStrictEqual(JSON.parse(observedOptions?.body ?? ''), {
					model: 'claude-3-5-haiku-latest',
					max_tokens: 1,
					messages: [{ role: 'user', content: 'Reply with OK.' }],
				});
				assert.strictEqual(observedOptions?.method, 'POST');
			}
		}
	});

	test('maps Anthropic low-credit 400 responses to credit guidance without exposing the response body', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage',
		});
		const result = await AiProviderProfileService.preflight(profile, { get: async () => 'stored-secret-value' } as any, async (_url, _headers, options) => {
			assert.strictEqual(options.readErrorBody, true);
			return {
				statusCode: 400,
				body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }),
			};
		});
		assert.strictEqual(result.status, 'credits-unavailable');
		assert.match(result.detail, /Add credits/i);
		assert.ok(!result.detail.includes('stored-secret-value'));
		assert.ok(!result.detail.includes('credit balance is too low'));
	});

	test('keeps unrelated Anthropic 400 responses as connection failures', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage',
		});
		const result = await AiProviderProfileService.preflight(profile, { get: async () => 'stored-secret-value' } as any, async () => ({
			statusCode: 400,
			body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Malformed request.' } }),
		}));
		assert.strictEqual(result.status, 'connection-failed');
		assert.ok(!result.detail.includes('stored-secret-value'));
	});

	test('does not leave provider preflight pending when an Anthropic error response is truncated', async () => {
		const server = http.createServer((_request, response) => {
			response.writeHead(400, { 'content-type': 'application/json', 'content-length': '100' });
			response.write('{}');
			response.destroy();
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		assert.ok(address && typeof address !== 'string');
		const profile = {
			...AiProviderProfileService.normalize({ provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage' }),
			baseUrl: `http://127.0.0.1:${address.port}`,
		};
		try {
			const result = await AiProviderProfileService.preflight(profile, { get: async () => 'stored-secret-value' } as any);
			assert.strictEqual(result.status, 'connection-failed');
		} finally {
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	});

	test('bounds the total time spent reading a slowly streaming Anthropic error response', async () => {
		const server = http.createServer((_request, response) => {
			response.writeHead(400, { 'content-type': 'application/json' });
			const interval = setInterval(() => response.write(' '), 10);
			response.once('close', () => clearInterval(interval));
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		assert.ok(address && typeof address !== 'string');
		const profile = {
			...AiProviderProfileService.normalize({ provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage' }),
			baseUrl: `http://127.0.0.1:${address.port}`,
		};
		const service = AiProviderProfileService as any;
		const originalDeadline = service.errorBodyDeadlineMs;
		service.errorBodyDeadlineMs = 50;
		try {
			const result = await AiProviderProfileService.preflight(profile, { get: async () => 'stored-secret-value' } as any);
			assert.strictEqual(result.status, 'connection-timed-out');
		} finally {
			service.errorBodyDeadlineMs = originalDeadline;
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	});

	test('preflight reports missing credentials and network failures without leaking key material', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'anthropic', capabilities: ['prose'], authSource: 'secret-storage',
		});
		const missing = await AiProviderProfileService.preflight(profile, { get: async () => undefined } as any);
		assert.strictEqual(missing.status, 'needs-configuration');
		const failed = await AiProviderProfileService.preflight(profile, { get: async () => 'secret-value' } as any, async () => {
			throw new Error('network unavailable: secret-value');
		});
		assert.strictEqual(failed.status, 'connection-failed');
		assert.ok(!failed.detail.includes('secret-value'));
	});

	test('preflight reports timeouts separately without leaking key material', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', capabilities: ['prose'], authSource: 'secret-storage',
		});
		const result = await AiProviderProfileService.preflight(profile, { get: async () => 'secret-value' } as any, async () => {
			throw new Error('Provider request timed out: secret-value');
		});

		assert.strictEqual(result.status, 'connection-timed-out');
		assert.match(result.detail, /timed out/);
		assert.match(result.detail, /Deterministic Git and DiffGraph workflows remain available/);
		assert.ok(!result.detail.includes('secret-value'));

		const codeResult = await AiProviderProfileService.preflight(profile, { get: async () => 'secret-value' } as any, async () => {
			const error = new Error('Provider request failed: secret-value') as Error & { code?: string };
			error.code = 'ETIMEDOUT';
			throw error;
		});
		assert.strictEqual(codeResult.status, 'connection-timed-out');

		const dnsResult = await AiProviderProfileService.preflight(profile, { get: async () => 'secret-value' } as any, async () => {
			const error = new Error('getaddrinfo ENOTFOUND api.timeout.example: secret-value') as Error & { code?: string };
			error.code = 'ENOTFOUND';
			throw error;
		});
		assert.strictEqual(dnsResult.status, 'connection-failed');

		const transientDnsResult = await AiProviderProfileService.preflight(profile, { get: async () => 'secret-value' } as any, async () => {
			const error = new Error('getaddrinfo EAI_AGAIN api.timeout.example: secret-value') as Error & { code?: string };
			error.code = 'EAI_AGAIN';
			throw error;
		});
		assert.strictEqual(transientDnsResult.status, 'connection-failed');
	});

	test('preflight classifies SecretStorage read failures without sending a request', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai', capabilities: ['prose'], authSource: 'secret-storage',
		});
		let requested = false;
		const result = await AiProviderProfileService.preflight(profile, {
			get: async () => { throw new Error('SecretStorage unavailable'); },
		} as any, async () => {
			requested = true;
			return 200;
		});
		assert.strictEqual(result.status, 'connection-failed');
		assert.strictEqual(requested, false);
		assert.match(result.detail, /SecretStorage/);
	});

	test('preflight blocks non-loopback HTTP before sending credentials', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://gateway.example.com/v1', model: 'local-model', capabilities: ['prose'], authSource: 'secret-storage',
		});
		let requested = false;
		const result = await AiProviderProfileService.preflight(profile, { get: async () => 'private-key' } as any, async () => {
			requested = true;
			return 200;
		});
		assert.strictEqual(result.status, 'connection-failed');
		assert.strictEqual(requested, false);
		assert.match(result.detail, /plain HTTP/);
	});

	test('preflight requires a model before sending credentials', async () => {
		const profile = AiProviderProfileService.normalize({
			provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', capabilities: ['prose'], authSource: 'secret-storage',
		});
		let requested = false;
		const result = await AiProviderProfileService.preflight(profile, { get: async () => 'private-key' } as any, async () => {
			requested = true;
			return 200;
		});
		assert.strictEqual(result.status, 'needs-configuration');
		assert.strictEqual(requested, false);
		assert.match(result.detail, /No model is configured/);
	});

});
