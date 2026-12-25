import { contestAllocationMs, isValidContestEntry, isValidContestLedger, type ContestEntry } from "./contest.ts";
import { isIaioWorkspace, isIaioRunList, type IaioWorkspace, type IaioRun } from "./iaio.ts";
import { isIoiDraft, isIoiRunList, updateIoiDraft, type IoiDraft, type IoiRun } from "./ioi.ts";
import {
	cloneAttemptCritiqueRecord,
	isCritiqueTrackId,
	isValidAttemptCritiqueRecord,
	type AttemptCritiqueRecord,
} from "./critique.ts";
import {
	TIER_DEFINITIONS,
	formatNodeSoloMinutesError,
	isPlainObject,
	isTrackId,
	isValidNodeId,
	isValidNodeSoloMinutes,
	type TrackId,
} from "./domain.ts";
import {
	HINT_GROUNDING_SOURCES,
	HINT_RUNGS,
	HINT_VISION_MODES,
	MAX_HINTS_PER_ATTEMPT,
	MAX_HINT_INSPECTED_ATTACHMENTS,
	MAX_HINT_TEXT_LENGTH,
	MAX_HINT_WARNINGS,
	MAX_HINT_WARNING_LENGTH,
	cloneAttemptHintRecord,
	computeHintGateState,
	isHintGroundingSource,
	isHintRung,
	isHintVisionMode,
	isValidAttemptHintList,
	isValidHintModelMeta,
	isValidHintRequestId,
	type AttemptHintModelMeta,
	type AttemptHintRecord,
	type AttemptObservationSnapshot,
	type HintGroundingSource,
	type HintRung,
	type HintVisionMode,
} from "./hints.ts";
import {
	ALLOWED_DIAGRAM_MIME_TYPES,
	MAX_DIAGRAM_CAPTION_LENGTH,
	estimateDataUriBytes,
	hasExactKeys,
	isDiagramMimeType,
	isValidCspImageSrc,
	isValidIsoTimestamp,
	type DiagramMimeType,
} from "./media.ts";
import {
	MAX_POSTMORTEM_GAP_SUMMARY_LENGTH,
	MAX_POSTMORTEM_REFLECTION_LENGTH,
	cloneAttemptPostmortemRecord,
	isValidAttemptPostmortemRecord,
	isValidCalendarDate,
	normalizeErrorTaxonomyTags,
	type AttemptPostmortemRecord,
	type ErrorTaxonomyTag,
} from "./postmortem.ts";
import type { StoredTaskRecord } from "./tasks.ts";
import {
	appendVerificationObservation,
	cloneVerificationObservation,
	isValidVerificationObservationList,
	type VerificationObservation,
} from "./verification-records.ts";

export const ATTEMPT_PROVENANCES = ["blind_solo", "re_attempt_after_solution"] as const;
export type AttemptProvenance = (typeof ATTEMPT_PROVENANCES)[number];

export const ATTEMPT_STATUSES = ["in_progress", "completed", "abandoned"] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const ATTEMPT_OUTCOMES = ["in_progress", "solved", "partial", "abandoned"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

export const ATTEMPT_SOLVING_STAGES = ["solo", "hinting", "critique"] as const;
export type AttemptSolvingStage = (typeof ATTEMPT_SOLVING_STAGES)[number];

export const ATTEMPT_ACTIVE_STAGES = ["solo", "hinting", "critique", "postmortem"] as const;
export type AttemptActiveStage = (typeof ATTEMPT_ACTIVE_STAGES)[number];

export const ATTEMPT_STAGES = [...ATTEMPT_ACTIVE_STAGES, "completed", "abandoned"] as const;
export type AttemptStage = (typeof ATTEMPT_STAGES)[number];

export const OBSERVATION_KINDS = ["observation", "dead_end", "hypothesis", "sub_result"] as const;
export type ObservationKind = (typeof OBSERVATION_KINDS)[number];

export const OBSERVATION_KIND_LABELS: Readonly<Record<ObservationKind, string>> = Object.freeze({
	observation: "Observation",
	dead_end: "Dead end",
	hypothesis: "Hypothesis",
	sub_result: "Sub-result",
});

export const ATTEMPT_ATTACHMENT_KINDS = ["photo", "sketch"] as const;
export type AttemptAttachmentKind = (typeof ATTEMPT_ATTACHMENT_KINDS)[number];

export const MAX_ATTEMPT_SCRATCHPAD_LENGTH = 60_000;
export const MAX_ATTEMPT_NOTES_LENGTH = 20_000;
export const MAX_ATTEMPT_HINTS = 1000;
export const MAX_ATTEMPT_OBSERVATIONS = 100;
export const MAX_OBSERVATION_TEXT_LENGTH = 4_000;
export const MAX_ATTEMPT_ATTACHMENTS = 12;
export const MAX_ATTEMPT_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024;
export const MAX_SUBPART_DERIVATION_LENGTH = 30_000;
export const MAX_SUBPART_FINAL_ANSWER_LENGTH = 1_000;
export const MAX_SUBPART_UNITS_LENGTH = 80;
export const COACH_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const MAX_ATTEMPT_SUBPART_ANSWERS = 32;
const FALLBACK_LEGACY_BUDGET_MINUTES = TIER_DEFINITIONS.T3.defaultSoloMinutes;

export interface FlexibleRunningTimer {
	strictTimed: false;
	state: "running";
	budgetMinutes: number;
	wallStartAt: string;
	activeTimeMs: number;
	wallTimeMs: number;
	lastResumedAt: string;
	pausedAt: null;
	wallEndAt: null;
}

export interface FlexiblePausedTimer {
	strictTimed: false;
	state: "paused";
	budgetMinutes: number;
	wallStartAt: string;
	activeTimeMs: number;
	wallTimeMs: number;
	lastResumedAt: null;
	pausedAt: string;
	wallEndAt: null;
}

export interface StrictRunningTimer {
	strictTimed: true;
	state: "running";
	budgetMinutes: number;
	wallStartAt: string;
	activeTimeMs: 0;
	wallTimeMs: number;
	lastResumedAt: string;
	pausedAt: null;
	wallEndAt: null;
}

export interface StoppedAttemptTimer {
	strictTimed: boolean;
	state: "stopped";
	budgetMinutes: number;
	wallStartAt: string;
	activeTimeMs: number;
	wallTimeMs: number;
	lastResumedAt: null;
	pausedAt: null;
	wallEndAt: string;
}

export type ActiveAttemptTimer = FlexibleRunningTimer | FlexiblePausedTimer | StrictRunningTimer;
export type AttemptTimer = ActiveAttemptTimer | StoppedAttemptTimer;

export interface AttemptTimerSnapshot {
	readonly state: AttemptTimer["state"];
	readonly strictTimed: boolean;
	readonly paused: boolean;
	readonly canPause: boolean;
	readonly canResume: boolean;
	readonly budgetMs: number;
	readonly activeTimeMs: number;
	readonly wallTimeMs: number;
	readonly remainingMs: number;
	readonly overtimeMs: number;
	readonly budgetElapsed: boolean;
}

export interface AttemptObservation {
	id: string;
	kind: ObservationKind;
	text: string;
	subpartId?: string;
	createdAt: string;
	activeTimeMsAtLog: number;
}

export interface AttemptAttachment {
	id: string;
	kind: AttemptAttachmentKind;
	src: string;
	mimeType: DiagramMimeType;
	caption: string;
	subpartId?: string;
	createdAt: string;
}

export interface SubpartAnswerEntry {
	subpartId: string;
	derivation: string;
	finalAnswer: string;
	units: string;
	updatedAt: string;
}

export interface SubpartAnswerPatch {
	subpartId: string;
	derivation?: string;
	finalAnswer?: string;
	units?: string;
}

export interface AttemptRecordBase {
	id: string;
	taskId: string;
	trackId: TrackId;
	contest?: ContestEntry;
	provenance: AttemptProvenance;
	hintsUsed: number;
	hints: AttemptHintRecord[];
	coachSessionId?: string;
	critique?: AttemptCritiqueRecord;
	postmortem?: AttemptPostmortemRecord;
	ioiDraft?: IoiDraft;
	ioiRuns?: IoiRun[];
	iaioWorkspace?: IaioWorkspace;
	iaioRuns?: IaioRun[];
	scratchpad: string;
	notes: string;
	observations: AttemptObservation[];
	verificationObservations: VerificationObservation[];
	attachments: AttemptAttachment[];
	subpartAnswers: SubpartAnswerEntry[];
	createdAt: string;
	updatedAt: string;
}

export interface ActiveSolvingAttemptRecord extends AttemptRecordBase {
	stage: AttemptSolvingStage;
	status: "in_progress";
	outcome: "in_progress";
	timer: ActiveAttemptTimer;
	completedAt: null;
}

export interface ActivePostmortemAttemptRecord extends AttemptRecordBase {
	stage: "postmortem";
	status: "in_progress";
	outcome: "in_progress";
	timer: StoppedAttemptTimer;
	critique: AttemptCritiqueRecord;
	completedAt: null;
}

interface PendingContestAttemptRecord extends AttemptRecordBase {
	contest: ContestEntry & { status: "submitted" | "expired" };
	stage: "critique";
	status: "in_progress";
	outcome: "in_progress";
	timer: StoppedAttemptTimer;
	completedAt: null;
}

export type ActiveAttemptRecord = ActiveSolvingAttemptRecord | ActivePostmortemAttemptRecord | PendingContestAttemptRecord;

export interface CompletedAttemptRecord extends AttemptRecordBase {
	stage: "completed";
	status: "completed";
	outcome: "solved" | "partial";
	timer: StoppedAttemptTimer;
	completedAt: string;
}

export interface AbandonedAttemptRecord extends AttemptRecordBase {
	stage: "abandoned";
	status: "abandoned";
	outcome: "abandoned";
	timer: StoppedAttemptTimer;
	completedAt: string;
}

export type AttemptRecord = ActiveAttemptRecord | CompletedAttemptRecord | AbandonedAttemptRecord;

export interface LegacyAttemptRecordBaseV56 {
	id: string;
	taskId: string;
	trackId: TrackId;
	provenance: AttemptProvenance;
	hintsUsed: number;
	scratchpad: string;
	notes: string;
	observations: AttemptObservation[];
	attachments: AttemptAttachment[];
	subpartAnswers: SubpartAnswerEntry[];
	createdAt: string;
	updatedAt: string;
}

export type LegacyAttemptRecordV56 =
	| (LegacyAttemptRecordBaseV56 & {
			stage: AttemptSolvingStage;
			status: "in_progress";
			outcome: "in_progress";
			timer: ActiveAttemptTimer;
			completedAt: null;
	  })
	| (LegacyAttemptRecordBaseV56 & {
			stage: "completed";
			status: "completed";
			outcome: "solved" | "partial";
			timer: StoppedAttemptTimer;
			completedAt: string;
	  })
	| (LegacyAttemptRecordBaseV56 & {
			stage: "abandoned";
			status: "abandoned";
			outcome: "abandoned";
			timer: StoppedAttemptTimer;
			completedAt: string;
	  });

export interface LegacyAttemptRecordV55 {
	id: string;
	taskId: string;
	trackId: TrackId;
	provenance: AttemptProvenance;
	status: AttemptStatus;
	outcome: AttemptOutcome;
	hintsUsed: number;
	notes: string;
	createdAt: string;
	updatedAt: string;
	completedAt: string | null;
}

export type StoredAttemptRecord = AttemptRecord | LegacyAttemptRecordV56 | LegacyAttemptRecordV55;

export interface CreateAttemptRecordInput {
	id: string;
	notes?: string;
	strictTimed?: boolean;
	budgetMinutes?: number;
	createdAt: string;
}

export interface SaveAttemptDraftInput {
	ioiDraft?: IoiDraft;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: readonly SubpartAnswerPatch[];
	updatedAt: string;
}

export interface AddAttemptObservationInput {
	id: string;
	kind: ObservationKind;
	text: string;
	subpartId?: string;
	createdAt: string;
}

export interface AddAttemptAttachmentInput {
	id: string;
	kind: AttemptAttachmentKind;
	src: string;
	mimeType: DiagramMimeType;
	caption?: string;
	subpartId?: string;
	createdAt: string;
}

export interface RecordAttemptHintInput {
	id: string;
	requestId?: string;
	rung: HintRung;
	text: string;
	groundingSource: HintGroundingSource;
	presolveId?: string;
	subpartId?: string;
	deliveredAt: string;
	triggeringObservations?: readonly AttemptObservationSnapshot[];
	visionMode: HintVisionMode;
	inspectedAttachmentIds?: readonly string[];
	warnings?: readonly string[];
	model: AttemptHintModelMeta;
	coachSessionId?: string;
}

export interface RecordAttemptCritiqueInput {
	critique: AttemptCritiqueRecord;
	submittedAt?: string;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: readonly SubpartAnswerPatch[];
	coachSessionId?: string;
}

export interface RecordAttemptPostmortemInput {
	errorTags: readonly ErrorTaxonomyTag[];
	reflection?: string;
	keyGapSummary?: string | null;
	scheduledReattemptDueDate?: string | null;
	finalize?: boolean;
	outcome?: "solved" | "partial";
	updatedAt: string;
}

export interface CompleteAttemptRecordInput {
	outcome: "solved" | "partial" | "abandoned";
	hintsUsed?: number;
	ioiDraft?: IoiDraft;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: readonly SubpartAnswerPatch[];
	completedAt: string;
}

const ATTEMPT_PROVENANCE_SET: ReadonlySet<string> = new Set(ATTEMPT_PROVENANCES);
const ATTEMPT_STATUS_SET: ReadonlySet<string> = new Set(ATTEMPT_STATUSES);
const ATTEMPT_OUTCOME_SET: ReadonlySet<string> = new Set(ATTEMPT_OUTCOMES);
const ATTEMPT_SOLVING_STAGE_SET: ReadonlySet<string> = new Set(ATTEMPT_SOLVING_STAGES);
const ATTEMPT_ACTIVE_STAGE_SET: ReadonlySet<string> = new Set(ATTEMPT_ACTIVE_STAGES);
const ATTEMPT_STAGE_SET: ReadonlySet<string> = new Set(ATTEMPT_STAGES);
const OBSERVATION_KIND_SET: ReadonlySet<string> = new Set(OBSERVATION_KINDS);
const ATTEMPT_ATTACHMENT_KIND_SET: ReadonlySet<string> = new Set(ATTEMPT_ATTACHMENT_KINDS);

const ATTEMPT_TIMER_KEYS = [
	"strictTimed",
	"state",
	"budgetMinutes",
	"wallStartAt",
	"activeTimeMs",
	"wallTimeMs",
	"lastResumedAt",
	"pausedAt",
	"wallEndAt",
] as const;

const OBSERVATION_REQUIRED_KEYS = ["id", "kind", "text", "createdAt", "activeTimeMsAtLog"] as const;
const OBSERVATION_ALLOWED_KEYS: ReadonlySet<string> = new Set([...OBSERVATION_REQUIRED_KEYS, "subpartId"]);

const ATTACHMENT_REQUIRED_KEYS = ["id", "kind", "src", "mimeType", "caption", "createdAt"] as const;
const ATTACHMENT_ALLOWED_KEYS: ReadonlySet<string> = new Set([...ATTACHMENT_REQUIRED_KEYS, "subpartId"]);

const SUBPART_ANSWER_KEYS = ["subpartId", "derivation", "finalAnswer", "units", "updatedAt"] as const;
const SUBPART_PATCH_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	"subpartId",
	"derivation",
	"finalAnswer",
	"units",
]);

const ATTEMPT_V56_KEYS = [
	"id",
	"taskId",
	"trackId",
	"provenance",
	"stage",
	"status",
	"outcome",
	"hintsUsed",
	"scratchpad",
	"notes",
	"observations",
	"attachments",
	"subpartAnswers",
	"timer",
	"createdAt",
	"updatedAt",
	"completedAt",
] as const;

const ATTEMPT_CURRENT_REQUIRED_KEYS = [...ATTEMPT_V56_KEYS, "hints"] as const;
const ATTEMPT_CURRENT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...ATTEMPT_CURRENT_REQUIRED_KEYS,
	"contest",
	"coachSessionId",
	"critique",
	"postmortem",
	"ioiDraft",
	"ioiRuns",
	"iaioWorkspace",
	"iaioRuns",
	"verificationObservations",
]);

const LEGACY_ATTEMPT_V55_KEYS = [
	"id",
	"taskId",
	"trackId",
	"provenance",
	"status",
	"outcome",
	"hintsUsed",
	"notes",
	"createdAt",
	"updatedAt",
	"completedAt",
] as const;

export function isAttemptProvenance(value: unknown): value is AttemptProvenance {
	return typeof value === "string" && ATTEMPT_PROVENANCE_SET.has(value);
}

export function isAttemptStatus(value: unknown): value is AttemptStatus {
	return typeof value === "string" && ATTEMPT_STATUS_SET.has(value);
}

export function isAttemptOutcome(value: unknown): value is AttemptOutcome {
	return typeof value === "string" && ATTEMPT_OUTCOME_SET.has(value);
}

export function isAttemptSolvingStage(value: unknown): value is AttemptSolvingStage {
	return typeof value === "string" && ATTEMPT_SOLVING_STAGE_SET.has(value);
}

export function isAttemptActiveStage(value: unknown): value is AttemptActiveStage {
	return typeof value === "string" && ATTEMPT_ACTIVE_STAGE_SET.has(value);
}

export function isAttemptStage(value: unknown): value is AttemptStage {
	return typeof value === "string" && ATTEMPT_STAGE_SET.has(value);
}

export function isObservationKind(value: unknown): value is ObservationKind {
	return typeof value === "string" && OBSERVATION_KIND_SET.has(value);
}

export function isAttemptAttachmentKind(value: unknown): value is AttemptAttachmentKind {
	return typeof value === "string" && ATTEMPT_ATTACHMENT_KIND_SET.has(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function cloneObservation(observation: AttemptObservation): AttemptObservation {
	return {
		id: observation.id,
		kind: observation.kind,
		text: observation.text,
		...(observation.subpartId !== undefined ? { subpartId: observation.subpartId } : {}),
		createdAt: observation.createdAt,
		activeTimeMsAtLog: observation.activeTimeMsAtLog,
	};
}

function cloneAttachment(attachment: AttemptAttachment): AttemptAttachment {
	return {
		id: attachment.id,
		kind: attachment.kind,
		src: attachment.src,
		mimeType: attachment.mimeType,
		caption: attachment.caption,
		...(attachment.subpartId !== undefined ? { subpartId: attachment.subpartId } : {}),
		createdAt: attachment.createdAt,
	};
}

function cloneSubpartAnswer(entry: SubpartAnswerEntry): SubpartAnswerEntry {
	return {
		subpartId: entry.subpartId,
		derivation: entry.derivation,
		finalAnswer: entry.finalAnswer,
		units: entry.units,
		updatedAt: entry.updatedAt,
	};
}

function cloneActiveTimer(timer: ActiveAttemptTimer): ActiveAttemptTimer {
	if (timer.strictTimed) {
		return {
			strictTimed: true,
			state: "running",
			budgetMinutes: timer.budgetMinutes,
			wallStartAt: timer.wallStartAt,
			activeTimeMs: 0,
			wallTimeMs: timer.wallTimeMs,
			lastResumedAt: timer.lastResumedAt,
			pausedAt: null,
			wallEndAt: null,
		};
	}
	if (timer.state === "running") {
		return {
			strictTimed: false,
			state: "running",
			budgetMinutes: timer.budgetMinutes,
			wallStartAt: timer.wallStartAt,
			activeTimeMs: timer.activeTimeMs,
			wallTimeMs: timer.wallTimeMs,
			lastResumedAt: timer.lastResumedAt,
			pausedAt: null,
			wallEndAt: null,
		};
	}
	return {
		strictTimed: false,
		state: "paused",
		budgetMinutes: timer.budgetMinutes,
		wallStartAt: timer.wallStartAt,
		activeTimeMs: timer.activeTimeMs,
		wallTimeMs: timer.wallTimeMs,
		lastResumedAt: null,
		pausedAt: timer.pausedAt,
		wallEndAt: null,
	};
}

function cloneStoppedTimer(timer: StoppedAttemptTimer): StoppedAttemptTimer {
	return {
		strictTimed: timer.strictTimed,
		state: "stopped",
		budgetMinutes: timer.budgetMinutes,
		wallStartAt: timer.wallStartAt,
		activeTimeMs: timer.activeTimeMs,
		wallTimeMs: timer.wallTimeMs,
		lastResumedAt: null,
		pausedAt: null,
		wallEndAt: timer.wallEndAt,
	};
}

function cloneAttemptBase(attempt: AttemptRecord): AttemptRecordBase {
	return {
		id: attempt.id,
		taskId: attempt.taskId,
		trackId: attempt.trackId,
		...(attempt.contest && { contest: { ...attempt.contest } }),
		provenance: attempt.provenance,
		hintsUsed: attempt.hintsUsed,
		hints: attempt.hints.map(cloneAttemptHintRecord),
		...(attempt.coachSessionId !== undefined ? { coachSessionId: attempt.coachSessionId } : {}),
		...(attempt.critique !== undefined
			? { critique: cloneAttemptCritiqueRecord(attempt.critique) }
			: {}),
		...(attempt.postmortem !== undefined
			? { postmortem: cloneAttemptPostmortemRecord(attempt.postmortem) }
			: {}),
		...(attempt.ioiDraft && { ioiDraft: structuredClone(attempt.ioiDraft) }),
		...(attempt.ioiRuns && { ioiRuns: structuredClone(attempt.ioiRuns) }),
		...(attempt.iaioWorkspace && { iaioWorkspace: structuredClone(attempt.iaioWorkspace) }),
		...(attempt.iaioRuns && { iaioRuns: structuredClone(attempt.iaioRuns) }),
		scratchpad: attempt.scratchpad,
		notes: attempt.notes,
		observations: attempt.observations.map(cloneObservation),
		verificationObservations: (attempt.verificationObservations ?? []).map(cloneVerificationObservation),
		attachments: attempt.attachments.map(cloneAttachment),
		subpartAnswers: attempt.subpartAnswers.map(cloneSubpartAnswer),
		createdAt: attempt.createdAt,
		updatedAt: attempt.updatedAt,
	};
}

function isPendingContestCritique(attempt: AttemptRecord): attempt is PendingContestAttemptRecord {
	return attempt.stage === "critique" && attempt.timer.state === "stopped";
}

function cloneAttemptRecord(attempt: AttemptRecord): AttemptRecord {
	if (isPendingContestCritique(attempt)) return structuredClone(attempt);
	const base = cloneAttemptBase(attempt);
	if (attempt.status === "in_progress") {
		if (attempt.stage === "postmortem") {
			return {
				...base,
				stage: "postmortem",
				status: "in_progress",
				outcome: "in_progress",
				timer: cloneStoppedTimer(attempt.timer),
				critique: cloneAttemptCritiqueRecord(attempt.critique),
				completedAt: null,
			};
		}
		return {
			...base,
			stage: attempt.stage,
			status: "in_progress",
			outcome: "in_progress",
			timer: cloneActiveTimer(attempt.timer),
			completedAt: null,
		};
	}
	if (attempt.status === "completed") {
		return {
			...base,
			stage: "completed",
			status: "completed",
			outcome: attempt.outcome,
			timer: cloneStoppedTimer(attempt.timer),
			completedAt: attempt.completedAt,
		};
	}
	return {
		...base,
		stage: "abandoned",
		status: "abandoned",
		outcome: "abandoned",
		timer: cloneStoppedTimer(attempt.timer),
		completedAt: attempt.completedAt,
	};
}

function touchActiveTimerWallTime(timer: ActiveAttemptTimer, updatedAt: string): ActiveAttemptTimer {
	const elapsedWall = Math.max(0, Date.parse(updatedAt) - Date.parse(timer.wallStartAt));
	const nextWallTimeMs = Math.max(timer.wallTimeMs, elapsedWall, timer.activeTimeMs);
	const cloned = cloneActiveTimer(timer);
	cloned.wallTimeMs = nextWallTimeMs;
	return cloned;
}

function sumAttachmentDataUriBytes(attachments: readonly Pick<AttemptAttachment, "src">[]): number {
	let total = 0;
	for (const attachment of attachments) {
		const decoded = estimateDataUriBytes(attachment.src);
		if (decoded !== null) {
			total += decoded;
		}
	}
	return total;
}

function assertSubpartBelongsToTask(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	subpartId: unknown,
): string {
	if (!isValidNodeId(subpartId)) {
		throw new Error(`Invalid subpartId "${String(subpartId)}".`);
	}
	if (!task.subparts.some((part) => part.id === subpartId)) {
		throw new Error(`Subpart "${subpartId}" does not exist on task "${task.id}".`);
	}
	return subpartId;
}

function applySubpartAnswerPatches(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	existingEntries: readonly SubpartAnswerEntry[],
	patches: readonly SubpartAnswerPatch[],
	updatedAt: string,
): SubpartAnswerEntry[] {
	if (!Array.isArray(patches)) {
		throw new Error("subpartAnswers must be an array.");
	}
	const validSubpartIds = new Set(task.subparts.map((part) => part.id));
	const seenPatchIds = new Set<string>();
	const nextEntries = existingEntries.map(cloneSubpartAnswer);
	const indexBySubpartId = new Map<string, number>();
	for (let i = 0; i < nextEntries.length; i++) {
		const entry = nextEntries[i];
		if (entry) indexBySubpartId.set(entry.subpartId, i);
	}

	for (const raw of patches) {
		if (!isPlainObject(raw)) {
			throw new Error("Each subpart answer patch must be an object.");
		}
		for (const key of Object.keys(raw)) {
			if (!SUBPART_PATCH_ALLOWED_KEYS.has(key)) {
				throw new Error(`Unexpected field "${key}" in subpart answer patch.`);
			}
		}
		if (!isValidNodeId(raw.subpartId) || !validSubpartIds.has(raw.subpartId)) {
			throw new Error(`Unknown subpartId "${String(raw.subpartId)}" for task "${task.id}".`);
		}
		if (seenPatchIds.has(raw.subpartId)) {
			throw new Error(`Duplicate subpartId "${raw.subpartId}" in subpartAnswers patch.`);
		}
		seenPatchIds.add(raw.subpartId);

		if (raw.derivation !== undefined) {
			if (typeof raw.derivation !== "string" || raw.derivation.length > MAX_SUBPART_DERIVATION_LENGTH) {
				throw new Error(
					`Subpart "${raw.subpartId}" derivation must be a string of at most ${MAX_SUBPART_DERIVATION_LENGTH} characters.`,
				);
			}
		}
		if (raw.finalAnswer !== undefined) {
			if (
				typeof raw.finalAnswer !== "string" ||
				raw.finalAnswer.length > MAX_SUBPART_FINAL_ANSWER_LENGTH
			) {
				throw new Error(
					`Subpart "${raw.subpartId}" finalAnswer must be a string of at most ${MAX_SUBPART_FINAL_ANSWER_LENGTH} characters.`,
				);
			}
		}
		if (raw.units !== undefined) {
			if (typeof raw.units !== "string" || raw.units.length > MAX_SUBPART_UNITS_LENGTH) {
				throw new Error(
					`Subpart "${raw.subpartId}" units must be a string of at most ${MAX_SUBPART_UNITS_LENGTH} characters.`,
				);
			}
		}

		const existingIndex = indexBySubpartId.get(raw.subpartId);
		const prev = existingIndex !== undefined ? nextEntries[existingIndex] : undefined;
		const merged: SubpartAnswerEntry = {
			subpartId: raw.subpartId,
			derivation: raw.derivation !== undefined ? raw.derivation : (prev?.derivation ?? ""),
			finalAnswer: raw.finalAnswer !== undefined ? raw.finalAnswer : (prev?.finalAnswer ?? ""),
			units: raw.units !== undefined ? raw.units : (prev?.units ?? ""),
			updatedAt,
		};
		if (existingIndex !== undefined) {
			nextEntries[existingIndex] = merged;
		} else {
			indexBySubpartId.set(raw.subpartId, nextEntries.length);
			nextEntries.push(merged);
		}
	}

	if (nextEntries.length > MAX_ATTEMPT_SUBPART_ANSWERS) {
		throw new Error(`An attempt may record at most ${MAX_ATTEMPT_SUBPART_ANSWERS} subpart answers.`);
	}
	return nextEntries;
}

export function computeTimerSnapshot(timer: AttemptTimer, nowMs: number): AttemptTimerSnapshot {
	if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
		throw new Error("nowMs must be a finite epoch millisecond timestamp.");
	}
	const effectiveNowMs = Math.trunc(nowMs);
	const budgetMs = timer.budgetMinutes * 60_000;
	const wallStartMs = Date.parse(timer.wallStartAt);

	let activeTimeMs: number;
	let wallTimeMs: number;

	if (timer.state === "running") {
		const resumedMs = Date.parse(timer.lastResumedAt);
		activeTimeMs = timer.activeTimeMs + Math.max(0, effectiveNowMs - resumedMs);
		const elapsedWall = Math.max(0, effectiveNowMs - wallStartMs);
		wallTimeMs = Math.max(timer.wallTimeMs, elapsedWall, activeTimeMs);
	} else if (timer.state === "paused") {
		activeTimeMs = timer.activeTimeMs;
		const elapsedWall = Math.max(0, effectiveNowMs - wallStartMs);
		wallTimeMs = Math.max(timer.wallTimeMs, elapsedWall, activeTimeMs);
	} else {
		activeTimeMs = timer.activeTimeMs;
		wallTimeMs = Math.max(timer.wallTimeMs, activeTimeMs);
	}

	const remainingMs = Math.max(0, budgetMs - activeTimeMs);
	const overtimeMs = Math.max(0, activeTimeMs - budgetMs);
	const budgetElapsed = activeTimeMs >= budgetMs;

	return {
		state: timer.state,
		strictTimed: timer.strictTimed,
		paused: timer.state === "paused",
		canPause: !timer.strictTimed && timer.state === "running",
		canResume: !timer.strictTimed && timer.state === "paused",
		budgetMs,
		activeTimeMs,
		wallTimeMs,
		remainingMs,
		overtimeMs,
		budgetElapsed,
	};
}

export function computeAttemptTimerSnapshot(attempt: AttemptRecord, nowMs: number): AttemptTimerSnapshot {
	const snapshot = computeTimerSnapshot(attempt.timer, nowMs);
	if (!attempt.contest) return snapshot;
	const { budgetMs, wallTimeMs } = snapshot;
	return {
		...snapshot,
		activeTimeMs: contestAllocationMs(attempt, nowMs),
		remainingMs: Math.max(0, budgetMs - wallTimeMs),
		budgetElapsed: wallTimeMs >= budgetMs,
	};
}

export function createAttemptRecord(
	task: Pick<StoredTaskRecord, "id" | "trackId" | "soloMinutes" | "solutionViewedAt">,
	input: CreateAttemptRecordInput,
): ActiveSolvingAttemptRecord {
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid attempt ID.");
	}
	if (!isValidIsoTimestamp(input.createdAt)) {
		throw new Error("Attempt createdAt must be a valid ISO-8601 timestamp.");
	}
	const notes = input.notes ?? "";
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) {
		throw new Error(`Attempt notes must be a string of at most ${MAX_ATTEMPT_NOTES_LENGTH} characters.`);
	}
	const strictTimed = input.strictTimed ?? false;
	if (typeof strictTimed !== "boolean") {
		throw new Error("Attempt strictTimed must be a boolean.");
	}
	const budgetMinutes = input.budgetMinutes ?? task.soloMinutes;
	if (!isValidNodeSoloMinutes(budgetMinutes)) {
		throw new Error(formatNodeSoloMinutesError());
	}

	const timer: ActiveAttemptTimer = strictTimed
		? {
				strictTimed: true,
				state: "running",
				budgetMinutes,
				wallStartAt: input.createdAt,
				activeTimeMs: 0,
				wallTimeMs: 0,
				lastResumedAt: input.createdAt,
				pausedAt: null,
				wallEndAt: null,
		  }
		: {
				strictTimed: false,
				state: "running",
				budgetMinutes,
				wallStartAt: input.createdAt,
				activeTimeMs: 0,
				wallTimeMs: 0,
				lastResumedAt: input.createdAt,
				pausedAt: null,
				wallEndAt: null,
		  };

	return {
		id: input.id,
		taskId: task.id,
		trackId: task.trackId,
		provenance: task.solutionViewedAt !== null ? "re_attempt_after_solution" : "blind_solo",
		stage: "solo",
		status: "in_progress",
		outcome: "in_progress",
		hintsUsed: 0,
		hints: [],
		scratchpad: "",
		notes,
		observations: [],
		verificationObservations: [],
		attachments: [],
		subpartAnswers: [],
		timer,
		createdAt: input.createdAt,
		updatedAt: input.createdAt,
		completedAt: null,
	};
}

function assertStillSolving(attempt: ActiveAttemptRecord): asserts attempt is ActiveSolvingAttemptRecord {
	if (attempt.stage === "postmortem") {
		throw new Error(`Attempt "${attempt.id}" has already been submitted for critique and is in postmortem.`);
	}
	if (attempt.timer.state === "stopped") throw new Error("The contest has ended. Work is frozen.");
}

export function pauseAttemptRecord(
	attempt: AttemptRecord,
	pausedAt: string,
): ActiveSolvingAttemptRecord {
	if (!isValidIsoTimestamp(pausedAt)) {
		throw new Error("Attempt pausedAt must be a valid ISO-8601 timestamp.");
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" cannot be paused because it is already ${attempt.status}.`);
	}
	assertStillSolving(attempt);
	if (attempt.timer.strictTimed) {
		throw new Error(
			`Attempt "${attempt.id}" is running in Strict Timed mode and cannot be paused.`,
		);
	}
	if (attempt.timer.state !== "running") {
		throw new Error(`Attempt "${attempt.id}" is already paused.`);
	}

	const pausedMs = Date.parse(pausedAt);
	const deltaActive = Math.max(0, pausedMs - Date.parse(attempt.timer.lastResumedAt));
	const nextActiveTimeMs = attempt.timer.activeTimeMs + deltaActive;
	const elapsedWall = Math.max(0, pausedMs - Date.parse(attempt.timer.wallStartAt));
	const nextWallTimeMs = Math.max(attempt.timer.wallTimeMs, elapsedWall, nextActiveTimeMs);

	const nextTimer: FlexiblePausedTimer = {
		strictTimed: false,
		state: "paused",
		budgetMinutes: attempt.timer.budgetMinutes,
		wallStartAt: attempt.timer.wallStartAt,
		activeTimeMs: nextActiveTimeMs,
		wallTimeMs: nextWallTimeMs,
		lastResumedAt: null,
		pausedAt,
		wallEndAt: null,
	};

	return {
		...cloneAttemptBase(attempt),
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: nextTimer,
		updatedAt: pausedAt,
		completedAt: null,
	};
}

export function resumeAttemptRecord(
	attempt: AttemptRecord,
	resumedAt: string,
): ActiveSolvingAttemptRecord {
	if (!isValidIsoTimestamp(resumedAt)) {
		throw new Error("Attempt resumedAt must be a valid ISO-8601 timestamp.");
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" cannot be resumed because it is already ${attempt.status}.`);
	}
	assertStillSolving(attempt);
	if (attempt.timer.strictTimed) {
		throw new Error(
			`Attempt "${attempt.id}" is running in Strict Timed mode and cannot be resumed.`,
		);
	}
	if (attempt.timer.state !== "paused") {
		throw new Error(`Attempt "${attempt.id}" is not paused.`);
	}

	const resumedMs = Date.parse(resumedAt);
	const elapsedWall = Math.max(0, resumedMs - Date.parse(attempt.timer.wallStartAt));
	const nextWallTimeMs = Math.max(attempt.timer.wallTimeMs, elapsedWall, attempt.timer.activeTimeMs);

	const nextTimer: FlexibleRunningTimer = {
		strictTimed: false,
		state: "running",
		budgetMinutes: attempt.timer.budgetMinutes,
		wallStartAt: attempt.timer.wallStartAt,
		activeTimeMs: attempt.timer.activeTimeMs,
		wallTimeMs: nextWallTimeMs,
		lastResumedAt: resumedAt,
		pausedAt: null,
		wallEndAt: null,
	};

	return {
		...cloneAttemptBase(attempt),
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: nextTimer,
		updatedAt: resumedAt,
		completedAt: null,
	};
}

export function saveAttemptDraft(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	attempt: AttemptRecord,
	input: SaveAttemptDraftInput,
): ActiveSolvingAttemptRecord {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot be edited.`);
	}
	assertStillSolving(attempt);
	if (!isValidIsoTimestamp(input.updatedAt)) {
		throw new Error("Attempt updatedAt must be a valid ISO-8601 timestamp.");
	}
	if (
		input.ioiDraft === undefined &&
		input.scratchpad === undefined &&
		input.notes === undefined &&
		input.subpartAnswers === undefined
	) {
		throw new Error("Provide at least one of scratchpad, notes, subpartAnswers, or ioiDraft.");
	}

	let scratchpad = attempt.scratchpad;
	if (input.scratchpad !== undefined) {
		if (typeof input.scratchpad !== "string" || input.scratchpad.length > MAX_ATTEMPT_SCRATCHPAD_LENGTH) {
			throw new Error(
				`Attempt scratchpad must be a string of at most ${MAX_ATTEMPT_SCRATCHPAD_LENGTH} characters.`,
			);
		}
		scratchpad = input.scratchpad;
	}

	let notes = attempt.notes;
	if (input.notes !== undefined) {
		if (typeof input.notes !== "string" || input.notes.length > MAX_ATTEMPT_NOTES_LENGTH) {
			throw new Error(`Attempt notes must be a string of at most ${MAX_ATTEMPT_NOTES_LENGTH} characters.`);
		}
		notes = input.notes;
	}

	const subpartAnswers =
		input.subpartAnswers !== undefined
			? applySubpartAnswerPatches(task, attempt.subpartAnswers, input.subpartAnswers, input.updatedAt)
			: attempt.subpartAnswers.map(cloneSubpartAnswer);

	const base = cloneAttemptBase(attempt);
	if (input.ioiDraft !== undefined) updateIoiDraft(base, input.ioiDraft);
	return {
		...base,
		scratchpad,
		notes,
		subpartAnswers,
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, input.updatedAt),
		updatedAt: input.updatedAt,
		completedAt: null,
	};
}

export function addAttemptObservation(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	attempt: AttemptRecord,
	input: AddAttemptObservationInput,
): { attempt: ActiveSolvingAttemptRecord; observation: AttemptObservation } {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot add observations.`);
	}
	assertStillSolving(attempt);
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid observation ID.");
	}
	if (attempt.observations.some((obs) => obs.id === input.id)) {
		throw new Error(`Duplicate observation ID "${input.id}".`);
	}
	if (attempt.observations.length >= MAX_ATTEMPT_OBSERVATIONS) {
		throw new Error(`An attempt may record at most ${MAX_ATTEMPT_OBSERVATIONS} observations.`);
	}
	if (!isObservationKind(input.kind)) {
		throw new Error(
			`Invalid observation kind "${String(input.kind)}". Expected one of: ${OBSERVATION_KINDS.join(", ")}.`,
		);
	}
	if (typeof input.text !== "string") {
		throw new Error("Observation text must be a string.");
	}
	const text = input.text.trim();
	if (text.length === 0 || text.length > MAX_OBSERVATION_TEXT_LENGTH) {
		throw new Error(`Observation text must be 1-${MAX_OBSERVATION_TEXT_LENGTH} characters.`);
	}
	const subpartId =
		input.subpartId !== undefined ? assertSubpartBelongsToTask(task, input.subpartId) : undefined;
	if (!isValidIsoTimestamp(input.createdAt)) {
		throw new Error("Observation createdAt must be a valid ISO-8601 timestamp.");
	}

	const activeTimeMsAtLog = computeAttemptTimerSnapshot(attempt, Date.parse(input.createdAt)).activeTimeMs;
	const observation: AttemptObservation = {
		id: input.id,
		kind: input.kind,
		text,
		...(subpartId !== undefined ? { subpartId } : {}),
		createdAt: input.createdAt,
		activeTimeMsAtLog,
	};

	const base = cloneAttemptBase(attempt);
	base.observations.push(observation);
	const nextAttempt: ActiveSolvingAttemptRecord = {
		...base,
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, input.createdAt),
		updatedAt: input.createdAt,
		completedAt: null,
	};

	return {
		attempt: nextAttempt,
		observation: cloneObservation(observation),
	};
}

export function removeAttemptObservation(
	attempt: AttemptRecord,
	observationId: string,
	updatedAt: string,
): ActiveSolvingAttemptRecord {
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot edit observations.`);
	}
	assertStillSolving(attempt);
	if (typeof observationId !== "string" || observationId.trim().length === 0) {
		throw new Error("Observation ID must be a non-empty string.");
	}
	if (!isValidIsoTimestamp(updatedAt)) {
		throw new Error("Attempt updatedAt must be a valid ISO-8601 timestamp.");
	}
	const index = attempt.observations.findIndex((obs) => obs.id === observationId);
	if (index === -1) {
		throw new Error(`Observation "${observationId}" not found in attempt "${attempt.id}".`);
	}

	const base = cloneAttemptBase(attempt);
	base.observations.splice(index, 1);
	return {
		...base,
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, updatedAt),
		updatedAt,
		completedAt: null,
	};
}

export function addAttemptAttachment(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	attempt: AttemptRecord,
	input: AddAttemptAttachmentInput,
): { attempt: ActiveSolvingAttemptRecord; attachment: AttemptAttachment } {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot add attachments.`);
	}
	assertStillSolving(attempt);
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid attachment ID.");
	}
	if (attempt.attachments.some((att) => att.id === input.id)) {
		throw new Error(`Duplicate attachment ID "${input.id}".`);
	}
	if (attempt.attachments.length >= MAX_ATTEMPT_ATTACHMENTS) {
		throw new Error(`An attempt may include at most ${MAX_ATTEMPT_ATTACHMENTS} attachments.`);
	}
	if (!isAttemptAttachmentKind(input.kind)) {
		throw new Error(
			`Invalid attachment kind "${String(input.kind)}". Expected one of: ${ATTEMPT_ATTACHMENT_KINDS.join(", ")}.`,
		);
	}
	if (!isDiagramMimeType(input.mimeType)) {
		throw new Error(
			`Unsupported attachment MIME type "${String(input.mimeType)}". Allowed types: ${ALLOWED_DIAGRAM_MIME_TYPES.join(", ")}.`,
		);
	}
	if (!isValidCspImageSrc(input.src, input.mimeType)) {
		throw new Error(
			`Attachment "${input.id}" has a disallowed or invalid image src for ${input.mimeType}. Only base64 data:image/(png|jpeg|webp|gif) URLs up to 2 MiB or same-origin relative raster paths are permitted under img-src 'self' data:.`,
		);
	}
	const rawCaption = input.caption ?? "";
	if (typeof rawCaption !== "string" || rawCaption.length > MAX_DIAGRAM_CAPTION_LENGTH) {
		throw new Error(
			`Attachment "${input.id}" caption must be a string of at most ${MAX_DIAGRAM_CAPTION_LENGTH} characters.`,
		);
	}
	const caption = rawCaption.trim();
	const subpartId =
		input.subpartId !== undefined ? assertSubpartBelongsToTask(task, input.subpartId) : undefined;
	if (!isValidIsoTimestamp(input.createdAt)) {
		throw new Error("Attachment createdAt must be a valid ISO-8601 timestamp.");
	}

	const existingDataBytes = sumAttachmentDataUriBytes(attempt.attachments);
	const incomingDataBytes = estimateDataUriBytes(input.src) ?? 0;
	if (existingDataBytes + incomingDataBytes > MAX_ATTEMPT_TOTAL_ATTACHMENT_BYTES) {
		throw new Error(
			`Total inline attachment bytes for an attempt cannot exceed ${MAX_ATTEMPT_TOTAL_ATTACHMENT_BYTES} bytes (12 MiB).`,
		);
	}

	const attachment: AttemptAttachment = {
		id: input.id,
		kind: input.kind,
		src: input.src,
		mimeType: input.mimeType,
		caption,
		...(subpartId !== undefined ? { subpartId } : {}),
		createdAt: input.createdAt,
	};

	const base = cloneAttemptBase(attempt);
	base.attachments.push(attachment);
	const nextAttempt: ActiveSolvingAttemptRecord = {
		...base,
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, input.createdAt),
		updatedAt: input.createdAt,
		completedAt: null,
	};

	return {
		attempt: nextAttempt,
		attachment: cloneAttachment(attachment),
	};
}

export function removeAttemptAttachment(
	attempt: AttemptRecord,
	attachmentId: string,
	updatedAt: string,
): ActiveSolvingAttemptRecord {
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot edit attachments.`);
	}
	assertStillSolving(attempt);
	if (typeof attachmentId !== "string" || attachmentId.trim().length === 0) {
		throw new Error("Attachment ID must be a non-empty string.");
	}
	if (!isValidIsoTimestamp(updatedAt)) {
		throw new Error("Attempt updatedAt must be a valid ISO-8601 timestamp.");
	}
	const index = attempt.attachments.findIndex((att) => att.id === attachmentId);
	if (index === -1) {
		throw new Error(`Attachment "${attachmentId}" not found in attempt "${attempt.id}".`);
	}

	const base = cloneAttemptBase(attempt);
	base.attachments.splice(index, 1);
	return {
		...base,
		stage: attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, updatedAt),
		updatedAt,
		completedAt: null,
	};
}

export function recordAttemptHint(
	task: Pick<StoredTaskRecord, "id" | "subparts">,
	attempt: AttemptRecord,
	input: RecordAttemptHintInput,
): { attempt: ActiveSolvingAttemptRecord; hint: AttemptHintRecord } {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot receive hints.`);
	}
	if (attempt.contest) throw new Error("Hints are disabled for contest attempts.");
	assertStillSolving(attempt);

	const gate = computeHintGateState(attempt);
	if (gate.status === "exhausted") {
		throw new Error(
			`Attempt "${attempt.id}" has already exhausted all ${MAX_HINTS_PER_ATTEMPT} staged hints (H1-H4).`,
		);
	}
	if (gate.status === "locked_needs_observation") {
		throw new Error(gate.reason);
	}
	if (gate.status !== "ready") {
		throw new Error(`Attempt "${attempt.id}" cannot receive hints in its current state.`);
	}

	if (!isHintRung(input.rung)) {
		throw new Error(
			`Invalid hint rung "${String(input.rung)}". Expected one of: ${HINT_RUNGS.join(", ")}.`,
		);
	}
	if (input.rung !== gate.nextRung) {
		throw new Error(`Expected next hint rung "${gate.nextRung}", received "${input.rung}".`);
	}
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid hint ID.");
	}
	if (attempt.hints.some((existing) => existing.id === input.id)) {
		throw new Error(`Duplicate hint ID "${input.id}".`);
	}
	if (input.requestId !== undefined) {
		if (!isValidHintRequestId(input.requestId)) {
			throw new Error("Invalid hint requestId.");
		}
		if (attempt.hints.some((existing) => existing.requestId === input.requestId)) {
			throw new Error(`Duplicate hint requestId "${input.requestId}".`);
		}
	}
	if (typeof input.text !== "string") {
		throw new Error("Hint text must be a string.");
	}
	const text = input.text.trim();
	if (text.length === 0 || text.length > MAX_HINT_TEXT_LENGTH) {
		throw new Error(`Hint text must be 1-${MAX_HINT_TEXT_LENGTH} characters.`);
	}

	if (!isHintGroundingSource(input.groundingSource)) {
		throw new Error(
			`Invalid hint groundingSource "${String(input.groundingSource)}". Expected one of: ${HINT_GROUNDING_SOURCES.join(", ")}.`,
		);
	}
	let presolveId: string | undefined;
	if (input.groundingSource === "ai_presolve") {
		if (!isValidNodeId(input.presolveId)) {
			throw new Error('Hints grounded in "ai_presolve" require a valid presolveId.');
		}
		presolveId = input.presolveId;
	} else if (input.presolveId !== undefined) {
		throw new Error(
			`Hints grounded in "${input.groundingSource}" must not include a presolveId.`,
		);
	}

	const subpartId =
		input.subpartId !== undefined ? assertSubpartBelongsToTask(task, input.subpartId) : undefined;
	if (!isValidIsoTimestamp(input.deliveredAt)) {
		throw new Error("Hint deliveredAt must be a valid ISO-8601 timestamp.");
	}

	const freshIds = new Set(gate.triggeringObservations.map((obs) => obs.id));
	let selectedObservations: readonly AttemptObservation[];
	if (input.triggeringObservations !== undefined) {
		if (!Array.isArray(input.triggeringObservations) || input.triggeringObservations.length === 0) {
			throw new Error("triggeringObservations must be a non-empty array.");
		}
		const seenInputObsIds = new Set<string>();
		for (const rawObs of input.triggeringObservations) {
			if (!isPlainObject(rawObs) || typeof rawObs.id !== "string" || !freshIds.has(rawObs.id)) {
				throw new Error(
					`Triggering observation "${String(isPlainObject(rawObs) ? rawObs.id : rawObs)}" is not an unconsumed observation on attempt "${attempt.id}".`,
				);
			}
			if (seenInputObsIds.has(rawObs.id)) {
				throw new Error(`Duplicate triggering observation ID "${rawObs.id}".`);
			}
			seenInputObsIds.add(rawObs.id);
		}
		// Snapshot only the preflight-matched observations so mid-flight additions remain unconsumed for the next rung.
		selectedObservations = gate.triggeringObservations.filter((obs) => seenInputObsIds.has(obs.id));
	} else {
		selectedObservations = gate.triggeringObservations;
	}

	const triggeringObservations: AttemptObservationSnapshot[] = selectedObservations.map((obs) => ({
		id: obs.id,
		kind: obs.kind,
		text: obs.text,
		...(obs.subpartId !== undefined ? { subpartId: obs.subpartId } : {}),
		createdAt: obs.createdAt,
		activeTimeMsAtLog: obs.activeTimeMsAtLog,
	}));

	if (!isHintVisionMode(input.visionMode)) {
		throw new Error(
			`Invalid hint visionMode "${String(input.visionMode)}". Expected one of: ${HINT_VISION_MODES.join(", ")}.`,
		);
	}

	const inspectedAttachmentIds: string[] = [];
	if (input.inspectedAttachmentIds !== undefined) {
		if (
			!Array.isArray(input.inspectedAttachmentIds) ||
			input.inspectedAttachmentIds.length > MAX_HINT_INSPECTED_ATTACHMENTS
		) {
			throw new Error(
				`inspectedAttachmentIds must be an array of at most ${MAX_HINT_INSPECTED_ATTACHMENTS} IDs.`,
			);
		}
		const seenAttachmentIds = new Set<string>();
		for (const attachmentId of input.inspectedAttachmentIds) {
			if (!isValidNodeId(attachmentId)) {
				throw new Error(`Invalid inspected attachment ID "${String(attachmentId)}".`);
			}
			if (seenAttachmentIds.has(attachmentId)) {
				throw new Error(`Duplicate inspected attachment ID "${attachmentId}".`);
			}
			seenAttachmentIds.add(attachmentId);
			inspectedAttachmentIds.push(attachmentId);
		}
	}

	let warnings: string[] | undefined;
	if (input.warnings !== undefined) {
		if (!Array.isArray(input.warnings) || input.warnings.length > MAX_HINT_WARNINGS) {
			throw new Error(`warnings must be an array of at most ${MAX_HINT_WARNINGS} entries.`);
		}
		const normalizedWarnings: string[] = [];
		for (const rawWarning of input.warnings) {
			if (typeof rawWarning !== "string") {
				throw new Error("Each hint warning must be a non-empty string.");
			}
			const trimmed = rawWarning.trim();
			if (trimmed.length === 0 || trimmed.length > MAX_HINT_WARNING_LENGTH) {
				throw new Error(`Each hint warning must be 1-${MAX_HINT_WARNING_LENGTH} characters.`);
			}
			normalizedWarnings.push(trimmed);
		}
		if (normalizedWarnings.length > 0) {
			warnings = normalizedWarnings;
		}
	}

	if (!isValidHintModelMeta(input.model)) {
		throw new Error("Hint model metadata must include valid provider, id, and optional thinkingLevel.");
	}
	const model: AttemptHintModelMeta = {
		provider: input.model.provider,
		id: input.model.id,
		...(input.model.thinkingLevel !== undefined ? { thinkingLevel: input.model.thinkingLevel } : {}),
	};

	if (
		input.coachSessionId !== undefined &&
		(typeof input.coachSessionId !== "string" || !COACH_SESSION_ID_PATTERN.test(input.coachSessionId))
	) {
		throw new Error("Invalid coachSessionId.");
	}

	const activeTimeMsAtHint = computeTimerSnapshot(
		attempt.timer,
		Date.parse(input.deliveredAt),
	).activeTimeMs;
	const hint: AttemptHintRecord = {
		id: input.id,
		...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
		rung: input.rung,
		text,
		groundingSource: input.groundingSource,
		...(presolveId !== undefined ? { presolveId } : {}),
		...(subpartId !== undefined ? { subpartId } : {}),
		deliveredAt: input.deliveredAt,
		activeTimeMsAtHint,
		triggeringObservations,
		visionMode: input.visionMode,
		inspectedAttachmentIds,
		...(warnings !== undefined ? { warnings } : {}),
		model,
	};

	const base = cloneAttemptBase(attempt);
	base.hints.push(hint);
	base.hintsUsed = Math.max(attempt.hintsUsed, base.hints.length);
	if (input.coachSessionId !== undefined) {
		base.coachSessionId = input.coachSessionId;
	}

	const nextAttempt: ActiveSolvingAttemptRecord = {
		...base,
		stage: attempt.stage === "solo" ? "hinting" : attempt.stage,
		status: "in_progress",
		outcome: "in_progress",
		timer: touchActiveTimerWallTime(attempt.timer, input.deliveredAt),
		updatedAt: input.deliveredAt,
		completedAt: null,
	};

	return {
		attempt: nextAttempt,
		hint: cloneAttemptHintRecord(hint),
	};
}

export function hasSubmittableAttemptWork(
	attempt: Pick<
		AttemptRecord,
		"ioiDraft" | "iaioWorkspace" | "iaioRuns" | "scratchpad" | "notes" | "observations" | "attachments" | "subpartAnswers"
	>,
): boolean {
	if (attempt.ioiDraft?.source.trim()) return true;
	if (attempt.iaioWorkspace?.codeSummary || attempt.iaioRuns?.length) return true;
	if (attempt.scratchpad.trim().length > 0) return true;
	if (attempt.notes.trim().length > 0) return true;
	if (attempt.observations.length > 0) return true;
	if (attempt.attachments.length > 0) return true;
	for (const entry of attempt.subpartAnswers) {
		if (entry.derivation.trim().length > 0 || entry.finalAnswer.trim().length > 0) {
			return true;
		}
	}
	return false;
}

function stopSolvingTimer(timer: AttemptTimer, at: string): StoppedAttemptTimer {
	const { activeTimeMs, wallTimeMs } = computeTimerSnapshot(timer, Date.parse(at));
	return {
		strictTimed: timer.strictTimed,
		state: "stopped",
		budgetMinutes: timer.budgetMinutes,
		wallStartAt: timer.wallStartAt,
		activeTimeMs,
		wallTimeMs,
		lastResumedAt: null,
		pausedAt: null,
		wallEndAt: at,
	};
}

export function recordAttemptCritique(
	task: Pick<StoredTaskRecord, "id" | "trackId" | "subparts" | "solutionViewedAt">,
	attempt: AttemptRecord,
	input: RecordAttemptCritiqueInput,
): ActivePostmortemAttemptRecord {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (!isCritiqueTrackId(task.trackId) || attempt.trackId !== task.trackId) {
		throw new Error(
			`Invalid critique Track ${task.trackId} for attempt ${attempt.id}.`,
		);
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status} and cannot be critiqued.`);
	}
	if (attempt.stage === "postmortem" || attempt.critique !== undefined) {
		throw new Error(`Attempt "${attempt.id}" has already been submitted for critique.`);
	}
	if (attempt.contest) {
		if (!isPendingContestCritique(attempt)) throw new Error("Finish the contest before grading.");
		if (input.scratchpad !== undefined || input.notes !== undefined || input.subpartAnswers !== undefined) {
			throw new Error("Submitted contest work is frozen.");
		}
	}

	const submittedAt = isPendingContestCritique(attempt)
		? attempt.contest.endedAt
		: input.submittedAt ?? input.critique.submittedAt;
	if (!isValidIsoTimestamp(submittedAt)) {
		throw new Error("Critique submittedAt must be a valid ISO-8601 timestamp.");
	}
	if (!isValidAttemptCritiqueRecord(input.critique)) {
		throw new Error("Invalid attempt critique record.");
	}
	if (input.critique.trackId !== task.trackId) {
		throw new Error(
			`Critique trackId "${input.critique.trackId}" does not match task trackId "${task.trackId}".`,
		);
	}
	if (
		input.coachSessionId !== undefined &&
		(typeof input.coachSessionId !== "string" || !COACH_SESSION_ID_PATTERN.test(input.coachSessionId))
	) {
		throw new Error("Invalid coachSessionId.");
	}

	const scratchpad = input.scratchpad !== undefined ? input.scratchpad : attempt.scratchpad;
	if (typeof scratchpad !== "string" || scratchpad.length > MAX_ATTEMPT_SCRATCHPAD_LENGTH) {
		throw new Error(
			`Attempt scratchpad must be a string of at most ${MAX_ATTEMPT_SCRATCHPAD_LENGTH} characters.`,
		);
	}
	const notes = input.notes !== undefined ? input.notes : attempt.notes;
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) {
		throw new Error(`Attempt notes must be a string of at most ${MAX_ATTEMPT_NOTES_LENGTH} characters.`);
	}
	const subpartAnswers =
		input.subpartAnswers !== undefined
			? applySubpartAnswerPatches(task, attempt.subpartAnswers, input.subpartAnswers, submittedAt)
			: attempt.subpartAnswers.map(cloneSubpartAnswer);

	if (
		!attempt.contest && !hasSubmittableAttemptWork({
			ioiDraft: attempt.ioiDraft,
			iaioWorkspace: attempt.iaioWorkspace,
			iaioRuns: attempt.iaioRuns,
			scratchpad,
			notes,
			observations: attempt.observations,
			attachments: attempt.attachments,
			subpartAnswers,
		})
	) {
		throw new Error(
			"Cannot submit an empty attempt for critique. Add proof or derivation work, subpart answers, observations, or an attachment first.",
		);
	}

	const stoppedTimer = attempt.timer.state === "stopped"
		? cloneStoppedTimer(attempt.timer)
		: stopSolvingTimer(attempt.timer, submittedAt);

	const alignedCritique = cloneAttemptCritiqueRecord({
		...input.critique,
		submittedAt,
		activeTimeMsAtSubmit: stoppedTimer.activeTimeMs,
	});

	const base = cloneAttemptBase(attempt);
	if (input.coachSessionId !== undefined) {
		base.coachSessionId = input.coachSessionId;
	}
	const provenance: AttemptProvenance =
		!attempt.contest && task.solutionViewedAt !== null ? "re_attempt_after_solution" : attempt.provenance;

	return {
		...base,
		provenance,
		scratchpad,
		notes,
		subpartAnswers,
		critique: alignedCritique,
		stage: "postmortem",
		status: "in_progress",
		outcome: "in_progress",
		timer: stoppedTimer,
		updatedAt: attempt.contest ? attempt.updatedAt : submittedAt,
		completedAt: null,
	};
}

export function recordAttemptPostmortem(
	task: Pick<StoredTaskRecord, "id" | "solutionViewedAt">,
	attempt: AttemptRecord,
	input: RecordAttemptPostmortemInput,
): ActivePostmortemAttemptRecord | CompletedAttemptRecord | AbandonedAttemptRecord {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.status === "in_progress" && attempt.stage !== "postmortem") {
		throw new Error(
			`Attempt "${attempt.id}" must be submitted for critique or finalized before recording a post-mortem.`,
		);
	}
	if (!isValidIsoTimestamp(input.updatedAt)) {
		throw new Error("Post-mortem updatedAt must be a valid ISO-8601 timestamp.");
	}

	const errorTags = normalizeErrorTaxonomyTags(input.errorTags);
	const reflection = input.reflection ?? "";
	if (typeof reflection !== "string" || reflection.length > MAX_POSTMORTEM_REFLECTION_LENGTH) {
		throw new Error(
			`Post-mortem reflection must be a string of at most ${MAX_POSTMORTEM_REFLECTION_LENGTH} characters.`,
		);
	}

	let keyGapSummary: string | undefined;
	if (input.keyGapSummary !== undefined && input.keyGapSummary !== null) {
		if (typeof input.keyGapSummary !== "string") {
			throw new Error("Post-mortem keyGapSummary must be a string.");
		}
		if (input.keyGapSummary.length > MAX_POSTMORTEM_GAP_SUMMARY_LENGTH) {
			throw new Error(
				`Post-mortem keyGapSummary must be at most ${MAX_POSTMORTEM_GAP_SUMMARY_LENGTH} characters.`,
			);
		}
		const trimmed = input.keyGapSummary.trim();
		if (trimmed.length > 0) {
			keyGapSummary = trimmed;
		}
	}

	let scheduledReattemptDueDate: string | undefined;
	if (input.scheduledReattemptDueDate === null) {
		scheduledReattemptDueDate = undefined;
	} else if (input.scheduledReattemptDueDate === undefined) {
		scheduledReattemptDueDate = attempt.postmortem?.scheduledReattemptDueDate;
	} else {
		if (!isValidCalendarDate(input.scheduledReattemptDueDate)) {
			throw new Error(
				`Invalid scheduledReattemptDueDate "${String(input.scheduledReattemptDueDate)}". Expected valid YYYY-MM-DD.`,
			);
		}
		scheduledReattemptDueDate = input.scheduledReattemptDueDate;
	}

	if (input.outcome !== undefined && input.outcome !== "solved" && input.outcome !== "partial") {
		throw new Error(`Invalid post-mortem outcome "${String(input.outcome)}".`);
	}

	const postmortem: AttemptPostmortemRecord = {
		errorTags,
		reflection,
		...(keyGapSummary !== undefined ? { keyGapSummary } : {}),
		...(scheduledReattemptDueDate !== undefined ? { scheduledReattemptDueDate } : {}),
		recordedAt: attempt.postmortem?.recordedAt ?? input.updatedAt,
		updatedAt: input.updatedAt,
	};

	const base = cloneAttemptBase(attempt);
	base.postmortem = postmortem;

	if (attempt.status === "in_progress") {
		if (input.finalize === true) {
			const outcome = input.outcome ?? attempt.critique.suggestedOutcome;
			if (attempt.contest && outcome === "solved" && !hasSubmittableAttemptWork(attempt)) {
				throw new Error("An unanswered contest task cannot be marked solved.");
			}
			const provenance: AttemptProvenance =
				!attempt.contest && task.solutionViewedAt !== null ? "re_attempt_after_solution" : attempt.provenance;
			const stoppedTimer: StoppedAttemptTimer = {
				...cloneStoppedTimer(attempt.timer),
				wallTimeMs: Math.max(attempt.timer.wallTimeMs, attempt.timer.activeTimeMs),
				wallEndAt: attempt.contest ? attempt.timer.wallEndAt : input.updatedAt,
			};
			return {
				...base,
				provenance,
				stage: "completed",
				status: "completed",
				outcome,
				timer: stoppedTimer,
				updatedAt: input.updatedAt,
				completedAt: stoppedTimer.wallEndAt,
			};
		}

		return {
			...base,
			stage: "postmortem",
			status: "in_progress",
			outcome: "in_progress",
			timer: cloneStoppedTimer(attempt.timer),
			critique: cloneAttemptCritiqueRecord(attempt.critique),
			updatedAt: input.updatedAt,
			completedAt: null,
		};
	}

	if (attempt.status === "completed") {
		return {
			...base,
			stage: "completed",
			status: "completed",
			outcome: attempt.outcome,
			timer: cloneStoppedTimer(attempt.timer),
			updatedAt: input.updatedAt,
			completedAt: attempt.completedAt,
		};
	}

	return {
		...base,
		stage: "abandoned",
		status: "abandoned",
		outcome: "abandoned",
		timer: cloneStoppedTimer(attempt.timer),
		updatedAt: input.updatedAt,
		completedAt: attempt.completedAt,
	};
}

export function completeAttemptRecord(
	task: Pick<StoredTaskRecord, "id" | "subparts" | "solutionViewedAt">,
	attempt: AttemptRecord,
	input: CompleteAttemptRecordInput,
): CompletedAttemptRecord | AbandonedAttemptRecord {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
	}
	if (attempt.contest) {
		throw new Error("Finish the whole contest, then finalize each task in its post-mortem.");
	}
	if (attempt.status !== "in_progress") {
		throw new Error(`Attempt "${attempt.id}" is already ${attempt.status}.`);
	}
	if (input.outcome !== "solved" && input.outcome !== "partial" && input.outcome !== "abandoned") {
		throw new Error(`Invalid completion outcome "${String(input.outcome)}".`);
	}
	if (!isValidIsoTimestamp(input.completedAt)) {
		throw new Error("Attempt completedAt must be a valid ISO-8601 timestamp.");
	}
	const minHintsUsed = attempt.hints.length;
	const hintsUsed = input.hintsUsed ?? Math.max(attempt.hintsUsed, minHintsUsed);
	if (
		typeof hintsUsed !== "number" ||
		!Number.isSafeInteger(hintsUsed) ||
		hintsUsed < 0 ||
		hintsUsed > MAX_ATTEMPT_HINTS
	) {
		throw new Error(`hintsUsed must be a whole number between 0 and ${MAX_ATTEMPT_HINTS}.`);
	}
	if (hintsUsed < minHintsUsed) {
		throw new Error(
			`hintsUsed (${hintsUsed}) cannot be less than the number of dispensed hints (${minHintsUsed}).`,
		);
	}
	if (
		attempt.stage === "postmortem" &&
		(input.ioiDraft !== undefined || input.scratchpad !== undefined || input.notes !== undefined || input.subpartAnswers !== undefined)
	) {
		throw new Error(
			`Attempt "${attempt.id}" has already been submitted for critique and its solving work is frozen.`,
		);
	}
	const scratchpad = input.scratchpad !== undefined ? input.scratchpad : attempt.scratchpad;
	if (typeof scratchpad !== "string" || scratchpad.length > MAX_ATTEMPT_SCRATCHPAD_LENGTH) {
		throw new Error(
			`Attempt scratchpad must be a string of at most ${MAX_ATTEMPT_SCRATCHPAD_LENGTH} characters.`,
		);
	}
	const notes = input.notes !== undefined ? input.notes : attempt.notes;
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) {
		throw new Error(`Attempt notes must be a string of at most ${MAX_ATTEMPT_NOTES_LENGTH} characters.`);
	}
	const subpartAnswers =
		input.subpartAnswers !== undefined
			? applySubpartAnswerPatches(task, attempt.subpartAnswers, input.subpartAnswers, input.completedAt)
			: attempt.subpartAnswers.map(cloneSubpartAnswer);

	const stoppedTimer = stopSolvingTimer(attempt.timer, input.completedAt);

	const base = cloneAttemptBase(attempt);
	if (input.ioiDraft !== undefined) updateIoiDraft(base, input.ioiDraft);
	const provenance: AttemptProvenance =
		task.solutionViewedAt !== null ? "re_attempt_after_solution" : attempt.provenance;

	if (input.outcome === "abandoned") {
		return {
			...base,
			provenance,
			hintsUsed,
			scratchpad,
			notes,
			subpartAnswers,
			stage: "abandoned",
			status: "abandoned",
			outcome: "abandoned",
			timer: stoppedTimer,
			updatedAt: input.completedAt,
			completedAt: input.completedAt,
		};
	}

	return {
		...base,
		provenance,
		hintsUsed,
		scratchpad,
		notes,
		subpartAnswers,
		stage: "completed",
		status: "completed",
		outcome: input.outcome,
		timer: stoppedTimer,
		updatedAt: input.completedAt,
		completedAt: input.completedAt,
	};
}

export function isValidAttemptTimer(value: unknown): value is AttemptTimer {
	if (!isPlainObject(value) || !hasExactKeys(value, ATTEMPT_TIMER_KEYS)) return false;
	const {
		strictTimed,
		state,
		budgetMinutes,
		wallStartAt,
		activeTimeMs,
		wallTimeMs,
		lastResumedAt,
		pausedAt,
		wallEndAt,
	} = value;

	if (typeof strictTimed !== "boolean") return false;
	if (!isValidNodeSoloMinutes(budgetMinutes)) return false;
	if (!isValidIsoTimestamp(wallStartAt)) return false;
	if (!isNonNegativeSafeInt(activeTimeMs) || !isNonNegativeSafeInt(wallTimeMs)) return false;
	if (activeTimeMs > wallTimeMs) return false;

	if (state === "running") {
		if (!isValidIsoTimestamp(lastResumedAt) || pausedAt !== null || wallEndAt !== null) return false;
		if (strictTimed && (activeTimeMs !== 0 || lastResumedAt !== wallStartAt)) return false;
		return true;
	}
	if (state === "paused") {
		if (strictTimed) return false;
		return lastResumedAt === null && isValidIsoTimestamp(pausedAt) && wallEndAt === null;
	}
	if (state === "stopped") {
		return lastResumedAt === null && pausedAt === null && isValidIsoTimestamp(wallEndAt);
	}
	return false;
}

export function isValidAttemptObservation(value: unknown): value is AttemptObservation {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!OBSERVATION_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of OBSERVATION_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const { id, kind, text, subpartId, createdAt, activeTimeMsAtLog } = value;
	if (!isValidNodeId(id) || !isObservationKind(kind)) return false;
	if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_OBSERVATION_TEXT_LENGTH) {
		return false;
	}
	if (subpartId !== undefined && !isValidNodeId(subpartId)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isNonNegativeSafeInt(activeTimeMsAtLog)) return false;
	return true;
}

export function isValidAttemptAttachment(value: unknown): value is AttemptAttachment {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!ATTACHMENT_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of ATTACHMENT_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const { id, kind, src, mimeType, caption, subpartId, createdAt } = value;
	if (!isValidNodeId(id) || !isAttemptAttachmentKind(kind)) return false;
	if (!isDiagramMimeType(mimeType) || !isValidCspImageSrc(src, mimeType)) return false;
	if (typeof caption !== "string" || caption.length > MAX_DIAGRAM_CAPTION_LENGTH) return false;
	if (subpartId !== undefined && !isValidNodeId(subpartId)) return false;
	if (!isValidIsoTimestamp(createdAt)) return false;
	return true;
}

export function isValidSubpartAnswerEntry(value: unknown): value is SubpartAnswerEntry {
	if (!isPlainObject(value) || !hasExactKeys(value, SUBPART_ANSWER_KEYS)) return false;
	const { subpartId, derivation, finalAnswer, units, updatedAt } = value;
	return (
		isValidNodeId(subpartId) &&
		typeof derivation === "string" &&
		derivation.length <= MAX_SUBPART_DERIVATION_LENGTH &&
		typeof finalAnswer === "string" &&
		finalAnswer.length <= MAX_SUBPART_FINAL_ANSWER_LENGTH &&
		typeof units === "string" &&
		units.length <= MAX_SUBPART_UNITS_LENGTH &&
		isValidIsoTimestamp(updatedAt)
	);
}

function hasValidAttemptCoreFields(
	value: Record<string, unknown>,
	options: { readonly allowPostmortemStage: boolean },
): boolean {
	const {
		id,
		taskId,
		trackId,
		provenance,
		stage,
		status,
		outcome,
		hintsUsed,
		scratchpad,
		notes,
		observations,
		attachments,
		subpartAnswers,
		timer,
		createdAt,
		updatedAt,
		completedAt,
	} = value;

	if (!isValidNodeId(id) || !isValidNodeId(taskId) || !isTrackId(trackId)) return false;
	if (
		!isAttemptProvenance(provenance) ||
		!isAttemptStage(stage) ||
		!isAttemptStatus(status) ||
		!isAttemptOutcome(outcome)
	) {
		return false;
	}
	if (!isNonNegativeSafeInt(hintsUsed) || hintsUsed > MAX_ATTEMPT_HINTS) return false;
	if (typeof scratchpad !== "string" || scratchpad.length > MAX_ATTEMPT_SCRATCHPAD_LENGTH) return false;
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	if (!Array.isArray(observations) || observations.length > MAX_ATTEMPT_OBSERVATIONS) return false;
	const seenObservationIds = new Set<string>();
	for (const obs of observations) {
		if (!isValidAttemptObservation(obs) || seenObservationIds.has(obs.id)) return false;
		seenObservationIds.add(obs.id);
	}

	if (!Array.isArray(attachments) || attachments.length > MAX_ATTEMPT_ATTACHMENTS) return false;
	const seenAttachmentIds = new Set<string>();
	let totalDataBytes = 0;
	for (const attachment of attachments) {
		if (!isValidAttemptAttachment(attachment) || seenAttachmentIds.has(attachment.id)) return false;
		seenAttachmentIds.add(attachment.id);
		const bytes = estimateDataUriBytes(attachment.src);
		if (bytes !== null) totalDataBytes += bytes;
	}
	if (totalDataBytes > MAX_ATTEMPT_TOTAL_ATTACHMENT_BYTES) return false;

	if (!Array.isArray(subpartAnswers) || subpartAnswers.length > MAX_ATTEMPT_SUBPART_ANSWERS) return false;
	const seenSubpartIds = new Set<string>();
	for (const entry of subpartAnswers) {
		if (!isValidSubpartAnswerEntry(entry) || seenSubpartIds.has(entry.subpartId)) return false;
		seenSubpartIds.add(entry.subpartId);
	}

	if (!isValidAttemptTimer(timer)) return false;
	const contest = value.contest;
	if (contest !== undefined) {
		if (!isValidContestEntry(contest) || !timer.strictTimed || timer.wallStartAt !== createdAt || hintsUsed !== 0) return false;
		if (contest.status === "active") {
			if (stage !== "solo" || timer.state !== "running") return false;
		} else {
			if (timer.state !== "stopped" || timer.activeTimeMs !== contest.allocatedMs ||
				timer.wallEndAt !== contest.endedAt || timer.wallTimeMs !== Date.parse(contest.endedAt) - Date.parse(createdAt)) return false;
			if (contest.status === "aborted" ? stage !== "abandoned" :
				stage !== "critique" && stage !== "postmortem" && stage !== "completed") return false;
		}
	}

	if (status === "in_progress") {
		if (outcome !== "in_progress" || completedAt !== null) return false;
		if (stage === "postmortem") {
			if (!options.allowPostmortemStage || timer.state !== "stopped") return false;
		} else if (isAttemptSolvingStage(stage)) {
			if (timer.state === "stopped" && !contest) return false;
		} else {
			return false;
		}
	} else if (status === "completed") {
		if (
			stage !== "completed" ||
			(outcome !== "solved" && outcome !== "partial") ||
			!isValidIsoTimestamp(completedAt) ||
			timer.state !== "stopped" ||
			timer.wallEndAt !== completedAt
		) {
			return false;
		}
	} else {
		if (
			stage !== "abandoned" ||
			outcome !== "abandoned" ||
			!isValidIsoTimestamp(completedAt) ||
			timer.state !== "stopped" ||
			timer.wallEndAt !== completedAt
		) {
			return false;
		}
	}

	return true;
}

export function isValidAttemptRecord(value: unknown): value is AttemptRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!ATTEMPT_CURRENT_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of ATTEMPT_CURRENT_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	if (!hasValidAttemptCoreFields(value, { allowPostmortemStage: true })) return false;
	if (isAttemptSolvingStage(value.stage) && (value.critique !== undefined || value.postmortem !== undefined)) {
		return false;
	}
	if (!isValidAttemptHintList(value.hints)) return false;
	if ((value.hintsUsed as number) < value.hints.length) return false;
	if (
		value.coachSessionId !== undefined &&
		(typeof value.coachSessionId !== "string" || !COACH_SESSION_ID_PATTERN.test(value.coachSessionId))
	) {
		return false;
	}
	if (value.critique !== undefined) {
		if (!isValidAttemptCritiqueRecord(value.critique)) return false;
		if (value.critique.trackId !== value.trackId) return false;
	}
	if (value.contest && value.stage === "completed" && !value.critique) return false;
	if (value.stage === "postmortem" && value.critique === undefined) {
		return false;
	}
	if (value.postmortem !== undefined && !isValidAttemptPostmortemRecord(value.postmortem)) {
		return false;
	}
	if (
		(value.iaioWorkspace !== undefined && (value.trackId !== "IAIO" || !isIaioWorkspace(value.iaioWorkspace))) ||
		(value.iaioRuns !== undefined && (!value.iaioWorkspace || !isIaioRunList(value.iaioRuns))) ||
		(value.ioiDraft !== undefined && (value.trackId !== "IOI" || !isIoiDraft(value.ioiDraft))) ||
		(value.ioiRuns !== undefined && (!value.ioiDraft || !isIoiRunList(value.ioiRuns)))
	) return false;
	if (
		value.verificationObservations !== undefined &&
		!isValidVerificationObservationList(value.verificationObservations)
	) {
		return false;
	}
	return true;
}

export function isValidLegacyAttemptRecordV56(value: unknown): value is LegacyAttemptRecordV56 {
	if (!isPlainObject(value) || !hasExactKeys(value, ATTEMPT_V56_KEYS)) return false;
	return hasValidAttemptCoreFields(value, { allowPostmortemStage: false });
}

export function isValidLegacyAttemptRecordV55(value: unknown): value is LegacyAttemptRecordV55 {
	if (!isPlainObject(value) || !hasExactKeys(value, LEGACY_ATTEMPT_V55_KEYS)) return false;
	const {
		id,
		taskId,
		trackId,
		provenance,
		status,
		outcome,
		hintsUsed,
		notes,
		createdAt,
		updatedAt,
		completedAt,
	} = value;

	if (!isValidNodeId(id) || !isValidNodeId(taskId) || !isTrackId(trackId)) return false;
	if (!isAttemptProvenance(provenance) || !isAttemptStatus(status) || !isAttemptOutcome(outcome)) {
		return false;
	}
	if (!isNonNegativeSafeInt(hintsUsed) || hintsUsed > MAX_ATTEMPT_HINTS) return false;
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	if (status === "in_progress") {
		if (outcome !== "in_progress" || completedAt !== null) return false;
	} else if (status === "completed") {
		if ((outcome !== "solved" && outcome !== "partial") || !isValidIsoTimestamp(completedAt)) {
			return false;
		}
	} else {
		if (outcome !== "abandoned" || !isValidIsoTimestamp(completedAt)) return false;
	}

	return true;
}

export function isValidAttemptList(value: unknown): value is AttemptRecord[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isValidAttemptRecord(item) || seen.has(item.id)) return false;
		seen.add(item.id);
	}
	return isValidContestLedger(value);
}

export function isValidStoredAttemptList(value: unknown): value is StoredAttemptRecord[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (
			(!isValidAttemptRecord(item) &&
				!isValidLegacyAttemptRecordV56(item) &&
				!isValidLegacyAttemptRecordV55(item)) ||
			seen.has(item.id)
		) {
			return false;
		}
		seen.add(item.id);
	}
	return isValidContestLedger(value);
}

export function normalizeStoredAttemptRecord(
	record: StoredAttemptRecord,
	task?: Pick<StoredTaskRecord, "soloMinutes" | "workspaceLinks">,
): AttemptRecord {
	if (isValidAttemptRecord(record)) {
		const cloned = cloneAttemptRecord(record);
		if (task && cloned.status === "in_progress" && !cloned.critique) {
			for (const run of cloned.ioiRuns ?? []) {
				if (run.testdataPath !== undefined && run.testdataPath !== task.workspaceLinks?.ioiTestdataPath) run.stale = true;
			}
		}
		if (cloned.verificationObservations === undefined) {
			return { ...cloned, verificationObservations: [] };
		}
		return cloned;
	}
	if (isValidLegacyAttemptRecordV56(record)) {
		const base: AttemptRecordBase = {
			id: record.id,
			taskId: record.taskId,
			trackId: record.trackId,
			provenance: record.provenance,
			hintsUsed: record.hintsUsed,
			hints: [],
			scratchpad: record.scratchpad,
			notes: record.notes,
			observations: record.observations.map(cloneObservation),
			verificationObservations: [],
			attachments: record.attachments.map(cloneAttachment),
			subpartAnswers: record.subpartAnswers.map(cloneSubpartAnswer),
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		};
		if (record.status === "in_progress") {
			return {
				...base,
				stage: record.stage,
				status: "in_progress",
				outcome: "in_progress",
				timer: cloneActiveTimer(record.timer),
				completedAt: null,
			};
		}
		if (record.status === "completed") {
			return {
				...base,
				stage: "completed",
				status: "completed",
				outcome: record.outcome,
				timer: cloneStoppedTimer(record.timer),
				completedAt: record.completedAt,
			};
		}
		return {
			...base,
			stage: "abandoned",
			status: "abandoned",
			outcome: "abandoned",
			timer: cloneStoppedTimer(record.timer),
			completedAt: record.completedAt,
		};
	}
	if (!isValidLegacyAttemptRecordV55(record)) {
		throw new Error("Invalid stored attempt record.");
	}

	const budgetMinutes =
		task && isValidNodeSoloMinutes(task.soloMinutes)
			? task.soloMinutes
			: FALLBACK_LEGACY_BUDGET_MINUTES;

	const base: AttemptRecordBase = {
		id: record.id,
		taskId: record.taskId,
		trackId: record.trackId,
		provenance: record.provenance,
		hintsUsed: record.hintsUsed,
		hints: [],
		scratchpad: "",
		notes: record.notes,
		observations: [],
		verificationObservations: [],
		attachments: [],
		subpartAnswers: [],
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	};

	// Legacy #55 records never tracked focus time; hydrate paused/stopped with 0 activeTimeMs to avoid phantom time.
	if (record.status === "in_progress") {
		const wallTimeMs = Math.max(0, Date.parse(record.updatedAt) - Date.parse(record.createdAt));
		return {
			...base,
			stage: "solo",
			status: "in_progress",
			outcome: "in_progress",
			timer: {
				strictTimed: false,
				state: "paused",
				budgetMinutes,
				wallStartAt: record.createdAt,
				activeTimeMs: 0,
				wallTimeMs,
				lastResumedAt: null,
				pausedAt: record.updatedAt,
				wallEndAt: null,
			},
			completedAt: null,
		};
	}

	const completedAt = record.completedAt!;
	const wallTimeMs = Math.max(0, Date.parse(completedAt) - Date.parse(record.createdAt));
	const stoppedTimer: StoppedAttemptTimer = {
		strictTimed: false,
		state: "stopped",
		budgetMinutes,
		wallStartAt: record.createdAt,
		activeTimeMs: 0,
		wallTimeMs,
		lastResumedAt: null,
		pausedAt: null,
		wallEndAt: completedAt,
	};

	if (record.status === "abandoned") {
		return {
			...base,
			stage: "abandoned",
			status: "abandoned",
			outcome: "abandoned",
			timer: stoppedTimer,
			completedAt,
		};
	}

	return {
		...base,
		stage: "completed",
		status: "completed",
		outcome: record.outcome === "partial" ? "partial" : "solved",
		timer: stoppedTimer,
		completedAt,
	};
}

export function recordAttemptVerificationObservation(
	attempt: AttemptRecord,
	observation: VerificationObservation,
	updatedAt: string,
): AttemptRecord {
	const base = cloneAttemptBase(attempt);
	base.verificationObservations = appendVerificationObservation(
		base.verificationObservations,
		observation,
	);
	return {
		...cloneAttemptRecord(attempt),
		...base,
		updatedAt,
	} as AttemptRecord;
}

export function normalizeStoredAttemptList(
	records: readonly StoredAttemptRecord[],
	tasks: readonly Pick<StoredTaskRecord, "id" | "soloMinutes" | "workspaceLinks">[],
): AttemptRecord[] {
	const taskById = new Map<string, Pick<StoredTaskRecord, "id" | "soloMinutes" | "workspaceLinks">>();
	for (const task of tasks) {
		taskById.set(task.id, task);
	}
	return records.map((record) => normalizeStoredAttemptRecord(record, taskById.get(record.taskId)));
}
