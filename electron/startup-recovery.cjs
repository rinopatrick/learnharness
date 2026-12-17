const fs = require("node:fs");
const http = require("node:http");
const { performance } = require("node:perf_hooks");

const CONNECT_TIMEOUT_MS = 30_000;
const STARTUP_TIMEOUT_MS = 120_000;
const POLL_RETRY_MS = 200;
const MAX_LOG_REASON_LENGTH = 1200;
const MAX_DIALOG_REASON_LENGTH = 240;

/**
 * Strip terminal control sequences and redact credential-shaped tokens so startup
 * failures can be written to main.log or shown in dialogs without leaking secrets.
 */
function sanitizeDiagnosticText(text) {
	if (typeof text !== "string") return "";
	return text
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]")
		.replace(/\b(?:sk|rk|pk|ghp|gho|glpat|xoxb|xoxp|AIza)[_-]?[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]")
		.replace(/([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|secret|code|password)=)([^&\s]+)/gi, "$1[REDACTED]")
		.replace(/((?:LH_DESKTOP_API_SECRET|x-lh-desktop-secret|x-api-key|authorization)[=:\s]+)([^\s,;]+)/gi, "$1[REDACTED]")
		.trim();
}

function truncateText(text, maxLength) {
	if (text.length <= maxLength) return text;
	return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Format an arbitrary promise rejection safely for main.log without stringifying
 * arbitrary objects that could hold OAuth tokens, cookies, or API keys.
 */
function formatRejectionReason(reason) {
	if (reason instanceof Error) {
		const name = sanitizeDiagnosticText(reason.name || "Error") || "Error";
		const message = sanitizeDiagnosticText(reason.message || "");
		const code = reason.code !== undefined ? ` [${sanitizeDiagnosticText(String(reason.code))}]` : "";
		const header = message ? `${name}${code}: ${message}` : `${name}${code}`;
		const stackLines = typeof reason.stack === "string"
			? sanitizeDiagnosticText(reason.stack)
					.split(/\r?\n/)
					.slice(1, 5)
					.map((line) => line.trim())
					.filter(Boolean)
			: [];
		const formatted = stackLines.length > 0 ? `${header} | ${stackLines.join(" <- ")}` : header;
		return truncateText(formatted, MAX_LOG_REASON_LENGTH);
	}
	if (reason === null || reason === undefined) {
		return String(reason);
	}
	if (typeof reason === "object") {
		const ctorName = reason.constructor?.name || "Object";
		const safeCode = typeof reason.code === "string" || typeof reason.code === "number"
			? ` code=${sanitizeDiagnosticText(String(reason.code))}`
			: "";
		const safeMsg = typeof reason.message === "string" && reason.message
			? `: ${sanitizeDiagnosticText(reason.message)}`
			: "";
		return truncateText(`[object ${ctorName}${safeCode}]${safeMsg}`, MAX_LOG_REASON_LENGTH);
	}
	return truncateText(sanitizeDiagnosticText(String(reason)), MAX_LOG_REASON_LENGTH);
}

function abortError(signal) {
	if (signal?.reason instanceof Error) return signal.reason;
	return new Error("Packaged startup aborted");
}

function wrapChildError(err) {
	if (err instanceof Error) {
		return new Error(`Failed to start LearnHarness server: ${sanitizeDiagnosticText(err.message)}`, { cause: err });
	}
	return new Error(`Failed to start LearnHarness server: ${formatRejectionReason(err)}`);
}

/**
 * Next listens before initializing the request handlers and rendering Home.
 * Keep the first connected request alive during a cold start. Both deadlines
 * run from the start of this attempt, even if a socket resets and we retry.
 */
function waitForPackagedServer(url, child, {
	signal, timeoutMs = STARTUP_TIMEOUT_MS, connectTimeoutMs = CONNECT_TIMEOUT_MS,
	retryMs = POLL_RETRY_MS, httpModule = http, log,
} = {}) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(abortError(signal));
			return;
		}
		if (!child) {
			reject(new Error("LearnHarness server process could not be started"));
			return;
		}
		if (child.__lhStartupError) {
			reject(wrapChildError(child.__lhStartupError));
			return;
		}
		if ((child.exitCode !== null && child.exitCode !== undefined) || child.signalCode) {
			reject(new Error(`LearnHarness server exited before ready (code=${child.exitCode ?? "null"} signal=${child.signalCode ?? "null"})`));
			return;
		}

		const startedAt = performance.now();
		const elapsed = () => Math.round(performance.now() - startedAt);
		let connectedAt = null;
		let settled = false;
		let retryTimer = null;
		let connectTimer = null;
		let deadlineTimer = null;
		let activeRequest = null;

		const onConnected = () => {
			if (settled || connectedAt !== null) return;
			connectedAt = elapsed();
			clearTimeout(connectTimer);
			log?.(`startup: TCP connected in ${connectedAt}ms, waiting for Home`);
		};

		const cleanup = () => {
			clearTimeout(connectTimer);
			if (retryTimer) {
				clearTimeout(retryTimer);
				retryTimer = null;
			}
			if (deadlineTimer) {
				clearTimeout(deadlineTimer);
				deadlineTimer = null;
			}
			if (activeRequest) {
				activeRequest.socket?.removeListener?.("connect", onConnected);
				try {
					activeRequest.destroy();
				} catch {
					/* ignore */
				}
				activeRequest = null;
			}
			child.removeListener?.("error", onChildError);
			child.removeListener?.("exit", onChildExit);
			signal?.removeEventListener?.("abort", onAbort);
		};

		const succeed = () => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(true);
		};

		const fail = (err) => {
			if (settled) return;
			settled = true;
			log?.(`startup: failed after ${elapsed()}ms while waiting for ${connectedAt === null ? "TCP connection" : "Home"}`);
			cleanup();
			reject(err);
		};

		const onChildError = (err) => {
			fail(wrapChildError(err));
		};

		const onChildExit = (code, signalCode) => {
			fail(new Error(`LearnHarness server exited before ready (code=${code ?? "null"} signal=${signalCode ?? "null"})`));
		};

		const onAbort = () => {
			fail(abortError(signal));
		};

		const scheduleRetry = () => {
			if (settled) return;
			retryTimer = setTimeout(probe, retryMs);
		};

		const probe = () => {
			if (settled) return;
			if (signal?.aborted) {
				onAbort();
				return;
			}
			try {
				const onResponse = (res) => {
					res.on?.("error", () => {});
					res.resume();
					if (settled || activeRequest !== req) return;
					onConnected();
					const total = elapsed();
					log?.(`startup: Home HTTP ${res.statusCode} in ${total - connectedAt}ms (${total}ms total)`);
					if (res.statusCode !== 200) {
						fail(new Error(`LearnHarness Home returned HTTP ${res.statusCode ?? "unknown"} during startup`));
						return;
					}
					succeed();
				};
				const req = typeof httpModule.Agent === "function"
					? httpModule.get(url, { agent: false }, onResponse)
					: httpModule.get(url, onResponse);
				activeRequest = req;
				req.once("socket", (socket) => {
					if (settled || activeRequest !== req || connectedAt !== null) return;
					if (socket.connecting) socket.once("connect", onConnected);
					else if (socket.readyState === "open") onConnected();
				});
				req.on("error", () => {
					if (settled || activeRequest !== req) return;
					req.socket?.removeListener?.("connect", onConnected);
					activeRequest = null;
					try {
						req.destroy();
					} catch {
						/* ignore */
					}
					scheduleRetry();
				});
			} catch {
				scheduleRetry();
			}
		};

		child.on?.("error", onChildError);
		child.on?.("exit", onChildExit);
		signal?.addEventListener?.("abort", onAbort, { once: true });

		const timeout = (ms) => {
			const seconds = Math.max(1, Math.round(ms / 1000));
			const phase = connectedAt === null ? "to accept a connection" : "to serve Home";
			fail(new Error(`Timed out waiting for LearnHarness server ${phase} after ${seconds}s`));
		};
		connectTimer = setTimeout(() => timeout(connectTimeoutMs), connectTimeoutMs);
		deadlineTimer = setTimeout(() => timeout(timeoutMs), timeoutMs);

		probe();
	});
}

function describeStartupFailure(error, logFilePath) {
	const raw = error instanceof Error ? error.message : typeof error === "string" ? error : formatRejectionReason(error);
	const concise = truncateText(sanitizeDiagnosticText(raw).replace(/\s+/g, " "), MAX_DIALOG_REASON_LENGTH);
	const logNote = logFilePath ? `Log file: ${logFilePath}` : "";
	const detail = [concise, logNote].filter(Boolean).join("\n\n");
	return {
		title: "LearnHarness failed to start",
		message: "The local LearnHarness server could not be started.",
		detail,
	};
}

/**
 * Show an interactive native recovery dialog on packaged startup failure and return
 * either "retry" or "quit". Loops cleanly when the user opens the log folder.
 */
async function promptStartupFailure({
	dialog,
	shell,
	fsModule = fs,
	logsDir,
	logFilePath,
	error,
	log,
	isReady = true,
	allowRetry = true,
} = {}) {
	const { title, message, detail } = describeStartupFailure(error, logFilePath);

	if (!isReady) {
		if (dialog && typeof dialog.showErrorBox === "function") {
			try {
				dialog.showErrorBox(title, `${message}${detail ? `\n\n${detail}` : ""}`);
			} catch {
				/* best effort */
			}
		}
		return "quit";
	}

	if (!dialog || typeof dialog.showMessageBox !== "function") {
		return "quit";
	}

	const buttons = allowRetry ? ["Retry", "Open log folder", "Quit"] : ["Open log folder", "Quit"];
	const retryIndex = allowRetry ? 0 : -1;
	const openLogsIndex = allowRetry ? 1 : 0;
	const defaultId = allowRetry ? 0 : 1;
	const cancelId = allowRetry ? 2 : 1;

	while (true) {
		try {
			const result = await dialog.showMessageBox({
				type: "error",
				title,
				message,
				detail,
				buttons,
				defaultId,
				cancelId,
				noLink: true,
			});
			const response = result?.response;
			if (retryIndex !== -1 && response === retryIndex) {
				return "retry";
			}
			if (response === openLogsIndex) {
				if (logsDir) {
					try {
						fsModule.mkdirSync(logsDir, { recursive: true });
					} catch {
						/* best effort */
					}
					const openErr = await shell?.openPath?.(logsDir);
					if (openErr) {
						log?.(`failed to open log folder (${logsDir}): ${openErr}`);
					}
				}
				continue;
			}
			return "quit";
		} catch (dialogErr) {
			log?.(`startup failure dialog error: ${formatRejectionReason(dialogErr)}`);
			return "quit";
		}
	}
}

module.exports = {
	CONNECT_TIMEOUT_MS,
	STARTUP_TIMEOUT_MS,
	POLL_RETRY_MS,
	sanitizeDiagnosticText,
	formatRejectionReason,
	waitForPackagedServer,
	describeStartupFailure,
	promptStartupFailure,
};
