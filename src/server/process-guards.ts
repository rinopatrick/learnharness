const GUARD_KEY = Symbol.for("lh.process.unhandledRejectionGuard");

const MAX_REJECTION_TEXT_CHARS = 4096;

interface GuardEntry {
	listener: (reason: unknown, promise: Promise<unknown>) => void;
}

type GuardGlobal = typeof globalThis & {
	[GUARD_KEY]?: GuardEntry;
};

function clampText(text: string): string {
	return text.length <= MAX_REJECTION_TEXT_CHARS
		? text
		: `${text.slice(0, MAX_REJECTION_TEXT_CHARS)}… [truncated]`;
}

/** Format an unhandled rejection reason without serializing arbitrary object
 *  properties that could contain API keys, auth headers, or OAuth tokens. */
export function formatRejectionError(reason: unknown): string {
	if (reason instanceof Error) {
		const header = `${reason.name || "Error"}: ${reason.message || "(no message)"}`;
		if (reason.stack) {
			return clampText(reason.stack.includes(header) ? reason.stack : `${header}\n${reason.stack}`);
		}
		return clampText(header);
	}
	if (
		reason === null ||
		reason === undefined ||
		typeof reason === "string" ||
		typeof reason === "number" ||
		typeof reason === "boolean" ||
		typeof reason === "bigint" ||
		typeof reason === "symbol"
	) {
		return clampText(String(reason));
	}
	const tag = Object.prototype.toString.call(reason);
	return `[non-Error rejection: ${tag}]`;
}

/** Install one idempotent process-level unhandledRejection logger on the server
 *  so fire-and-forget async failures log safely without crashing Node 24.
 *  Skipped under NODE_ENV=test unless `force` is true. */
export function installUnhandledRejectionGuard(
	options?: { force?: boolean; log?: (line: string) => void },
): boolean {
	if (process.env.NODE_ENV === "test" && !options?.force) return false;
	const g = globalThis as GuardGlobal;
	if (g[GUARD_KEY]) return false;

	const log = options?.log ?? console.error;
	const listener = (reason: unknown) => {
		log(`[server] Unhandled promise rejection: ${formatRejectionError(reason)}`);
	};
	process.on("unhandledRejection", listener);
	g[GUARD_KEY] = { listener };
	return true;
}

/** Remove the installed unhandledRejection guard (intended for test teardown). */
export function uninstallUnhandledRejectionGuard(): void {
	const g = globalThis as GuardGlobal;
	const entry = g[GUARD_KEY];
	if (!entry) return;
	process.off("unhandledRejection", entry.listener);
	delete g[GUARD_KEY];
}
