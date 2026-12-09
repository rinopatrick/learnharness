const MAX_ERROR_SUMMARY_LENGTH = 280;
const FALLBACK_ERROR_MESSAGE = "An unexpected error interrupted this view.";

/** Redact credential-shaped tokens and normalize whitespace for safe UI display. */
export function sanitizeErrorText(text: string): string {
	const cleaned = text
		.replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
		.replace(/\b(?:sk|rk|pk|ghp|gho|glpat|xoxb|xoxp|AIza)[_-]?[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]")
		.replace(/([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|secret|code|password)=)([^&\s]+)/gi, "$1[REDACTED]")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length <= MAX_ERROR_SUMMARY_LENGTH) return cleaned;
	return `${cleaned.slice(0, MAX_ERROR_SUMMARY_LENGTH - 1)}…`;
}

export interface ErrorDetails {
	reference: string | null;
	summary: string;
	copyPayload: string;
}

/** Extract concise reference digest + sanitized message for collapsed error details. */
export function extractErrorDetails(error: unknown): ErrorDetails {
	let reference: string | null = null;
	let summary = FALLBACK_ERROR_MESSAGE;

	if (typeof error === "string") {
		const sanitized = sanitizeErrorText(error);
		if (sanitized) summary = sanitized;
	} else if (error && typeof error === "object") {
		const record = error as { digest?: unknown; message?: unknown };
		if (typeof record.digest === "string" && record.digest.trim()) {
			reference = sanitizeErrorText(record.digest);
		}
		if (typeof record.message === "string" && record.message.trim()) {
			const sanitized = sanitizeErrorText(record.message);
			if (sanitized) summary = sanitized;
		}
	}

	const copyLines = [
		reference ? `Reference: ${reference}` : null,
		`Message: ${summary}`,
	].filter((line): line is string => Boolean(line));

	return {
		reference,
		summary,
		copyPayload: copyLines.join("\n"),
	};
}
