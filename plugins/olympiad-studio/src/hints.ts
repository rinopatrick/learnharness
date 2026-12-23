import type {
	AttemptObservation,
	AttemptRecord,
	MAX_ATTEMPT_OBSERVATIONS as AttemptsMaxObservations,
	MAX_OBSERVATION_TEXT_LENGTH as AttemptsMaxObservationTextLength,
	ObservationKind,
} from "./attempts.ts";
import {
	isPlainObject,
	isValidModelOverridePin,
	isValidNodeId,
	type OlympiadThinkingLevel,
} from "./domain.ts";
import { hasExactKeys, isValidIsoTimestamp } from "./media.ts";
import type { StoredTaskRecord } from "./tasks.ts";

export const HINT_RUNGS = ["H1", "H2", "H3", "H4"] as const;
export type HintRung = (typeof HINT_RUNGS)[number];

export const MAX_HINTS_PER_ATTEMPT = HINT_RUNGS.length;
export const MAX_HINT_TEXT_LENGTH = 8_000;
export const MAX_HINT_WARNINGS = 8;
export const MAX_HINT_WARNING_LENGTH = 400;
export const MAX_HINT_INSPECTED_ATTACHMENTS = 32;
export const MAX_PRESOLVE_SOLUTION_LENGTH = 60_000;
export const MAX_PRESOLVE_CAVEATS = 12;
export const MAX_PRESOLVE_CAVEAT_LENGTH = 400;

export const HINT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;

export const HINT_GROUNDING_SOURCES = ["official_reference", "generated_reference", "ai_presolve"] as const;
export type HintGroundingSource = (typeof HINT_GROUNDING_SOURCES)[number];

export const HINT_VISION_MODES = [
	"none",
	"native_tool_images",
	"vision_slot_summary",
	"unavailable_fallback",
] as const;
export type HintVisionMode = (typeof HINT_VISION_MODES)[number];

export const PRESOLVE_CONFIDENCES = ["high", "medium", "low"] as const;
export type PresolveConfidence = (typeof PRESOLVE_CONFIDENCES)[number];

export interface HintRungSpec {
	readonly rung: HintRung;
	readonly order: number;
	readonly label: string;
	readonly summary: string;
	readonly coachRule: string;
	readonly forbiddenReveal: string;
}

export const HINT_LADDER: readonly HintRungSpec[] = Object.freeze([
	Object.freeze({
		rung: "H1" as const,
		order: 1,
		label: "Observational question",
		summary: "Small observational question for framing and noticing structure without revealing a strategy or lemma.",
		coachRule:
			"Ask one focused observational question or draw attention to a single structural feature in the statement or the learner's notes without naming a strategy, invariant, or lemma.",
		forbiddenReveal: "Do not reveal the solution strategy, key lemma, construction, or step outline.",
	}),
	Object.freeze({
		rung: "H2" as const,
		order: 2,
		label: "General strategy / pattern",
		summary: "General method family, invariant, or representation shift without proving or executing the crux.",
		coachRule:
			"Suggest a general strategy, method family, invariant, or representation shift aligned with the learner's logged exploration while withholding the decisive lemma and execution.",
		forbiddenReveal: "Do not state the key lemma, exact crux proof, or full step-by-step derivation.",
	}),
	Object.freeze({
		rung: "H3" as const,
		order: 3,
		label: "Key lemma / crux idea",
		summary: "Pivotal intermediate lemma or crux idea while leaving its proof and execution to the learner.",
		coachRule:
			"State the pivotal intermediate lemma, construction, or crux idea clearly while leaving its proof, calculations, and downstream execution to the learner.",
		forbiddenReveal: "Do not prove the lemma, execute the full calculations, or reveal the complete solution.",
	}),
	Object.freeze({
		rung: "H4" as const,
		order: 4,
		label: "Main step outline",
		summary: "Ordered high-level milestones connecting the argument without dumping the complete official solution.",
		coachRule:
			"Provide an ordered high-level milestone outline showing how the main steps fit together while withholding line-by-line execution and never dumping the complete official solution.",
		forbiddenReveal: "Do not dump the complete official solution, full algebraic walk-through, or verbatim final proof.",
	}),
]);

export const HINT_RUNG_SPECS: Readonly<Record<HintRung, HintRungSpec>> = Object.freeze({
	H1: HINT_LADDER[0]!,
	H2: HINT_LADDER[1]!,
	H3: HINT_LADDER[2]!,
	H4: HINT_LADDER[3]!,
});

export interface AttemptObservationSnapshot {
	readonly id: string;
	readonly kind: ObservationKind;
	readonly text: string;
	readonly subpartId?: string;
	readonly createdAt: string;
	readonly activeTimeMsAtLog: number;
}

export interface AttemptHintModelMeta {
	readonly provider: string;
	readonly id: string;
	readonly thinkingLevel?: OlympiadThinkingLevel;
}

export interface AttemptHintRecord {
	readonly id: string;
	readonly requestId?: string;
	readonly rung: HintRung;
	readonly text: string;
	readonly groundingSource: HintGroundingSource;
	readonly presolveId?: string;
	readonly subpartId?: string;
	readonly deliveredAt: string;
	readonly activeTimeMsAtHint: number;
	readonly triggeringObservations: readonly AttemptObservationSnapshot[];
	readonly visionMode: HintVisionMode;
	readonly inspectedAttachmentIds: readonly string[];
	readonly warnings?: readonly string[];
	readonly model: AttemptHintModelMeta;
}

export type HintGateState =
	| {
			readonly status: "attempt_closed";
			readonly attemptStatus: "completed" | "abandoned" | "postmortem";
			readonly deliveredRungs: readonly HintRung[];
	  }
	| {
			readonly status: "exhausted";
			readonly deliveredRungs: readonly HintRung[];
	  }
	| {
			readonly status: "locked_needs_observation";
			readonly nextRung: HintRung;
			readonly deliveredRungs: readonly HintRung[];
			readonly totalObservations: number;
			readonly consumedObservationCount: number;
			readonly reason: string;
	  }
	| {
			readonly status: "ready";
			readonly nextRung: HintRung;
			readonly deliveredRungs: readonly HintRung[];
			readonly triggeringObservations: readonly AttemptObservation[];
	  };

export interface StoredPresolveRecord {
	readonly id: string;
	readonly taskId: string;
	readonly contentHash: string;
	readonly solutionMarkdown: string;
	readonly confidence: PresolveConfidence;
	readonly caveats: readonly string[];
	readonly model: AttemptHintModelMeta;
	readonly createdAt: string;
	readonly updatedAt: string;
}

const HINT_RUNG_SET: ReadonlySet<string> = new Set(HINT_RUNGS);
const HINT_GROUNDING_SOURCE_SET: ReadonlySet<string> = new Set(HINT_GROUNDING_SOURCES);
const HINT_VISION_MODE_SET: ReadonlySet<string> = new Set(HINT_VISION_MODES);
const PRESOLVE_CONFIDENCE_SET: ReadonlySet<string> = new Set(PRESOLVE_CONFIDENCES);
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const OBSERVATION_KIND_LOOKUP: Readonly<Record<ObservationKind, true>> = Object.freeze({
	observation: true,
	dead_end: true,
	hypothesis: true,
	sub_result: true,
});
const MAX_OBSERVATION_SNAPSHOTS: typeof AttemptsMaxObservations = 100;
const MAX_OBSERVATION_SNAPSHOT_TEXT_LENGTH: typeof AttemptsMaxObservationTextLength = 4_000;

const OBSERVATION_SNAPSHOT_REQUIRED_KEYS = [
	"id",
	"kind",
	"text",
	"createdAt",
	"activeTimeMsAtLog",
] as const;
const OBSERVATION_SNAPSHOT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...OBSERVATION_SNAPSHOT_REQUIRED_KEYS,
	"subpartId",
]);

const HINT_RECORD_REQUIRED_KEYS = [
	"id",
	"rung",
	"text",
	"groundingSource",
	"deliveredAt",
	"activeTimeMsAtHint",
	"triggeringObservations",
	"visionMode",
	"inspectedAttachmentIds",
	"model",
] as const;
const HINT_RECORD_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...HINT_RECORD_REQUIRED_KEYS,
	"requestId",
	"presolveId",
	"subpartId",
	"warnings",
]);

const PRESOLVE_RECORD_KEYS = [
	"id",
	"taskId",
	"contentHash",
	"solutionMarkdown",
	"confidence",
	"caveats",
	"model",
	"createdAt",
	"updatedAt",
] as const;

// Pure-TS SHA-256 keeps hints.ts browser-safe so frontend views and attempts.ts can import it without bundling node:crypto.
const UTF8_ENCODER = new TextEncoder();
const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, bits: number): number {
	return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(text: string): string {
	const bytes = UTF8_ENCODER.encode(text);
	const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
	const padded = new Uint8Array(paddedLength);
	padded.set(bytes);
	padded[bytes.length] = 0x80;

	const view = new DataView(padded.buffer);
	const bitLength = bytes.length * 8;
	view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000), false);
	view.setUint32(paddedLength - 4, bitLength >>> 0, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;

	const w = new Uint32Array(64);

	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++) {
			w[i] = view.getUint32(offset + i * 4, false);
		}
		for (let i = 16; i < 64; i++) {
			const w15 = w[i - 15]!;
			const w2 = w[i - 2]!;
			const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
			const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
			w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
		}

		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;

		for (let i = 0; i < 64; i++) {
			const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
			const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (s0 + maj) >>> 0;

			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}

		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}

	return [h0, h1, h2, h3, h4, h5, h6, h7]
		.map((word) => word.toString(16).padStart(8, "0"))
		.join("");
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSnapshotObservationKind(value: unknown): value is ObservationKind {
	return typeof value === "string" && Object.hasOwn(OBSERVATION_KIND_LOOKUP, value);
}

function isValidAttemptObservationSnapshot(value: unknown): value is AttemptObservationSnapshot {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!OBSERVATION_SNAPSHOT_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of OBSERVATION_SNAPSHOT_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const { id, kind, text, subpartId, createdAt, activeTimeMsAtLog } = value;
	if (!isValidNodeId(id) || !isSnapshotObservationKind(kind)) return false;
	if (
		typeof text !== "string" ||
		text.trim().length === 0 ||
		text.length > MAX_OBSERVATION_SNAPSHOT_TEXT_LENGTH
	) {
		return false;
	}
	if (subpartId !== undefined && !isValidNodeId(subpartId)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isNonNegativeSafeInt(activeTimeMsAtLog)) return false;
	return true;
}

function cloneObservationSnapshot(snapshot: AttemptObservationSnapshot): AttemptObservationSnapshot {
	return {
		id: snapshot.id,
		kind: snapshot.kind,
		text: snapshot.text,
		...(snapshot.subpartId !== undefined ? { subpartId: snapshot.subpartId } : {}),
		createdAt: snapshot.createdAt,
		activeTimeMsAtLog: snapshot.activeTimeMsAtLog,
	};
}

function cloneHintModelMeta(model: AttemptHintModelMeta): AttemptHintModelMeta {
	return {
		provider: model.provider,
		id: model.id,
		...(model.thinkingLevel !== undefined ? { thinkingLevel: model.thinkingLevel } : {}),
	};
}

export function isHintRung(value: unknown): value is HintRung {
	return typeof value === "string" && HINT_RUNG_SET.has(value);
}

export function isHintGroundingSource(value: unknown): value is HintGroundingSource {
	return typeof value === "string" && HINT_GROUNDING_SOURCE_SET.has(value);
}

export function isHintVisionMode(value: unknown): value is HintVisionMode {
	return typeof value === "string" && HINT_VISION_MODE_SET.has(value);
}

export function isPresolveConfidence(value: unknown): value is PresolveConfidence {
	return typeof value === "string" && PRESOLVE_CONFIDENCE_SET.has(value);
}

export function isValidHintRequestId(value: unknown): value is string {
	return typeof value === "string" && HINT_REQUEST_ID_PATTERN.test(value);
}

export function isValidHintModelMeta(value: unknown): value is AttemptHintModelMeta {
	return isValidModelOverridePin(value);
}

export function isValidAttemptHintRecord(value: unknown): value is AttemptHintRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!HINT_RECORD_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of HINT_RECORD_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}

	const {
		id,
		requestId,
		rung,
		text,
		groundingSource,
		presolveId,
		subpartId,
		deliveredAt,
		activeTimeMsAtHint,
		triggeringObservations,
		visionMode,
		inspectedAttachmentIds,
		warnings,
		model,
	} = value;

	if (!isValidNodeId(id)) return false;
	if (requestId !== undefined && !isValidHintRequestId(requestId)) return false;
	if (!isHintRung(rung)) return false;
	if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_HINT_TEXT_LENGTH) {
		return false;
	}
	if (!isHintGroundingSource(groundingSource)) return false;
	if (groundingSource === "ai_presolve") {
		if (!isValidNodeId(presolveId)) return false;
	} else if (presolveId !== undefined) {
		return false;
	}
	if (subpartId !== undefined && !isValidNodeId(subpartId)) return false;
	if (!isValidIsoTimestamp(deliveredAt) || !isNonNegativeSafeInt(activeTimeMsAtHint)) return false;

	if (
		!Array.isArray(triggeringObservations) ||
		triggeringObservations.length === 0 ||
		triggeringObservations.length > MAX_OBSERVATION_SNAPSHOTS
	) {
		return false;
	}
	const seenSnapshotIds = new Set<string>();
	for (const snapshot of triggeringObservations) {
		if (!isValidAttemptObservationSnapshot(snapshot) || seenSnapshotIds.has(snapshot.id)) {
			return false;
		}
		seenSnapshotIds.add(snapshot.id);
	}

	if (!isHintVisionMode(visionMode)) return false;
	if (
		!Array.isArray(inspectedAttachmentIds) ||
		inspectedAttachmentIds.length > MAX_HINT_INSPECTED_ATTACHMENTS
	) {
		return false;
	}
	const seenAttachmentIds = new Set<string>();
	for (const attachmentId of inspectedAttachmentIds) {
		if (!isValidNodeId(attachmentId) || seenAttachmentIds.has(attachmentId)) return false;
		seenAttachmentIds.add(attachmentId);
	}

	if (warnings !== undefined) {
		if (!Array.isArray(warnings) || warnings.length > MAX_HINT_WARNINGS) return false;
		for (const warning of warnings) {
			if (
				typeof warning !== "string" ||
				warning.trim().length === 0 ||
				warning.length > MAX_HINT_WARNING_LENGTH
			) {
				return false;
			}
		}
	}

	if (!isValidHintModelMeta(model)) return false;
	return true;
}

export function isValidAttemptHintList(value: unknown): value is AttemptHintRecord[] {
	if (!Array.isArray(value) || value.length > MAX_HINTS_PER_ATTEMPT) return false;
	const seenIds = new Set<string>();
	const seenRequestIds = new Set<string>();
	const seenTriggeringObservationIds = new Set<string>();
	for (let i = 0; i < value.length; i++) {
		const item = value[i];
		if (!isValidAttemptHintRecord(item)) return false;
		if (item.rung !== HINT_RUNGS[i]) return false;
		if (seenIds.has(item.id)) return false;
		seenIds.add(item.id);
		if (item.requestId !== undefined) {
			if (seenRequestIds.has(item.requestId)) return false;
			seenRequestIds.add(item.requestId);
		}
		for (const snapshot of item.triggeringObservations) {
			if (seenTriggeringObservationIds.has(snapshot.id)) return false;
			seenTriggeringObservationIds.add(snapshot.id);
		}
	}
	return true;
}

export function isValidStoredPresolveRecord(value: unknown): value is StoredPresolveRecord {
	if (!isPlainObject(value) || !hasExactKeys(value, PRESOLVE_RECORD_KEYS)) return false;
	const {
		id,
		taskId,
		contentHash,
		solutionMarkdown,
		confidence,
		caveats,
		model,
		createdAt,
		updatedAt,
	} = value;

	if (!isValidNodeId(id) || !isValidNodeId(taskId)) return false;
	if (typeof contentHash !== "string" || !SHA256_HEX_PATTERN.test(contentHash)) return false;
	if (
		typeof solutionMarkdown !== "string" ||
		solutionMarkdown.trim().length === 0 ||
		solutionMarkdown.length > MAX_PRESOLVE_SOLUTION_LENGTH
	) {
		return false;
	}
	if (!isPresolveConfidence(confidence)) return false;
	if (!Array.isArray(caveats) || caveats.length > MAX_PRESOLVE_CAVEATS) return false;
	for (const caveat of caveats) {
		if (
			typeof caveat !== "string" ||
			caveat.trim().length === 0 ||
			caveat.length > MAX_PRESOLVE_CAVEAT_LENGTH
		) {
			return false;
		}
	}
	if (!isValidHintModelMeta(model)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;
	return true;
}

export function isValidStoredPresolveList(value: unknown): value is StoredPresolveRecord[] {
	if (!Array.isArray(value)) return false;
	const seenIds = new Set<string>();
	const seenTaskIds = new Set<string>();
	for (const item of value) {
		if (
			!isValidStoredPresolveRecord(item) ||
			seenIds.has(item.id) ||
			seenTaskIds.has(item.taskId)
		) {
			return false;
		}
		seenIds.add(item.id);
		seenTaskIds.add(item.taskId);
	}
	return true;
}

export function nextHintRung(hints: readonly Pick<AttemptHintRecord, "rung">[]): HintRung | null {
	return HINT_RUNGS[hints.length] ?? null;
}

export function computeHintGateState(
	attempt: Pick<AttemptRecord, "status" | "stage" | "hints" | "observations">,
): HintGateState {
	const deliveredRungs: readonly HintRung[] = attempt.hints.map((hint) => hint.rung);
	if (attempt.status !== "in_progress" || attempt.stage === "postmortem") {
		return {
			status: "attempt_closed",
			attemptStatus: attempt.status === "in_progress" ? "postmortem" : attempt.status,
			deliveredRungs,
		};
	}

	const nextRung = nextHintRung(attempt.hints);
	if (nextRung === null) {
		return {
			status: "exhausted",
			deliveredRungs,
		};
	}

	// Track consumed observations by ID so frozen clocks work and pre-stuffing multiple observations before H1 cannot unlock H2+.
	const consumedIds = new Set<string>();
	for (const hint of attempt.hints) {
		for (const snapshot of hint.triggeringObservations) {
			consumedIds.add(snapshot.id);
		}
	}

	const nonBlankObservations = attempt.observations.filter((obs) => obs.text.trim().length > 0);
	const freshObservations: AttemptObservation[] = [];
	for (const obs of nonBlankObservations) {
		if (!consumedIds.has(obs.id)) {
			freshObservations.push({
				id: obs.id,
				kind: obs.kind,
				text: obs.text,
				...(obs.subpartId !== undefined ? { subpartId: obs.subpartId } : {}),
				createdAt: obs.createdAt,
				activeTimeMsAtLog: obs.activeTimeMsAtLog,
			});
		}
	}

	if (freshObservations.length === 0) {
		const previousRung = deliveredRungs[deliveredRungs.length - 1];
		const reason = previousRung
			? `Log at least one new observation, dead end, hypothesis, or sub-result after ${previousRung} before requesting ${nextRung}.`
			: `Log at least one observation, dead end, hypothesis, or sub-result in the Observations Log before requesting ${nextRung}.`;
		return {
			status: "locked_needs_observation",
			nextRung,
			deliveredRungs,
			totalObservations: nonBlankObservations.length,
			consumedObservationCount: consumedIds.size,
			reason,
		};
	}

	return {
		status: "ready",
		nextRung,
		deliveredRungs,
		triggeringObservations: freshObservations,
	};
}

export function computeTaskPresolveContentHash(
	task: Pick<StoredTaskRecord, "trackId" | "tier" | "title" | "statement" | "subparts" | "diagrams">,
): string {
	const subparts = task.subparts.map((part) => ({
		id: part.id,
		label: part.label,
		prompt: part.prompt,
		maxPoints: part.maxPoints ?? null,
	}));
	const diagramsDigest = task.diagrams.map((diagram) => ({
		id: diagram.id,
		mimeType: diagram.mimeType,
		caption: diagram.caption,
		srcSha256: sha256Hex(diagram.src),
	}));
	const canonical = JSON.stringify({
		trackId: task.trackId,
		tier: task.tier,
		title: task.title,
		statement: task.statement,
		subparts,
		diagramsDigest,
	});
	return sha256Hex(canonical);
}

export function cloneAttemptHintRecord(hint: AttemptHintRecord): AttemptHintRecord {
	return {
		id: hint.id,
		...(hint.requestId !== undefined ? { requestId: hint.requestId } : {}),
		rung: hint.rung,
		text: hint.text,
		groundingSource: hint.groundingSource,
		...(hint.presolveId !== undefined ? { presolveId: hint.presolveId } : {}),
		...(hint.subpartId !== undefined ? { subpartId: hint.subpartId } : {}),
		deliveredAt: hint.deliveredAt,
		activeTimeMsAtHint: hint.activeTimeMsAtHint,
		triggeringObservations: hint.triggeringObservations.map(cloneObservationSnapshot),
		visionMode: hint.visionMode,
		inspectedAttachmentIds: [...hint.inspectedAttachmentIds],
		...(hint.warnings !== undefined ? { warnings: [...hint.warnings] } : {}),
		model: cloneHintModelMeta(hint.model),
	};
}

export function cloneStoredPresolveRecord(record: StoredPresolveRecord): StoredPresolveRecord {
	return {
		id: record.id,
		taskId: record.taskId,
		contentHash: record.contentHash,
		solutionMarkdown: record.solutionMarkdown,
		confidence: record.confidence,
		caveats: [...record.caveats],
		model: cloneHintModelMeta(record.model),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	};
}

export function findValidPresolveForTask(
	list: readonly StoredPresolveRecord[],
	task: Pick<
		StoredTaskRecord,
		"id" | "trackId" | "tier" | "title" | "statement" | "subparts" | "diagrams"
	>,
): StoredPresolveRecord | undefined {
	const expectedHash = computeTaskPresolveContentHash(task);
	const match = list.find(
		(record) => record.taskId === task.id && record.contentHash === expectedHash,
	);
	return match ? cloneStoredPresolveRecord(match) : undefined;
}

export function upsertPresolveRecord(
	list: readonly StoredPresolveRecord[],
	record: StoredPresolveRecord,
): StoredPresolveRecord[] {
	if (!isValidStoredPresolveRecord(record)) {
		throw new Error("Invalid presolve record.");
	}
	const cloned = cloneStoredPresolveRecord(record);
	const next: StoredPresolveRecord[] = [];
	let replaced = false;
	for (const existing of list) {
		if (existing.taskId === cloned.taskId) {
			if (!replaced) {
				next.push(cloned);
				replaced = true;
			}
			continue;
		}
		if (existing.id === cloned.id) {
			throw new Error(`Duplicate presolve ID "${cloned.id}" belongs to another task.`);
		}
		next.push(cloneStoredPresolveRecord(existing));
	}
	if (!replaced) {
		next.push(cloned);
	}
	return next;
}

export function removePresolveForTask(
	list: readonly StoredPresolveRecord[],
	taskId: string,
): StoredPresolveRecord[] {
	const next: StoredPresolveRecord[] = [];
	for (const record of list) {
		if (record.taskId !== taskId) {
			next.push(cloneStoredPresolveRecord(record));
		}
	}
	return next;
}
