import * as vscode from 'vscode';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';

export const AI_PROVIDER_IDS = ['disabled', 'openai', 'anthropic', 'openai-compatible'] as const;
export type AiProviderId = typeof AI_PROVIDER_IDS[number];
export type AiAuthSource = 'none' | 'secret-storage';

export interface AiProviderProfile {
	provider: AiProviderId;
	baseUrl?: string;
	model?: string;
	capabilities: string[];
	authSource: AiAuthSource;
}

export interface AiProviderReadiness {
	status: 'disabled' | 'ready' | 'needs-configuration';
	detail: string;
}

export interface AiProviderPreflight {
	status: 'disabled' | 'needs-configuration' | 'ready' | 'credentials-rejected' | 'credits-unavailable' | 'unsupported-model' | 'rate-limited' | 'provider-unavailable' | 'connection-timed-out' | 'connection-failed';
	detail: string;
}

interface ProviderRequestOptions {
	method: 'GET' | 'POST';
	body?: string;
	readErrorBody?: boolean;
}

interface ProviderResponse {
	statusCode: number;
	body?: string;
}

type ProviderRequest = (url: URL, headers: Record<string, string>, options: ProviderRequestOptions) => Promise<number | ProviderResponse>;

const profileSetting = 'ai.providerProfile';
const secretPrefix = 'wildestai.ai.provider-key.';

const defaults: Record<AiProviderId, Omit<AiProviderProfile, 'provider'>> = {
	disabled: { capabilities: [], authSource: 'none' },
	openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini', capabilities: ['prose'], authSource: 'secret-storage' },
	anthropic: { baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-haiku-latest', capabilities: ['prose'], authSource: 'secret-storage' },
	'openai-compatible': { capabilities: ['prose'], authSource: 'secret-storage' },
};

function isProvider(value: unknown): value is AiProviderId {
	return typeof value === 'string' && (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length > 0);
}

/**
 * Provider configuration deliberately contains no API key. Keys are held only in
 * VS Code SecretStorage and are never returned by this service or written to logs.
 */
export class AiProviderProfileService {
	private static errorBodyDeadlineMs = 8_000;
	public static normalize(value: unknown): AiProviderProfile {
		if (value === undefined || value === null) {
			return { provider: 'disabled', ...defaults.disabled };
		}
		if (typeof value !== 'object' || Array.isArray(value)) {
			throw new Error('WildestAI AI provider profile must be an object.');
		}

		const candidate = value as Record<string, unknown>;
		const allowedKeys = new Set(['provider', 'baseUrl', 'model', 'capabilities', 'authSource']);
		for (const key of Object.keys(candidate)) {
			if (!allowedKeys.has(key)) {
				throw new Error(`WildestAI AI provider profile does not support "${key}". Store API keys using SecretStorage, not settings.`);
			}
		}
		if (!isProvider(candidate.provider)) {
			throw new Error('WildestAI AI provider profile needs a supported provider.');
		}

		const provider = candidate.provider;
		const base = defaults[provider];
		const baseUrl = candidate.baseUrl ?? base.baseUrl;
		const model = candidate.model ?? base.model;
		const capabilities = candidate.capabilities ?? base.capabilities;
		const authSource = candidate.authSource ?? base.authSource;
		if (baseUrl !== undefined) {
			if (typeof baseUrl !== 'string') {
				throw new Error('WildestAI AI provider baseUrl must be an http(s) URL.');
			}
			try {
				const parsedBaseUrl = new URL(baseUrl);
				if (
					(parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:')
					|| !parsedBaseUrl.hostname
					|| parsedBaseUrl.hostname === '.'
					|| parsedBaseUrl.username
					|| parsedBaseUrl.password
					|| parsedBaseUrl.hash
					|| [...parsedBaseUrl.searchParams.keys()].some(key => /^(?:api[_-]?key|(?:access[_-]?)?token|secret|password|authorization|access[_-]?key)$/i.test(key))
				) {
					throw new Error('unsupported URL or credential-bearing parameter');
				}
			} catch {
				throw new Error('WildestAI AI provider baseUrl must be an http(s) URL.');
			}
		}
		if (model !== undefined && (typeof model !== 'string' || model.trim().length === 0)) {
			throw new Error('WildestAI AI provider model must be a non-empty string.');
		}
		if (!isStringArray(capabilities)) {
			throw new Error('WildestAI AI provider capabilities must be a list of non-empty strings.');
		}
		if (authSource !== 'none' && authSource !== 'secret-storage') {
			throw new Error('WildestAI AI provider authSource must be "none" or "secret-storage".');
		}
		if (provider === 'disabled' && authSource !== 'none') {
			throw new Error('The disabled AI provider must use authSource "none".');
		}
		if (provider !== 'disabled' && authSource !== 'secret-storage' && authSource !== 'none') {
			throw new Error('Enabled AI providers must use VS Code SecretStorage or a credential-free local endpoint.');
		}
		if (provider === 'openai-compatible' && !baseUrl) {
			throw new Error('An OpenAI-compatible provider needs a baseUrl.');
		}
		if (provider !== 'disabled' && authSource === 'none' && (provider !== 'openai-compatible' || !this.isLoopbackHost(new URL(baseUrl!).hostname))) {
			throw new Error('Only OpenAI-compatible loopback endpoints can be configured without an API key.');
		}
		return { provider, baseUrl, model, capabilities, authSource };
	}

	public static getProfile(configuration = vscode.workspace.getConfiguration('wildestai')): AiProviderProfile {
		return this.normalize(configuration.get<unknown>(profileSetting));
	}

	/**
	 * Use this only in recovery flows where an invalid user setting must not
	 * prevent the user from opening the provider picker and replacing it.
	 * Diagnostics continue to use getProfile so they can report invalid settings.
	 */
	public static getProfileOrDefault(configuration = vscode.workspace.getConfiguration('wildestai')): AiProviderProfile {
		try {
			return this.getProfile(configuration);
		} catch {
			return { provider: 'disabled', ...defaults.disabled };
		}
	}

	public static secretKey(provider: Exclude<AiProviderId, 'disabled'>): string {
		return `${secretPrefix}${provider}`;
	}

	public static async readiness(profile: AiProviderProfile, secrets: vscode.SecretStorage): Promise<AiProviderReadiness> {
		if (profile.provider === 'disabled') {
			return { status: 'disabled', detail: 'AI prose enrichment is disabled; deterministic Git and DiffGraph workflows remain available.' };
		}
		if (!profile.model) {
			return { status: 'needs-configuration', detail: `No model is configured for ${profile.provider}. Configure the provider with a model name, then test it again.` };
		}
		if (profile.authSource === 'none') {
			return { status: 'ready', detail: `${profile.provider} is configured as a credential-free local endpoint for optional prose enrichment.` };
		}
		const key = await secrets.get(this.secretKey(profile.provider));
		if (!key) {
			return { status: 'needs-configuration', detail: `No API key is stored for ${profile.provider}. Use “Wildest AI: Configure AI Provider” to save one in VS Code SecretStorage.` };
		}
		return { status: 'ready', detail: `${profile.provider} is configured for optional prose enrichment. Keys are stored in VS Code SecretStorage.` };
	}

	/**
	 * Performs a user-invoked provider check without logging the key. OpenAI and
	 * OpenAI-compatible providers use metadata-only model lookups. Anthropic has
	 * no equivalent lookup, so it receives a fixed one-token "Reply with OK."
	 * Messages request that can consume credit. Configure runs this same check
	 * automatically after saving an enabled provider.
	 */
	public static async preflight(
		profile: AiProviderProfile,
		secrets: vscode.SecretStorage,
		request: ProviderRequest = this.requestModel,
		credential?: string,
	): Promise<AiProviderPreflight> {
		if (profile.provider === 'disabled') {
			return { status: 'disabled', detail: 'AI prose enrichment is disabled. Deterministic Git and DiffGraph workflows remain available.' };
		}
		if (!profile.model) {
			return { status: 'needs-configuration', detail: `No model is configured for ${profile.provider}. Configure the provider with a model name, then test it again.` };
		}
		const url = this.modelEndpoint(profile);
		const requestOptions = this.modelRequestOptions(profile);
		if (url.protocol === 'http:' && !this.isLoopbackHost(url.hostname)) {
			return { status: 'connection-failed', detail: `The ${profile.provider} endpoint uses plain HTTP. Use an https:// endpoint, or a loopback address for local models, so the API key is not sent unencrypted.` };
		}
		let key: string | undefined;
		if (profile.authSource === 'secret-storage') {
			if (credential !== undefined) {
				key = credential;
			} else {
				try {
					key = await secrets.get(this.secretKey(profile.provider));
				} catch {
					return { status: 'connection-failed', detail: `Could not read the ${profile.provider} API key from VS Code SecretStorage. Check the VS Code secret store, then try again.` };
				}
			}
			if (!key || key.trim().length === 0) {
				return { status: 'needs-configuration', detail: `No API key is stored for ${profile.provider}. Configure the provider, then test it again.` };
			}
		}

		const headers: Record<string, string> = profile.authSource === 'none'
			? {}
			: profile.provider === 'anthropic'
				? { 'content-type': 'application/json', 'x-api-key': key!, 'anthropic-version': '2023-06-01' }
				: { authorization: `Bearer ${key!}` };
		try {
			const response = await request(url, headers, requestOptions);
			const { statusCode, body } = typeof response === 'number' ? { statusCode: response } : response;
			if (statusCode >= 200 && statusCode < 300) {
				return { status: 'ready', detail: `${profile.provider} accepted the configured model for optional prose enrichment.` };
			}
			if (statusCode === 401 || statusCode === 403) {
				return { status: 'credentials-rejected', detail: `${profile.provider} rejected the configured credentials. Check the API key or account credits, then try again.` };
			}
			if (statusCode === 402) {
				return { status: 'credits-unavailable', detail: `${profile.provider} reported unavailable or expired account credits. Add credits or select another configured provider; Deterministic Git and DiffGraph workflows remain available.` };
			}
			if (profile.provider === 'anthropic' && statusCode === 400 && this.isAnthropicCreditError(body)) {
				return { status: 'credits-unavailable', detail: 'anthropic reported unavailable account credits. Add credits or select another configured provider; Deterministic Git and DiffGraph workflows remain available.' };
			}
			if (statusCode === 404) {
				return { status: 'unsupported-model', detail: `${profile.provider} could not find the configured model. Choose a model available to this account or endpoint.` };
			}
			if (statusCode === 429) {
				return { status: 'rate-limited', detail: `${profile.provider} is rate-limiting this request. Wait for capacity or select another configured provider.` };
			}
			if (statusCode >= 500) {
				return { status: 'provider-unavailable', detail: `${profile.provider} is currently unavailable. Deterministic Git and DiffGraph workflows remain available.` };
			}
			return { status: 'connection-failed', detail: `The ${profile.provider} preflight returned HTTP ${statusCode}. Check the endpoint configuration and try again.` };
		} catch (error) {
			if (this.isTimeoutError(error)) {
				return { status: 'connection-timed-out', detail: `The ${profile.provider} preflight timed out. Check the endpoint, network, and proxy settings, then try again. Deterministic Git and DiffGraph workflows remain available.` };
			}
			return { status: 'connection-failed', detail: `Could not connect to ${profile.provider}. Check the endpoint, network, and proxy settings, then try again.` };
		}
	}

	private static isTimeoutError(error: unknown): boolean {
		if (!error || typeof error !== 'object') {
			return false;
		}
		const candidate = error as { code?: unknown; name?: unknown; message?: unknown };
		return candidate.code === 'ETIMEDOUT'
			|| candidate.name === 'TimeoutError'
			|| (candidate.code !== 'ENOTFOUND'
				&& candidate.code !== 'EAI_AGAIN'
				&& typeof candidate.message === 'string'
				&& /\b(?:timed?\s*out|timeout)\b/i.test(candidate.message));
	}

	private static modelEndpoint(profile: AiProviderProfile): URL {
		const baseUrl = new URL(profile.baseUrl!);
		const basePath = baseUrl.pathname.replace(/\/+$/, '');
		baseUrl.pathname = profile.provider === 'anthropic'
			? `${basePath}/v1/messages`
			: `${basePath}/models/${encodeURIComponent(profile.model!)}`;
		baseUrl.search = '';
		return baseUrl;
	}

	private static modelRequestOptions(profile: AiProviderProfile): ProviderRequestOptions {
		if (profile.provider !== 'anthropic') {
			return { method: 'GET' };
		}
		// Anthropic does not expose a model lookup endpoint. A one-token Messages
		// request is the minimal authenticated capability check for the chosen model.
		return {
			method: 'POST',
			readErrorBody: true,
			body: JSON.stringify({
				model: profile.model,
				max_tokens: 1,
				messages: [{ role: 'user', content: 'Reply with OK.' }],
			}),
		};
	}

	private static isAnthropicCreditError(body: string | undefined): boolean {
		if (!body) {
			return false;
		}
		try {
			const error = JSON.parse(body) as { type?: unknown; error?: { type?: unknown; message?: unknown } };
			return error.type === 'error'
				&& error.error?.type === 'invalid_request_error'
				&& typeof error.error.message === 'string'
				&& /credit balance is too low/i.test(error.error.message);
		} catch {
			return false;
		}
	}

	private static isLoopbackHost(hostname: string): boolean {
		if (hostname === 'localhost' || hostname === '[::1]') {
			return true;
		}
		return isIP(hostname) === 4 && hostname.split('.', 1)[0] === '127';
	}

	private static requestModel(url: URL, headers: Record<string, string>, options: ProviderRequestOptions): Promise<number | ProviderResponse> {
		const client = url.protocol === 'https:' ? https : http;
		return new Promise((resolve, reject) => {
			const request = client.request(url, { headers, method: options.method, timeout: 8000 }, response => {
				if (!options.readErrorBody || response.statusCode !== 400) {
					response.resume();
					resolve(response.statusCode ?? 0);
					return;
				}
				let body = '';
				const deadline = setTimeout(() => request.destroy(new Error('Provider response body timed out')), AiProviderProfileService.errorBodyDeadlineMs);
				const settle = <T>(callback: (value: T) => void, value: T) => {
					clearTimeout(deadline);
					callback(value);
				};
				response.setEncoding('utf8');
				response.on('data', chunk => { body += chunk; });
				response.once('error', error => settle(reject, error));
				response.once('aborted', () => settle(reject, new Error('Provider response was aborted')));
				response.once('close', () => {
					if (!response.complete) {
						settle(reject, new Error('Provider response closed before completion'));
					}
				});
				response.once('end', () => settle(resolve, { statusCode: response.statusCode ?? 0, body }));
			});
			request.once('timeout', () => request.destroy(new Error('Provider request timed out')));
			request.once('error', reject);
			if (options.body) {
				request.write(options.body);
			}
			request.end();
		});
	}

	public static async saveProfile(
		profile: AiProviderProfile,
		secrets: vscode.SecretStorage,
		apiKey?: string,
		configuration = vscode.workspace.getConfiguration('wildestai'),
	): Promise<void> {
		const normalized = this.normalize(profile);
		const previous = this.getProfileOrDefault(configuration);
		if (normalized.provider !== 'disabled' && normalized.authSource === 'secret-storage') {
			if (typeof apiKey !== 'string' || apiKey.trim().length === 0) {
				throw new Error('An API key is required before enabling an AI provider.');
			}
			await secrets.store(this.secretKey(normalized.provider), apiKey);
		}
		await configuration.update(profileSetting, normalized, vscode.ConfigurationTarget.Global);
		// A credential-free local endpoint must not retain a key from an earlier
		// configuration of the same provider. Publish the profile first so a
		// settings failure never discards a usable key, then roll it back if the
		// stale-key cleanup cannot be completed.
		if (normalized.provider === 'openai-compatible' && normalized.authSource === 'none') {
			try {
				await secrets.delete(this.secretKey(normalized.provider));
			} catch (deletionError) {
				try {
					await configuration.update(profileSetting, previous, vscode.ConfigurationTarget.Global);
				} catch (rollbackError) {
					const deletionDetail = deletionError instanceof Error ? deletionError.message : String(deletionError);
					const rollbackDetail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
					throw new Error(
						`Could not remove the stale ${normalized.provider} key: ${deletionDetail}. The provider profile could not be restored: ${rollbackDetail}. The key may still be stored; configure ${normalized.provider} again, then retry without an API key.`,
					);
				}
				throw deletionError;
			}
		}
	}

	/**
	 * Disable optional AI prose enrichment and remove the active provider's key
	 * from VS Code SecretStorage. The caller must obtain explicit user consent
	 * because this deliberately makes that key unavailable for later reuse.
	 */
	public static async disableAndRemoveActiveKey(
		profile: AiProviderProfile,
		secrets: vscode.SecretStorage,
		configuration = vscode.workspace.getConfiguration('wildestai'),
	): Promise<void> {
		const normalized = this.normalize(profile);
		await configuration.update(profileSetting, { provider: 'disabled', ...defaults.disabled }, vscode.ConfigurationTarget.Global);
		if (normalized.provider !== 'disabled') {
			try {
				await secrets.delete(this.secretKey(normalized.provider));
			} catch (deletionError) {
				try {
					await configuration.update(profileSetting, normalized, vscode.ConfigurationTarget.Global);
				} catch (rollbackError) {
					const deletionDetail = deletionError instanceof Error ? deletionError.message : String(deletionError);
					const rollbackDetail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
					throw new Error(
						`Could not remove the ${normalized.provider} key: ${deletionDetail}. The provider profile could not be restored: ${rollbackDetail}. The key may still be stored; configure ${normalized.provider} again, then retry disabling AI.`,
					);
				}
				throw deletionError;
			}
		}
	}
}
