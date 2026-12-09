/**
 * Remove credentials from text that can be copied from the diagnostics output.
 *
 * Runtime probes normally return a generic error, but provider and future
 * transport errors can include request headers, URLs, or environment values.
 * Diagnostics should remain useful without becoming a second secret store.
 */
export function redactDiagnostics(value: string): string {
	return value
		// Diagnostics can contain an executable or temporary-workspace path. Preserve
		// the useful suffix while removing the local account name before users share it.
		.replace(/(\/(?:home|Users)\/)[^\/\r\n]+/g, '$1[REDACTED]')
		.replace(/([A-Z]:\\Users\\)[^\\\r\n]+/gi, '$1[REDACTED]')
		.replace(
			/(https?:\/\/)([^\s/@:]+):([^\s/@]+)@/gi,
			'$1[REDACTED]:[REDACTED]@',
		)
		// Redact complete multiline JSON credential values before separating jammed assignments.
		.replace(
			/(["'](?:api[_-]?key|token|secret|password)["'][ \t]*:[ \t]*)(?!\[REDACTED\])"[^"\r\n]*\r?\n(?:[^"\r\n]|\r\n|\r(?!\n)|\n)*("(?=(?:api[_-]?key|token|secret|password)["']?[ \t]*:)|")/gi,
			'$1[REDACTED]$2',
		)
		// Separate adjacent assignments without splitting an assignment's opening quote.
		.replace(
			/(\[REDACTED\])"(?=(?:api[_-]?key|token|secret|password)["']?[ \t]*:)/gi,
			'$1"\n"',
		)
		.replace(
			/(\[REDACTED\])(?=(?:(?:[A-Z][A-Z0-9_]*_)?(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD))[ \t]*[=:])/gi,
			'$1"\n',
		)
		.replace(
			/((["'])[^"'\r\n]*[=: \t])(["'])(?=(?:(?:["']?(?:api[_-]?key|token|secret|password)["']?[ \t]*:)|(?:(?:[A-Z][A-Z0-9_]*_)?(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD)[ \t]*[=:])))/gi,
			'$1$3\n$3$3',
		)
		.replace(
			/(?<=[^\s"'=:])(["'])(?=(?:(?:["']?(?:api[_-]?key|token|secret|password)["']?[ \t]*:)|(?:(?:[A-Z][A-Z0-9_]*_)?(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD)[ \t]*[=:])))/gi,
			'\n$1$1',
		)
		.replace(
			/\b(authorization[ \t]*:[ \t]*(?:\r?\n[ \t]+)?)(?:(?:Bearer|Basic)(?:[ \t]+(?:\r?\n[ \t]+)?|\r?\n[ \t]+))?(?!\[REDACTED\])(?:"(?:[^"\r\n]|\r\n|\r(?!\n)|\n)*"|"[^"\r\n]*|'(?:[^'\r\n]|\r\n|\r(?!\n)|\n)*'|'[^'\r\n]*|[^\s,;"'}\]]+)/gi,
			'$1[REDACTED]',
		)
		.replace(
			/(["'](?:api[_-]?key|token|secret|password)["'][ \t]*:[ \t]*(?:\r?\n[ \t]+)?)(?!\[REDACTED\])(?:"(?:[^"\r\n]|\r\n|\r(?!\n)|\n)*"|"[^"\r\n]*|'(?:[^'\r\n]|\r\n|\r(?!\n)|\n)*'|'[^'\r\n]*|[^\s,"'}\]&]+)/gi,
			'$1[REDACTED]',
		)
		.replace(
			/\b((?:(?:[A-Z][A-Z0-9_]*_)?(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD)|api[_-]?key|token|secret|password)[ \t]*[=:][ \t]*(?:\r?\n[ \t]+)?)(?!\[REDACTED\])(?:"(?:[^"\r\n]|\r\n|\r(?!\n)|\n)*"|"[^"\r\n]*|'(?:[^'\r\n]|\r\n|\r(?!\n)|\n)*'|'[^'\r\n]*|[^\s,"'}\]&]+)/gi,
			'$1[REDACTED]',
		)
		.replace(
			/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
			'$1[REDACTED]',
		)
		.replace(
			/([?&](?:api[_-]?key|token|secret|password)=)[^&#\s]+/gi,
			'$1[REDACTED]',
		)
		.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
}
