function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export const LOCAL_VERIFIER_APPROVAL_MODES = ["confirm", "auto"] as const;
export type LocalVerifierApprovalMode = (typeof LOCAL_VERIFIER_APPROVAL_MODES)[number];

export const DEFAULT_LOCAL_VERIFIER_TIMEOUT_MS = 30_000;
export const DEFAULT_LOCAL_VERIFIER_OUTPUT_CAP_BYTES = 65_536;
export const MIN_LOCAL_VERIFIER_TIMEOUT_MS = 1_000;
export const MAX_LOCAL_VERIFIER_TIMEOUT_MS = 120_000;
export const MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES = 1_024;
export const MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES = 1_048_576;
export const MAX_LOCAL_VERIFIER_EXECUTABLE_PATH_LENGTH = 512;
export const MAX_LOCAL_VERIFIER_SCRIPT_LENGTH = 60_000;
export const MAX_LOCAL_VERIFIER_PURPOSE_LENGTH = 400;

export const LOCAL_VERIFIER_NON_SANDBOX_NOTICE =
	"AI Local Verifier is not sandboxed. Approved scripts run on this computer with your operating-system user permissions and can read files, use the network, and launch other programs. Timeouts and output caps are operational limits, not isolation. Leave this OFF unless you intend to run local code.";

export const LOCAL_VERIFIER_OFF_REFUSAL =
	"AI Local Verifier is OFF. Enable it in Plugin Settings before requesting a local verification run.";

export interface LocalVerifierSettings {
	readonly enabled: boolean;
	readonly approvalMode: LocalVerifierApprovalMode;
	readonly pythonExecutable: string;
	readonly gppExecutable: string;
	readonly timeoutMs: number;
	readonly stdoutCapBytes: number;
	readonly stderrCapBytes: number;
}

const LOCAL_VERIFIER_KEYS = [
	"enabled",
	"approvalMode",
	"pythonExecutable",
	"gppExecutable",
	"timeoutMs",
	"stdoutCapBytes",
	"stderrCapBytes",
] as const;
const LOCAL_VERIFIER_KEY_SET: ReadonlySet<string> = new Set(LOCAL_VERIFIER_KEYS);
const APPROVAL_MODE_SET: ReadonlySet<string> = new Set(LOCAL_VERIFIER_APPROVAL_MODES);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

export function defaultLocalVerifierSettings(): LocalVerifierSettings {
	return {
		enabled: false,
		approvalMode: "confirm",
		pythonExecutable: "python",
		gppExecutable: "g++",
		timeoutMs: DEFAULT_LOCAL_VERIFIER_TIMEOUT_MS,
		stdoutCapBytes: DEFAULT_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
		stderrCapBytes: DEFAULT_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
	};
}

export function isLocalVerifierApprovalMode(value: unknown): value is LocalVerifierApprovalMode {
	return typeof value === "string" && APPROVAL_MODE_SET.has(value);
}

function isBoundedExecutablePath(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.trim().length > 0 &&
		value === value.trim() &&
		value.length <= MAX_LOCAL_VERIFIER_EXECUTABLE_PATH_LENGTH &&
		!CONTROL_CHAR_PATTERN.test(value)
	);
}

function isBoundedTimeoutMs(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= MIN_LOCAL_VERIFIER_TIMEOUT_MS &&
		value <= MAX_LOCAL_VERIFIER_TIMEOUT_MS
	);
}

function isBoundedCapBytes(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES &&
		value <= MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES
	);
}

export function isValidLocalVerifierSettings(value: unknown): value is LocalVerifierSettings {
	if (!isPlainObject(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== LOCAL_VERIFIER_KEYS.length) return false;
	for (const key of keys) {
		if (!LOCAL_VERIFIER_KEY_SET.has(key)) return false;
	}
	return (
		typeof value.enabled === "boolean" &&
		isLocalVerifierApprovalMode(value.approvalMode) &&
		isBoundedExecutablePath(value.pythonExecutable) &&
		isBoundedExecutablePath(value.gppExecutable) &&
		isBoundedTimeoutMs(value.timeoutMs) &&
		isBoundedCapBytes(value.stdoutCapBytes) &&
		isBoundedCapBytes(value.stderrCapBytes)
	);
}

export function normalizeLocalVerifierSettings(value: unknown): LocalVerifierSettings {
	if (value === undefined) return defaultLocalVerifierSettings();
	if (!isPlainObject(value)) {
		throw new Error("localVerifier must be an object.");
	}
	for (const key of Object.keys(value)) {
		if (!LOCAL_VERIFIER_KEY_SET.has(key)) {
			throw new Error(`Unexpected field "${key}" in localVerifier.`);
		}
	}
	const defaults = defaultLocalVerifierSettings();
	const enabled = value.enabled === undefined ? defaults.enabled : value.enabled;
	if (typeof enabled !== "boolean") {
		throw new Error("localVerifier.enabled must be a boolean.");
	}
	const approvalMode = value.approvalMode === undefined ? defaults.approvalMode : value.approvalMode;
	if (!isLocalVerifierApprovalMode(approvalMode)) {
		throw new Error('localVerifier.approvalMode must be "confirm" or "auto".');
	}
	const pythonExecutable =
		value.pythonExecutable === undefined
			? defaults.pythonExecutable
			: typeof value.pythonExecutable === "string"
				? value.pythonExecutable.trim()
				: value.pythonExecutable;
	if (!isBoundedExecutablePath(pythonExecutable)) {
		throw new Error("localVerifier.pythonExecutable must be a non-empty path without control characters.");
	}
	const gppExecutable =
		value.gppExecutable === undefined
			? defaults.gppExecutable
			: typeof value.gppExecutable === "string"
				? value.gppExecutable.trim()
				: value.gppExecutable;
	if (!isBoundedExecutablePath(gppExecutable)) {
		throw new Error("localVerifier.gppExecutable must be a non-empty path without control characters.");
	}
	const timeoutMs = value.timeoutMs === undefined ? defaults.timeoutMs : value.timeoutMs;
	if (!isBoundedTimeoutMs(timeoutMs)) {
		throw new Error(
			`localVerifier.timeoutMs must be a whole number between ${MIN_LOCAL_VERIFIER_TIMEOUT_MS} and ${MAX_LOCAL_VERIFIER_TIMEOUT_MS}.`,
		);
	}
	const stdoutCapBytes = value.stdoutCapBytes === undefined ? defaults.stdoutCapBytes : value.stdoutCapBytes;
	if (!isBoundedCapBytes(stdoutCapBytes)) {
		throw new Error(
			`localVerifier.stdoutCapBytes must be a whole number between ${MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES} and ${MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES}.`,
		);
	}
	const stderrCapBytes = value.stderrCapBytes === undefined ? defaults.stderrCapBytes : value.stderrCapBytes;
	if (!isBoundedCapBytes(stderrCapBytes)) {
		throw new Error(
			`localVerifier.stderrCapBytes must be a whole number between ${MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES} and ${MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES}.`,
		);
	}
	return {
		enabled,
		approvalMode,
		pythonExecutable,
		gppExecutable,
		timeoutMs,
		stdoutCapBytes,
		stderrCapBytes,
	};
}

export function mergeLocalVerifierSettings(
	existing: LocalVerifierSettings,
	patch: unknown,
): LocalVerifierSettings {
	if (!isPlainObject(patch)) {
		throw new Error("localVerifier must be an object.");
	}
	return normalizeLocalVerifierSettings({ ...existing, ...patch });
}
