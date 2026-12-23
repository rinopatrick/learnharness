import { isPlainObject, isValidNodeId } from "./domain.ts";
import { hasExactKeys, isValidIsoTimestamp } from "./media.ts";
import {
	MAX_LOCAL_VERIFIER_EXECUTABLE_PATH_LENGTH,
	MAX_LOCAL_VERIFIER_PURPOSE_LENGTH,
	MAX_LOCAL_VERIFIER_SCRIPT_LENGTH,
} from "./local-verifier.ts";
import {
	LOCAL_PROCESS_STATUSES,
	type LocalProcessObservation,
	type LocalProcessStatus,
} from "./local-process.ts";

export const VERIFICATION_PHASES = ["presolve", "critique", "warmup"] as const;
export type VerificationPhase = (typeof VERIFICATION_PHASES)[number];

export const VERIFICATION_APPROVALS = ["auto", "approved", "denied", "refused_off"] as const;
export type VerificationApproval = (typeof VERIFICATION_APPROVALS)[number];

export const VERIFICATION_RUNTIMES = ["python", "g++"] as const;
export type VerificationRuntime = (typeof VERIFICATION_RUNTIMES)[number];

export const GENERATION_VERIFICATION_STATUSES = ["skipped_off", "not_applicable", "ran"] as const;
export type GenerationVerificationStatus = (typeof GENERATION_VERIFICATION_STATUSES)[number];

export const MAX_VERIFICATION_OBSERVATIONS_PER_ATTEMPT = 16;
export const MAX_VERIFICATION_ARGS = 16;
export const MAX_VERIFICATION_ARG_LENGTH = 512;

export interface VerificationObservation {
	readonly id: string;
	readonly phase: VerificationPhase;
	readonly approval: VerificationApproval;
	readonly runtime: VerificationRuntime;
	readonly executable: string;
	readonly args: readonly string[];
	readonly script: string;
	readonly purpose: string;
	readonly requestedAt: string;
	readonly completedAt: string;
	readonly spawned: boolean;
	readonly process: LocalProcessObservation | null;
}

export interface GenerationVerification {
	readonly status: GenerationVerificationStatus;
	readonly observations: readonly VerificationObservation[];
}

const PHASE_SET: ReadonlySet<string> = new Set(VERIFICATION_PHASES);
const APPROVAL_SET: ReadonlySet<string> = new Set(VERIFICATION_APPROVALS);
const RUNTIME_SET: ReadonlySet<string> = new Set(VERIFICATION_RUNTIMES);
const PROCESS_STATUS_SET: ReadonlySet<string> = new Set(LOCAL_PROCESS_STATUSES);
const GENERATION_STATUS_SET: ReadonlySet<string> = new Set(GENERATION_VERIFICATION_STATUSES);

const PROCESS_REQUIRED_KEYS = [
	"status",
	"exitCode",
	"stdout",
	"stderr",
	"stdoutTruncated",
	"stderrTruncated",
] as const;
const PROCESS_ALLOWED_KEYS: ReadonlySet<string> = new Set([...PROCESS_REQUIRED_KEYS, "message"]);

const OBSERVATION_KEYS = [
	"id",
	"phase",
	"approval",
	"runtime",
	"executable",
	"args",
	"script",
	"purpose",
	"requestedAt",
	"completedAt",
	"spawned",
	"process",
] as const;

const GENERATION_KEYS = ["status", "observations"] as const;

export function isVerificationPhase(value: unknown): value is VerificationPhase {
	return typeof value === "string" && PHASE_SET.has(value);
}

export function isVerificationApproval(value: unknown): value is VerificationApproval {
	return typeof value === "string" && APPROVAL_SET.has(value);
}

export function isVerificationRuntime(value: unknown): value is VerificationRuntime {
	return typeof value === "string" && RUNTIME_SET.has(value);
}

export function isLocalProcessStatus(value: unknown): value is LocalProcessStatus {
	return typeof value === "string" && PROCESS_STATUS_SET.has(value);
}

export function isValidLocalProcessObservation(value: unknown): value is LocalProcessObservation {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!PROCESS_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of PROCESS_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	if (!isLocalProcessStatus(value.status)) return false;
	if (value.exitCode !== null && (typeof value.exitCode !== "number" || !Number.isSafeInteger(value.exitCode))) {
		return false;
	}
	if (typeof value.stdout !== "string" || typeof value.stderr !== "string") return false;
	if (typeof value.stdoutTruncated !== "boolean" || typeof value.stderrTruncated !== "boolean") return false;
	if (value.message !== undefined && (typeof value.message !== "string" || value.message.length > 2_000)) {
		return false;
	}
	return true;
}

export function isValidVerificationObservation(value: unknown): value is VerificationObservation {
	if (!isPlainObject(value) || !hasExactKeys(value, OBSERVATION_KEYS)) return false;
	if (!isValidNodeId(value.id) || !isVerificationPhase(value.phase) || !isVerificationApproval(value.approval)) {
		return false;
	}
	if (!isVerificationRuntime(value.runtime)) return false;
	if (
		typeof value.executable !== "string" ||
		value.executable.trim().length === 0 ||
		value.executable.length > MAX_LOCAL_VERIFIER_EXECUTABLE_PATH_LENGTH
	) {
		return false;
	}
	if (!Array.isArray(value.args) || value.args.length > MAX_VERIFICATION_ARGS) return false;
	for (const arg of value.args) {
		if (typeof arg !== "string" || arg.length > MAX_VERIFICATION_ARG_LENGTH) return false;
	}
	if (typeof value.script !== "string" || value.script.length > MAX_LOCAL_VERIFIER_SCRIPT_LENGTH) return false;
	if (
		typeof value.purpose !== "string" ||
		value.purpose.trim().length === 0 ||
		value.purpose.length > MAX_LOCAL_VERIFIER_PURPOSE_LENGTH
	) {
		return false;
	}
	if (!isValidIsoTimestamp(value.requestedAt) || !isValidIsoTimestamp(value.completedAt)) return false;
	if (typeof value.spawned !== "boolean") return false;
	if (value.process !== null && !isValidLocalProcessObservation(value.process)) return false;
	if (value.spawned && value.process === null) return false;
	if (!value.spawned && value.process !== null) return false;
	return true;
}

export function isValidVerificationObservationList(
	value: unknown,
): value is VerificationObservation[] {
	if (!Array.isArray(value) || value.length > MAX_VERIFICATION_OBSERVATIONS_PER_ATTEMPT) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isValidVerificationObservation(item) || seen.has(item.id)) return false;
		seen.add(item.id);
	}
	return true;
}

export function isValidGenerationVerification(value: unknown): value is GenerationVerification {
	if (!isPlainObject(value) || !hasExactKeys(value, GENERATION_KEYS)) return false;
	if (typeof value.status !== "string" || !GENERATION_STATUS_SET.has(value.status)) return false;
	return isValidVerificationObservationList(value.observations);
}

export function cloneLocalProcessObservation(
	observation: LocalProcessObservation,
): LocalProcessObservation {
	return {
		status: observation.status,
		exitCode: observation.exitCode,
		stdout: observation.stdout,
		stderr: observation.stderr,
		stdoutTruncated: observation.stdoutTruncated,
		stderrTruncated: observation.stderrTruncated,
		...(observation.message !== undefined ? { message: observation.message } : {}),
	};
}

export function cloneVerificationObservation(
	observation: VerificationObservation,
): VerificationObservation {
	return {
		id: observation.id,
		phase: observation.phase,
		approval: observation.approval,
		runtime: observation.runtime,
		executable: observation.executable,
		args: [...observation.args],
		script: observation.script,
		purpose: observation.purpose,
		requestedAt: observation.requestedAt,
		completedAt: observation.completedAt,
		spawned: observation.spawned,
		process: observation.process === null ? null : cloneLocalProcessObservation(observation.process),
	};
}

export function cloneGenerationVerification(
	value: GenerationVerification,
): GenerationVerification {
	return {
		status: value.status,
		observations: value.observations.map(cloneVerificationObservation),
	};
}

export function appendVerificationObservation(
	existing: readonly VerificationObservation[],
	observation: VerificationObservation,
): VerificationObservation[] {
	const next = existing.map(cloneVerificationObservation);
	if (next.length >= MAX_VERIFICATION_OBSERVATIONS_PER_ATTEMPT) {
		next.shift();
	}
	next.push(cloneVerificationObservation(observation));
	return next;
}

export function critiqueVerificationSpawned(
	observations: readonly VerificationObservation[],
): boolean {
	return observations.some((entry) => entry.phase === "critique" && entry.spawned);
}
