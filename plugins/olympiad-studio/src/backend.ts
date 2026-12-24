import { MAX_IAIO_RUNS } from "./iaio.ts";
import { bindIaioWorkspace, runIaioEvaluation } from "./iaio-runner.ts";
import { IOI_TIMING_DISCLAIMER, ioiInputsChanged, isIoiDraft, isIoiMode, type IoiRun } from "./ioi.ts";
import { runIoiTests } from "./ioi-runner.ts";
import { randomBytes, randomUUID } from "node:crypto";
import type {
	PluginBackendContext,
	PluginTaskOutcome,
	PluginTaskSnapshot,
} from "learnharness-plugin-api";
import {
	ATTEMPT_ATTACHMENT_KINDS,
	OBSERVATION_KINDS,
	addAttemptAttachment,
	addAttemptObservation,
	completeAttemptRecord,
	computeAttemptTimerSnapshot,
	createAttemptRecord,
	hasSubmittableAttemptWork,
	isAttemptAttachmentKind,
	isAttemptSolvingStage,
	isObservationKind,
	pauseAttemptRecord,
	recordAttemptCritique,
	recordAttemptHint,
	recordAttemptPostmortem,
	recordAttemptVerificationObservation,
	removeAttemptAttachment,
	removeAttemptObservation,
	resumeAttemptRecord,
	saveAttemptDraft,
	type AttemptRecord,
	type SubpartAnswerPatch,
} from "./attempts.ts";
import { computeGraphCoverageByTrack } from "./coverage.ts";
import { contestDeadlineMs, contestMembers, finishContest, switchContestTask } from "./contest.ts";
import { isCritiqueTrackId, isValidCritiqueRequestId } from "./critique.ts";
import {
	HINT_RUNGS,
	MAX_HINTS_PER_ATTEMPT,
	cloneAttemptHintRecord,
	computeHintGateState,
	isHintRung,
	isValidHintRequestId,
	removePresolveForTask,
} from "./hints.ts";
import {
	OLYMPIAD_MODEL_ROLES,
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	addSyllabusNode,
	annotateSyllabusNode,
	formatNodeSoloMinutesError,
	formatTierSoloBudgetError,
	isOlympiadModelRole,
	isPlainObject,
	isTierId,
	isTrackId,
	isValidNodeId,
	isValidNodeSoloMinutes,
	findSyllabusNode,
	isValidSettings,
	isValidSoloMinutesForTier,
	normalizeModelOverrides,
	normalizeStoredSettings,
	renameSyllabusNode,
	reorderSyllabusNode,
	type OlympiadModelOverrides,
	type OlympiadModelRole,
	type OlympiadSettings,
	type OlympiadThinkingLevel,
	type SyllabiByTrack,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { ALLOWED_DIAGRAM_MIME_TYPES, isDiagramMimeType } from "./media.ts";
import {
	requireResolvedModelForRole,
	resolveAllModelRoles,
	type HostModelSlotName,
} from "./model-routing.ts";
import {
	MAX_PARSER_ERROR_LENGTH,
	MAX_PARSER_RAW_MARKDOWN_LENGTH,
	PARSER_WORKER_ID,
	buildParserWorkerInput,
	buildParserWorkerPrompt,
	computeParserRequestHash,
	createParserWorkerDefinition,
	normalizeParsedProposal,
	toPublicParserDraftView,
	type StoredParserDraftRecord,
} from "./parser-worker.ts";
import type {
	AddAttemptAttachmentOutput,
	AddAttemptObservationOutput,
	AddNodeOutput,
	AttemptMutationOutput,
	RunIaioEvaluationOutput,
	CancelAttemptCritiqueOutput,
	CancelStagedHintOutput,
	CommitParserDraftOutput,
	CompleteAttemptOutput,
	ConfirmTaskSpoilerUnlockOutput,
	ContestOutput,
	CreateTaskOutput,
	GetAttemptOutput,
	GetParserDraftOutput,
	GetTaskOutput,
	ListTasksOutput,
	ModelRoutingCatalogModel,
	ModelRoutingProviderStatus,
	ModelRoutingSlotSummary,
	ModelRoutingStateOutput,
	ReadTaskSpoilerOutput,
	RequestStagedHintOutput,
	RequestTaskSpoilerUnlockOutput,
	SaveAttemptPostmortemOutput,
	ScheduleReattemptOutput,
	StartAttemptOutput,
	StartParserDraftOutput,
	StartPlacementOutput,
	StateMutationOutput,
	StudioChangedNotification,
	StudioState,
	SubmitAttemptCritiqueOutput,
	SubmitPlacementAnswerOutput,
	CancelPlacementOutput,
	UpdateTaskOutput,
	GenerateWarmupTaskOutput,
	CancelWarmupGenerationOutput,
	LocalVerificationDecisionOutput,
} from "./protocol.ts";
import { defaultLocalVerifierSettings, mergeLocalVerifierSettings } from "./local-verifier.ts";
import {
	createVerificationGate,
	tempRootForDataDirectory,
	type PendingLocalVerification,
	type VerificationOwner,
} from "./verification-gate.ts";
import type { VerificationObservation } from "./verification-records.ts";
import {
	assertWarmupGenerationAllowed,
	buildWarmupGeneratorPrompt,
	parseGeneratedWarmupDraft,
} from "./warmup-generator.ts";
import {
	ERROR_TAXONOMY_BY_TAG,
	dismissScheduledReattemptById,
	isValidCalendarDate,
	isoToCalendarDate,
	normalizeErrorTaxonomyTags,
	resolveScheduledReattemptForTask,
	toScheduledReattemptViews,
	upsertScheduledReattempt,
	type ScheduledReattemptRecord,
} from "./postmortem.ts";
import { computeReadinessByTrack } from "./readiness.ts";
import { createPlacementCoach } from "./placement-coach.ts";
import {
	PLACEMENT_ANSWER_MAX_LENGTH,
	applyCheckToBracket,
	applyScoredAnswer,
	buildPlacementGraphContext,
	buildPlacementSummary,
	cancelAwaitingRun,
	computePlacementDisplayByTrack,
	createAwaitingRun,
	emptyPlacementStoreValue,
	nextProbeTier,
	reconcilePlacementStore,
	shouldCompleteRun,
	toPublicPlacementRun,
	upsertBranchPlacement,
	type AwaitingPlacementRun,
	type CompletedPlacementRun,
	type PlacementStoreValue,
	type PublicAwaitingPlacementRun,
	type StoredPlacementCheck,
} from "./placement.ts";
import { createSearchCoachService } from "./search-coach.ts";
import {
	VersionConflictError,
	createOlympiadStores,
	type LoadedOlympiadStores,
} from "./storage.ts";
import {
	MAX_IMPORTED_FILE_NAME_LENGTH,
	MAX_TASK_CITATION_LENGTH,
	TASK_ORIGIN_FORMATS,
	TASK_PROVENANCES,
	TASK_SOURCE_KINDS,
	TASK_STATUSES,
	createTaskRecord,
	filterPublicTasks,
	getRevealedSpoiler,
	isSourceKindAllowedForTier,
	isTaskOriginFormat,
	isTaskProvenance,
	isTaskSourceKind,
	isTaskStatus,
	normalizeDiagramAttachments,
	normalizeSpoilerVault,
	normalizeWorkspaceLinks,
	toPublicTaskView,
	unlockTaskSpoiler,
	updateTaskRecord,
	type StoredTaskRecord,
	type TaskDiagramAttachment,
	type TaskFilterCriteria,
	type TaskOriginFormat,
	type TaskSourceKind,
	type TaskSpoilerVault,
	type TaskSubpart,
	type TaskWorkspaceLinks,
} from "./tasks.ts";

export interface BackendClock {
	nowMs(): number;
}

export interface ActivateBackendOptions {
	readonly clock?: BackendClock;
	readonly coachTimeoutMs?: number;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const SPOILER_UNLOCK_TOKEN_TTL_MS = 5 * 60 * 1000;
const SPOILER_UNLOCK_WARNING =
	"Unlocking reveals the hidden reference solution and marking scheme and permanently marks this Task as solution-viewed. All future Attempts will record as re-attempt (after solution) rather than blind solo.";
const PARSER_MAX_TURNS = 4;
const PARSER_TIMEOUT_MS = 120_000;
const MAX_DRAFT_MUTATION_ATTEMPTS = 4;
const MAX_PRESOLVE_WRITE_ATTEMPTS = 4;
const MAX_HINT_COMMIT_ATTEMPTS = 4;
const MAX_FILTER_QUERY_LENGTH = 500;
const MAX_REQUEST_ID_LENGTH = 120;

interface PendingSpoilerUnlockToken {
	readonly taskId: string;
	readonly expectedRevision: number;
	readonly expiresAtMs: number;
}

interface AttemptChange<TExtra> {
	updated: AttemptRecord;
	extra: TExtra;
	reattempts?: ScheduledReattemptRecord[];
}

function requireInputObject(
	input: unknown,
	allowedKeys: readonly string[],
	operation: string,
): Record<string, unknown> {
	if (!isPlainObject(input)) {
		throw new Error(`Invalid input for "${operation}": expected an object.`);
	}
	const allowed = new Set(allowedKeys);
	for (const key of Object.keys(input)) {
		if (!allowed.has(key)) {
			throw new Error(`Invalid input for "${operation}": unexpected field "${key}".`);
		}
	}
	return input;
}

function requireRevisionField(
	record: Record<string, unknown>,
	fieldName: string,
	operation: string,
): number {
	const value = record[fieldName];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must be a non-negative integer.`);
	}
	return value;
}

function requireExpectedRevision(record: Record<string, unknown>, operation: string): number {
	return requireRevisionField(record, "expectedRevision", operation);
}

function parseAttemptWork(record: Record<string, unknown>, operation: string) {
	const { ioiDraft, scratchpad, notes, subpartAnswers } = record;
	if (ioiDraft !== undefined && !isIoiDraft(ioiDraft)) {
		throw new Error(`Invalid input for "${operation}": invalid ioiDraft.`);
	}
	if (scratchpad !== undefined && typeof scratchpad !== "string") {
		throw new Error(`Invalid input for "${operation}": scratchpad must be a string.`);
	}
	if (notes !== undefined && typeof notes !== "string") {
		throw new Error(`Invalid input for "${operation}": notes must be a string.`);
	}
	if (subpartAnswers !== undefined && !Array.isArray(subpartAnswers)) {
		throw new Error(`Invalid input for "${operation}": subpartAnswers must be an array.`);
	}
	return { ioiDraft, scratchpad, notes, subpartAnswers: subpartAnswers as SubpartAnswerPatch[] | undefined };
}

function findAttemptAndTask(current: LoadedOlympiadStores, attemptId: string) {
	const attempt = current.attempts.value.find((entry) => entry.id === attemptId);
	if (!attempt) throw new Error(`Attempt "${attemptId}" not found.`);
	const task = current.tasks.value.find((entry) => entry.id === attempt.taskId);
	if (!task) throw new Error(`Task "${attempt.taskId}" not found for attempt "${attemptId}".`);
	return { attempt, task };
}

function parseErrorTags(value: unknown, trackId: TrackId) {
	const tags = normalizeErrorTaxonomyTags(value);
	for (const tag of tags) {
		if (!ERROR_TAXONOMY_BY_TAG[tag].tracks.includes(trackId)) {
			throw new Error(`Error tag "${tag}" does not apply to ${trackId}.`);
		}
	}
	return tags;
}

function parseReattemptDate(record: Record<string, unknown>, now: string) {
	if (!isValidCalendarDate(record.dueDate) || record.dueDate <= isoToCalendarDate(now)) {
		throw new Error("Choose a future re-attempt date in YYYY-MM-DD format.");
	}
	if (record.reason !== undefined && typeof record.reason !== "string") {
		throw new Error("Re-attempt reason must be a string.");
	}
	return { dueDate: record.dueDate, reason: record.reason };
}

function requireTrackId(value: unknown, operation: string, fieldName = "trackId"): TrackId {
	if (!isTrackId(value)) {
		throw new Error(
			`Invalid input for "${operation}": ${fieldName} must be one of ${TRACK_IDS.join(", ")}.`,
		);
	}
	return value;
}

function requireTierId(value: unknown, operation: string, fieldName = "tier"): TierId {
	if (!isTierId(value)) {
		throw new Error(
			`Invalid input for "${operation}": ${fieldName} must be one of ${TIER_IDS.join(", ")}.`,
		);
	}
	return value;
}

function requireNonEmptyId(value: unknown, fieldName: string, operation: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must be a non-empty string.`);
	}
	return value;
}

function requireNodeId(value: unknown, operation: string): string {
	return requireNonEmptyId(value, "nodeId", operation);
}

function requireTaskSourceKind(value: unknown, operation: string): TaskSourceKind {
	if (!isTaskSourceKind(value)) {
		throw new Error(
			`Invalid input for "${operation}": sourceKind must be one of ${TASK_SOURCE_KINDS.join(", ")}.`,
		);
	}
	return value;
}

function requireTaskOriginFormat(value: unknown, operation: string): TaskOriginFormat {
	if (!isTaskOriginFormat(value)) {
		throw new Error(
			`Invalid input for "${operation}": originFormat must be one of ${TASK_ORIGIN_FORMATS.join(", ")}.`,
		);
	}
	return value;
}

function parseOptionalStringArray(
	value: unknown,
	fieldName: string,
	operation: string,
): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must be an array of strings.`);
	}
	return value;
}

function parseOptionalTrimmedBoundedString(
	value: unknown,
	fieldName: string,
	maxLength: number,
	operation: string,
	rejectControlChars = false,
): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must be a string.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > maxLength) {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must be 1-${maxLength} characters.`);
	}
	if (rejectControlChars && CONTROL_CHAR_PATTERN.test(trimmed)) {
		throw new Error(`Invalid input for "${operation}": ${fieldName} must not contain control characters.`);
	}
	return trimmed;
}

function parseOptionalCarrySpoiler(
	value: unknown,
	operation: string,
): { referenceSolution: boolean; markingScheme: boolean } | undefined {
	if (value === undefined) return undefined;
	const record = requireInputObject(value, ["referenceSolution", "markingScheme"], `${operation}.carrySpoiler`);
	const ref = record.referenceSolution;
	const scheme = record.markingScheme;
	if (ref !== undefined && typeof ref !== "boolean") {
		throw new Error(`Invalid input for "${operation}": carrySpoiler.referenceSolution must be a boolean.`);
	}
	if (scheme !== undefined && typeof scheme !== "boolean") {
		throw new Error(`Invalid input for "${operation}": carrySpoiler.markingScheme must be a boolean.`);
	}
	return {
		referenceSolution: ref ?? true,
		markingScheme: scheme ?? true,
	};
}

function mergeDraftSpoilerVault(
	explicitVault: TaskSpoilerVault | null | undefined,
	sourceVault: TaskSpoilerVault | undefined,
	carry: { referenceSolution: boolean; markingScheme: boolean },
): TaskSpoilerVault | undefined {
	if (explicitVault === null) return undefined;
	const referenceSolution =
		explicitVault?.referenceSolution ??
		(carry.referenceSolution ? sourceVault?.referenceSolution : undefined);
	const markingScheme =
		explicitVault?.markingScheme ??
		(carry.markingScheme ? sourceVault?.markingScheme : undefined);
	if (referenceSolution === undefined && markingScheme === undefined) {
		return undefined;
	}
	return {
		...(referenceSolution !== undefined ? { referenceSolution } : {}),
		...(markingScheme !== undefined ? { markingScheme } : {}),
	};
}

function normalizeParserError(message: string | undefined, fallback: string): string {
	const trimmed = (message ?? "").trim();
	const effective = trimmed.length > 0 ? trimmed : fallback;
	return effective.length > MAX_PARSER_ERROR_LENGTH
		? `${effective.slice(0, MAX_PARSER_ERROR_LENGTH - 3)}...`
		: effective;
}

function defaultWorkerErrorMessage(status: "failed" | "cancelled" | "interrupted"): string {
	switch (status) {
		case "cancelled":
			return "Parser worker run was cancelled.";
		case "interrupted":
			return "Parser worker was interrupted before completing.";
		default:
			return "Parser worker failed to parse the imported statement.";
	}
}

function snapshotToWorkerOutcome(snapshot: PluginTaskSnapshot): PluginTaskOutcome {
	if (snapshot.status === "succeeded") {
		return { id: snapshot.id, status: "succeeded", result: snapshot.result };
	}
	const terminalStatus =
		snapshot.status === "cancelled" || snapshot.status === "interrupted"
			? snapshot.status
			: "failed";
	return {
		id: snapshot.id,
		status: terminalStatus,
		error: snapshot.error ?? {
			code:
				terminalStatus === "cancelled"
					? "cancelled"
					: terminalStatus === "interrupted"
						? "interrupted"
						: "run_error",
			message: defaultWorkerErrorMessage(terminalStatus),
		},
	};
}

function applyWorkerOutcomeToDraft(
	draft: StoredParserDraftRecord,
	outcome: PluginTaskOutcome,
	syllabi: SyllabiByTrack,
	nowIso: string,
): StoredParserDraftRecord {
	if (outcome.status === "succeeded") {
		const workerInput = buildParserWorkerInput({
			draftId: draft.id,
			preferredTrackId: draft.preferredTrackId,
			sourceKind: draft.sourceKind,
			originFormat: draft.originFormat,
			...(draft.importedFileName !== undefined ? { importedFileName: draft.importedFileName } : {}),
			...(draft.preferredTier !== undefined ? { preferredTier: draft.preferredTier } : {}),
			syllabi,
			rawStatementMarkdown: draft.rawStatementMarkdown,
		});
		try {
			const proposal = normalizeParsedProposal(outcome.result, workerInput);
			const next: StoredParserDraftRecord = {
				...draft,
				workerTaskId: outcome.id,
				status: "ready",
				proposal,
				updatedAt: nowIso,
			};
			delete next.error;
			return next;
		} catch (error) {
			const next: StoredParserDraftRecord = {
				...draft,
				workerTaskId: outcome.id,
				status: "failed",
				error: normalizeParserError(
					error instanceof Error ? error.message : String(error),
					"Parser output failed proposal validation.",
				),
				updatedAt: nowIso,
			};
			delete next.proposal;
			return next;
		}
	}

	const next: StoredParserDraftRecord = {
		...draft,
		workerTaskId: outcome.id,
		status: outcome.status,
		error: normalizeParserError(outcome.error?.message, defaultWorkerErrorMessage(outcome.status)),
		updatedAt: nowIso,
	};
	return next;
}

export function activate(
	ctx: PluginBackendContext,
	options?: ActivateBackendOptions,
): () => void {
	const nowMs = (): number => options?.clock?.nowMs() ?? Date.now();
	const nowIso = (): string => new Date(nowMs()).toISOString();

	const storage = createOlympiadStores(ctx.dataDirectory);
	const stores = { ...storage, loadAll: loadCurrent };
	try {
		stores.seedMissingStoresSafely();
	} catch {
		// Surface store integrity or path errors on RPC read/write without crashing activation.
	}

	let disposed = false;
	const unlockTokens = new Map<string, PendingSpoilerUnlockToken>();
	const activeDraftWatchers = new Map<string, () => void>();
	const inFlightDraftStarts = new Map<string, Promise<StartParserDraftOutput>>();
	const localRuns = new Map<string, { requestId: string; controller: AbortController }>();
	const inFlightHints = new Set<string>();
	const inFlightCritiques = new Set<string>();
	const contestGrades = new Map<string, Promise<ContestOutput>>();
	const inFlightPlacement = new Set<string>();
	const unregisters: Array<() => void> = [];

	const hasWorkers =
		typeof ctx.workers?.register === "function" && typeof ctx.workers?.list === "function";

	function assertActive(): void {
		if (disposed || ctx.signal.aborted) {
			throw new Error("Olympiad Studio backend is not active.");
		}
	}

	let pendingLocalVerification: PendingLocalVerification | null = null;
	const warmupObservations = new Map<string, VerificationObservation[]>();
	let activeWarmupGenerationId: string | null = null;
	let activeWarmupController: AbortController | null = null;

	const verificationGate = createVerificationGate({
		readSettings: () => normalizeStoredSettings(stores.loadAll().settings.value),
		tempRoot: tempRootForDataDirectory(ctx.dataDirectory),
		nowIso,
		publishPending: (pending) => {
			pendingLocalVerification = pending;
			emitChanged({ kind: "verification" });
		},
		persistObservation: (owner, observation) => {
			persistVerificationObservation(owner, observation);
		},
	});

	const searchCoach = createSearchCoachService({
		ctx,
		stores,
		nowIso,
		assertActive,
		verificationGate,
		...(options?.coachTimeoutMs !== undefined ? { timeoutMs: options.coachTimeoutMs } : {}),
	});

	const placementCoach = createPlacementCoach({
		async resolveCoachModel() {
			const catalog = await ctx.inference.catalog();
			const current = stores.loadAll();
			return requireResolvedModelForRole("coach", current.settings.value, catalog);
		},
		complete: (request) => ctx.inference.complete(request),
		agents: ctx.agents,
		...(options?.coachTimeoutMs !== undefined ? { timeoutMs: options.coachTimeoutMs } : {}),
	});

	function cleanupPresolveForTaskIfPresent(taskId: string): void {
		for (let attempt = 0; attempt < MAX_PRESOLVE_WRITE_ATTEMPTS; attempt++) {
			const envelope = stores.presolves.read();
			if (!envelope || !envelope.value.some((record) => record.taskId === taskId)) {
				return;
			}
			try {
				stores.presolves.write(envelope.revision, removePresolveForTask(envelope.value, taskId));
				return;
			} catch (error) {
				if (error instanceof VersionConflictError && attempt < MAX_PRESOLVE_WRITE_ATTEMPTS - 1) {
					continue;
				}
				throw error;
			}
		}
	}

	function emitChanged(notification: StudioChangedNotification): void {
		if (!disposed && !ctx.signal.aborted) {
			ctx.events.emit("changed", notification);
		}
	}

	function persistVerificationObservation(
		owner: VerificationOwner,
		observation: VerificationObservation,
	): void {
		if (owner.kind === "warmup") {
			const existing = warmupObservations.get(owner.generationId) ?? [];
			warmupObservations.set(owner.generationId, [...existing, observation]);
			return;
		}
		for (let attempt = 0; attempt < 4; attempt++) {
			assertActive();
			const current = stores.loadAll();
			const target = current.attempts.value.find((entry) => entry.id === owner.attemptId);
			if (!target) return;
			const updated = recordAttemptVerificationObservation(target, observation, nowIso());
			const next = current.attempts.value.map((entry) => (entry.id === owner.attemptId ? updated : entry));
			try {
				stores.attempts.write(current.attempts.revision, next);
				emitChanged({
					kind: "attempts",
					trackId: target.trackId,
					taskId: target.taskId,
					attemptId: target.id,
				});
				return;
			} catch (error) {
				if (error instanceof VersionConflictError && attempt < 3) continue;
				throw error;
			}
		}
	}

	function pruneExpiredUnlockTokens(currentNowMs: number): void {
		for (const [token, entry] of unlockTokens) {
			if (entry.expiresAtMs <= currentNowMs) {
				unlockTokens.delete(token);
			}
		}
	}

	function deleteUnlockTokensForTask(taskId: string): void {
		for (const [token, entry] of unlockTokens) {
			if (entry.taskId === taskId) {
				unlockTokens.delete(token);
			}
		}
	}

	function closeContest(
		current: LoadedOlympiadStores,
		contestId: string,
		status: "submitted" | "expired" | "aborted",
		endedAt: string,
	): void {
		const attempts = finishContest(current.attempts.value, contestId, status, endedAt);
		const members = contestMembers(attempts, contestId);
		const end = members[0]!.contest!;
		let reminders = current.reattempts.value;
		if (end.status === "expired" || end.status === "submitted") {
			for (const attempt of members) {
				if (reminders.some(r => r.taskId === attempt.taskId && r.status === "scheduled" && r.dueDate <= isoToCalendarDate(end.endedAt))) {
					reminders = resolveScheduledReattemptForTask(reminders, {
						taskId: attempt.taskId, status: "completed", resolvedAt: end.endedAt, resolvedByAttemptId: attempt.id,
					}).records;
				}
			}
		}
		writeAttempts(current, attempts, reminders === current.reattempts.value ? undefined : reminders);
		for (const attempt of members) localRuns.get(attempt.id)?.controller.abort();
		emitChanged({ kind: "attempts", trackId: members[0]!.trackId });
	}

	function loadCurrent(): LoadedOlympiadStores {
		const current = storage.loadAll();
		const active = current.attempts.value.find(a => a.contest?.status === "active");
		if (!active?.contest || nowMs() < contestDeadlineMs(active)) return current;
		closeContest(current, active.contest.id, "expired", new Date(contestDeadlineMs(active)).toISOString());
		return storage.loadAll();
	}

	function requireContestFocus(attempt: AttemptRecord): void {
		const entry = attempt.contest;
		if (!entry) return;
		if (entry.status !== "active") throw new Error("Contest work is frozen.");
		if (!entry.selectedAt) throw new Error("Switch to this contest task before editing it.");
	}

	function requireNoActiveContest(current: LoadedOlympiadStores): void {
		if (current.attempts.value.some(a => a.contest?.status === "active")) {
			throw new Error("Finish the active mock contest first.");
		}
	}

	function buildState(serverNowIso = nowIso()): StudioState {
		assertActive();
		const { settings, syllabus, tasks, attempts, drafts, reattempts, placement, recoveryNotices } =
			stores.loadAll();
		const graph = ctx.learning.graph();
		const coverage = computeGraphCoverageByTrack(syllabus.value, graph);
		const readiness = computeReadinessByTrack(syllabus.value, tasks.value, attempts.value);
		const activeReattempts = toScheduledReattemptViews(reattempts.value, tasks.value, serverNowIso);
		const reconciledPlacement = reconcilePlacementStore(placement.value, syllabus.value);
		const publicTasks = tasks.value.map((task) => toPublicTaskView(task, attempts.value));
		const activePlacementRuns: Partial<Record<TrackId, PublicAwaitingPlacementRun>> = {};
		for (const trackId of TRACK_IDS) {
			const run = reconciledPlacement.activeRuns[trackId];
			if (!run) continue;
			const branch = findSyllabusNode(syllabus.value[trackId], run.branchNodeId);
			const publicRun = toPublicPlacementRun(run, branch?.title ?? run.branchNodeId);
			if (publicRun.status === "awaiting_answer") {
				activePlacementRuns[trackId] = publicRun;
			}
		}
		return {
			tracks: TRACK_IDS.map((id) => TRACK_PROFILES[id]),
			tiers: TIER_IDS.map((id) => TIER_DEFINITIONS[id]),
			settings: normalizeStoredSettings(settings.value),
			syllabi: syllabus.value,
			coverage,
			readiness,
			tasks: publicTasks,
			attempts: attempts.value,
			drafts: drafts.value
				.filter((draft) => draft.status !== "committed" && draft.status !== "discarded")
				.map((draft) => toPublicParserDraftView(draft)),
			reattempts: activeReattempts,
			placements: reconciledPlacement.placements,
			placementDisplay: computePlacementDisplayByTrack(syllabus.value, reconciledPlacement.placements),
			activePlacementRuns,
			pendingLocalVerification,
			activeWarmupGenerationId,
			ledgers: {
				tasksCount: tasks.value.length,
				attemptsCount: attempts.value.length,
			},
			revisions: {
				syllabus: syllabus.revision,
				settings: settings.revision,
				tasks: tasks.revision,
				attempts: attempts.revision,
				drafts: drafts.revision,
				reattempts: reattempts.revision,
				placement: placement.revision,
			},
			recoveryNotices,
			serverNow: serverNowIso,
		};
	}

	function writeAttempts(
		current: LoadedOlympiadStores,
		attempts: AttemptRecord[],
		reattempts?: ScheduledReattemptRecord[],
	): void {
		const schedule = reattempts && stores.reattempts.write(current.reattempts.revision, reattempts);
		try {
			stores.attempts.write(current.attempts.revision, attempts);
		} catch (error) {
			if (schedule) stores.reattempts.write(schedule.revision, current.reattempts.value);
			throw error;
		}
	}

	function mutateAttempt(
		attemptId: string,
		expectedRevision: number,
		transform: (params: {
			current: LoadedOlympiadStores;
			attempt: AttemptRecord;
			task: StoredTaskRecord;
			nowMs: number;
			nowIso: string;
		}) => AttemptRecord,
	): AttemptMutationOutput;
	function mutateAttempt<TExtra extends object>(
		attemptId: string,
		expectedRevision: number,
		transform: (params: {
			current: LoadedOlympiadStores;
			attempt: AttemptRecord;
			task: StoredTaskRecord;
			nowMs: number;
			nowIso: string;
		}) => AttemptChange<TExtra>,
	): AttemptMutationOutput & TExtra;
	function mutateAttempt<TExtra extends object>(
		attemptId: string,
		expectedRevision: number,
		transform: (params: {
			current: LoadedOlympiadStores;
			attempt: AttemptRecord;
			task: StoredTaskRecord;
			nowMs: number;
			nowIso: string;
		}) => AttemptRecord | AttemptChange<TExtra>,
	): AttemptMutationOutput | (AttemptMutationOutput & TExtra) {
		const current = stores.loadAll();
		if (current.attempts.revision !== expectedRevision) {
			throw new VersionConflictError(
				"attempts.json",
				expectedRevision,
				current.attempts.revision,
			);
		}
		const { attempt, task } = findAttemptAndTask(current, attemptId);

		if (isAttemptSolvingStage(attempt.stage)) requireContestFocus(attempt);
		const currentNowMs = nowMs();
		const currentNowIso = new Date(currentNowMs).toISOString();
		const result = transform({
			current,
			attempt,
			task,
			nowMs: currentNowMs,
			nowIso: currentNowIso,
		});
		const updated = "updated" in result ? result.updated : result;
		const nextAttempts = current.attempts.value.map((entry) =>
			entry.id === attemptId ? updated : entry,
		);
		writeAttempts(current, nextAttempts, "updated" in result ? result.reattempts : undefined);
		emitChanged({
			kind: "attempts",
			trackId: task.trackId,
			taskId: task.id,
			attemptId: updated.id,
		});
		const state = buildState(currentNowIso);
		const output: AttemptMutationOutput = {
			state,
			attempt: updated,
			task: toPublicTaskView(task, nextAttempts),
			timerSnapshot: computeAttemptTimerSnapshot(updated, currentNowMs),
			serverNow: currentNowIso,
		};
		return "updated" in result ? { ...output, ...result.extra } : output;
	}

	function persistSyllabusMutation(
		trackId: TrackId,
		expectedRevision: number,
		transform: (current: LoadedOlympiadStores) => SyllabiByTrack,
	): StudioState {
		const current = stores.loadAll();
		const next = transform(current);
		stores.syllabus.write(expectedRevision, next);
		emitChanged({ kind: "syllabus", trackId });
		return buildState();
	}

	function cancelDraftWorker(draft: StoredParserDraftRecord): void {
		activeDraftWatchers.get(draft.id)?.();
		if (hasWorkers && draft.workerTaskId && typeof ctx.workers.cancel === "function") {
			try {
				ctx.workers.cancel(draft.workerTaskId);
			} catch {
			}
		}
	}

	function mutateDraftInPlace(
		draftId: string,
		transform: (draft: StoredParserDraftRecord) => StoredParserDraftRecord | null,
	): void {
		if (disposed || ctx.signal.aborted) return;
		for (let attempt = 0; attempt < MAX_DRAFT_MUTATION_ATTEMPTS; attempt++) {
			try {
				const envelope = stores.drafts.read();
				if (!envelope) return;
				const index = envelope.value.findIndex((entry) => entry.id === draftId);
				if (index === -1) return;
				const currentDraft = envelope.value[index];
				if (!currentDraft) return;
				const updated = transform(currentDraft);
				if (!updated) return;
				const nextList = envelope.value.map((entry, idx) => (idx === index ? updated : entry));
				stores.drafts.write(envelope.revision, nextList);
				emitChanged({ kind: "drafts", draftId });
				return;
			} catch (error) {
				if (error instanceof VersionConflictError && attempt < MAX_DRAFT_MUTATION_ATTEMPTS - 1) {
					continue;
				}
				return;
			}
		}
	}

	function watchDraft(draftId: string, workerTaskId: string): void {
		if (!hasWorkers || disposed || ctx.signal.aborted) return;
		if (activeDraftWatchers.has(draftId)) return;

		const watchController = new AbortController();
		const onContextAbort = (): void => {
			if (!watchController.signal.aborted) {
				watchController.abort();
			}
		};
		ctx.signal.addEventListener("abort", onContextAbort, { once: true });

		let unsubscribe: (() => void) | undefined;
		const cleanupWatcher = (): void => {
			if (activeDraftWatchers.get(draftId) === cleanupWatcher) {
				activeDraftWatchers.delete(draftId);
			}
			ctx.signal.removeEventListener("abort", onContextAbort);
			if (!watchController.signal.aborted) {
				watchController.abort();
			}
			if (unsubscribe) {
				const fn = unsubscribe;
				unsubscribe = undefined;
				try {
					fn();
				} catch {
				}
			}
		};
		activeDraftWatchers.set(draftId, cleanupWatcher);

		if (typeof ctx.workers.subscribe === "function") {
			try {
				unsubscribe = ctx.workers.subscribe(workerTaskId, (snapshot) => {
					if (disposed || ctx.signal.aborted || watchController.signal.aborted) return;
					if (snapshot.status === "queued" || snapshot.status === "running") {
						const liveStatus = snapshot.status;
						mutateDraftInPlace(draftId, (draft) => {
							if (draft.status !== "queued" && draft.status !== "running") return null;
							if (draft.status === liveStatus && draft.workerTaskId === snapshot.id) {
								return null;
							}
							return {
								...draft,
								workerTaskId: snapshot.id,
								status: liveStatus,
								updatedAt: nowIso(),
							};
						});
					}
				});
			} catch {
			}
		}

		if (typeof ctx.workers.wait === "function") {
			try {
				const waitPromise = ctx.workers.wait(workerTaskId, watchController.signal);
				void waitPromise
					.then((outcome) => {
						if (disposed || ctx.signal.aborted || watchController.signal.aborted) return;
						const currentNowIso = nowIso();
						const syllabi = stores.syllabus.read()?.value ?? stores.loadAll().syllabus.value;
						mutateDraftInPlace(draftId, (draft) => {
							if (draft.status !== "queued" && draft.status !== "running") return null;
							return applyWorkerOutcomeToDraft(draft, outcome, syllabi, currentNowIso);
						});
					})
					.catch((error) => {
						if (disposed || ctx.signal.aborted || watchController.signal.aborted) return;
						const currentNowIso = nowIso();
						mutateDraftInPlace(draftId, (draft) => {
							if (draft.status !== "queued" && draft.status !== "running") return null;
							return {
								...draft,
								status: "failed",
								error: normalizeParserError(
									error instanceof Error ? error.message : String(error),
									"Parser worker failed unexpectedly.",
								),
								updatedAt: currentNowIso,
							};
						});
					})
					.finally(() => {
						cleanupWatcher();
					});
			} catch {
				cleanupWatcher();
			}
		} else {
			cleanupWatcher();
		}
	}

	function reconcileDrafts(): void {
		if (!hasWorkers || disposed || ctx.signal.aborted) return;
		try {
			const envelope = stores.drafts.read();
			if (!envelope || envelope.value.length === 0) return;

			const hasUnfinished = envelope.value.some(
				(draft) => draft.status === "queued" || draft.status === "running",
			);
			if (!hasUnfinished) return;

			const workerTasks = ctx.workers
				.list()
				.filter((task) => task.definitionId === PARSER_WORKER_ID);
			const byTaskId = new Map<string, PluginTaskSnapshot>();
			const byRequestId = new Map<string, PluginTaskSnapshot>();
			for (const task of workerTasks) {
				byTaskId.set(task.id, task);
				byRequestId.set(task.requestId, task);
			}

			let syllabi: SyllabiByTrack | undefined;
			const getSyllabi = (): SyllabiByTrack => {
				if (!syllabi) {
					syllabi = stores.syllabus.read()?.value ?? stores.loadAll().syllabus.value;
				}
				return syllabi;
			};

			const currentNowIso = nowIso();
			let changed = false;
			const toWatch: Array<{ draftId: string; workerTaskId: string }> = [];

			const reconciled = envelope.value.map((draft) => {
				if (draft.status !== "queued" && draft.status !== "running") {
					return draft;
				}

				const matched =
					(draft.workerTaskId ? byTaskId.get(draft.workerTaskId) : undefined) ??
					byRequestId.get(draft.requestId);

				if (!matched) {
					changed = true;
					return {
						...draft,
						status: "interrupted" as const,
						error: "Parser worker task was not found after restart. Review manually or start a new parser run.",
						updatedAt: currentNowIso,
					};
				}

				if (matched.status === "queued" || matched.status === "running") {
					toWatch.push({ draftId: draft.id, workerTaskId: matched.id });
					if (draft.status !== matched.status || draft.workerTaskId !== matched.id) {
						changed = true;
						return {
							...draft,
							workerTaskId: matched.id,
							status: matched.status,
							updatedAt: currentNowIso,
						};
					}
					return draft;
				}

				changed = true;
				return applyWorkerOutcomeToDraft(
					draft,
					snapshotToWorkerOutcome(matched),
					getSyllabi(),
					currentNowIso,
				);
			});

			if (changed) {
				stores.drafts.write(envelope.revision, reconciled);
			}
			for (const entry of toWatch) {
				watchDraft(entry.draftId, entry.workerTaskId);
			}
		} catch {
			// Corrupt drafts.json or worker listing errors surface on RPC calls without crashing activation.
		}
	}

	if (hasWorkers) {
		unregisters.push(ctx.workers.register(createParserWorkerDefinition()));
		reconcileDrafts();
	}

	unregisters.push(
		ctx.handle("get-state", (input): StudioState => {
			assertActive();
			if (input !== undefined && input !== null) {
				requireInputObject(input, [], "get-state");
			}
			return buildState();
		}),
	);

	unregisters.push(
		ctx.handle("add-node", (input): AddNodeOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "parentId", "title", "tier", "soloMinutes", "notes", "keywords", "expectedRevision"],
				"add-node",
			);
			const trackId = requireTrackId(record.trackId, "add-node");
			if (!Object.hasOwn(record, "parentId")) {
				throw new Error('Invalid input for "add-node": parentId must be null or a node ID.');
			}
			const rawParentId = record.parentId;
			let parentId: string | null;
			if (rawParentId === null) {
				parentId = null;
			} else if (typeof rawParentId === "string" && rawParentId.trim().length > 0) {
				parentId = rawParentId;
			} else {
				throw new Error('Invalid input for "add-node": parentId must be null or a non-empty string.');
			}
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "add-node": title must be a string.');
			}
			const title = record.title;
			const tier = requireTierId(record.tier, "add-node");
			const soloMinutesInput = record.soloMinutes;
			if (soloMinutesInput !== undefined && !isValidNodeSoloMinutes(soloMinutesInput)) {
				throw new Error(`Invalid input for "add-node": ${formatNodeSoloMinutesError()}`);
			}
			const notes = record.notes;
			if (notes !== undefined && typeof notes !== "string") {
				throw new Error('Invalid input for "add-node": notes must be a string.');
			}
			const keywords = parseOptionalStringArray(record.keywords, "keywords", "add-node");
			const expectedRevision = requireExpectedRevision(record, "add-node");

			const nodeId = `node_${randomUUID()}`;
			const state = persistSyllabusMutation(trackId, expectedRevision, (current) => {
				const soloMinutes = soloMinutesInput ?? current.settings.value.tierSoloMinutes[tier];
				return addSyllabusNode(current.syllabus.value, {
					trackId,
					parentId,
					id: nodeId,
					title,
					tier,
					soloMinutes,
					...(notes !== undefined ? { notes } : {}),
					...(keywords !== undefined ? { keywords } : {}),
				});
			});
			return { state, nodeId };
		}),
	);

	unregisters.push(
		ctx.handle("rename-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "title", "expectedRevision"],
				"rename-node",
			);
			const trackId = requireTrackId(record.trackId, "rename-node");
			const nodeId = requireNodeId(record.nodeId, "rename-node");
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "rename-node": title must be a string.');
			}
			const title = record.title;
			const expectedRevision = requireExpectedRevision(record, "rename-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				renameSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					title,
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("reorder-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "direction", "expectedRevision"],
				"reorder-node",
			);
			const trackId = requireTrackId(record.trackId, "reorder-node");
			const nodeId = requireNodeId(record.nodeId, "reorder-node");
			const direction = record.direction;
			if (direction !== -1 && direction !== 1) {
				throw new Error('Invalid input for "reorder-node": direction must be -1 or 1.');
			}
			const expectedRevision = requireExpectedRevision(record, "reorder-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				reorderSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					direction,
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("annotate-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "notes", "tier", "soloMinutes", "keywords", "expectedRevision"],
				"annotate-node",
			);
			const trackId = requireTrackId(record.trackId, "annotate-node");
			const nodeId = requireNodeId(record.nodeId, "annotate-node");
			if (typeof record.notes !== "string") {
				throw new Error('Invalid input for "annotate-node": notes must be a string.');
			}
			const notes = record.notes;
			const tier = record.tier !== undefined ? requireTierId(record.tier, "annotate-node") : undefined;
			const soloMinutes = record.soloMinutes;
			if (soloMinutes !== undefined && !isValidNodeSoloMinutes(soloMinutes)) {
				throw new Error(`Invalid input for "annotate-node": ${formatNodeSoloMinutesError()}`);
			}
			const keywords = parseOptionalStringArray(record.keywords, "keywords", "annotate-node");
			const expectedRevision = requireExpectedRevision(record, "annotate-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				annotateSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					notes,
					...(tier !== undefined ? { tier } : {}),
					...(soloMinutes !== undefined ? { soloMinutes } : {}),
					...(keywords !== undefined ? { keywords } : {}),
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("save-settings", async (input): Promise<StateMutationOutput> => {
			assertActive();
			const record = requireInputObject(
				input,
				["defaultTrack", "tierSoloMinutes", "modelOverrides", "localVerifier", "expectedRevision"],
				"save-settings",
			);
			const expectedRevision = requireExpectedRevision(record, "save-settings");

			let defaultTrack: TrackId | undefined;
			if (record.defaultTrack !== undefined) {
				if (!isTrackId(record.defaultTrack)) {
					throw new Error(
						`Invalid default Track "${String(record.defaultTrack)}". Expected one of: ${TRACK_IDS.join(", ")}.`,
					);
				}
				defaultTrack = record.defaultTrack;
			}

			const budgetPatch: Partial<Record<TierId, number>> = {};
			let hasBudgetUpdate = false;
			if (record.tierSoloMinutes !== undefined) {
				if (!isPlainObject(record.tierSoloMinutes)) {
					throw new Error('Invalid input for "save-settings": tierSoloMinutes must be an object.');
				}
				for (const [key, rawValue] of Object.entries(record.tierSoloMinutes)) {
					if (!isTierId(key)) {
						throw new Error(
							`Invalid Tier "${key}" in tierSoloMinutes. Expected one of: ${TIER_IDS.join(", ")}.`,
						);
					}
					if (rawValue === undefined) continue;
					if (!isValidSoloMinutesForTier(key, rawValue)) {
						throw new Error(formatTierSoloBudgetError(key));
					}
					budgetPatch[key] = rawValue;
					hasBudgetUpdate = true;
				}
			}

			const overridePatch: Partial<OlympiadModelOverrides> = {};
			let hasModelOverrideUpdate = false;
			const rolesRequiringCatalogValidation: OlympiadModelRole[] = [];
			if (record.modelOverrides !== undefined) {
				if (!isPlainObject(record.modelOverrides)) {
					throw new Error('Invalid input for "save-settings": modelOverrides must be an object.');
				}
				for (const [key, rawPin] of Object.entries(record.modelOverrides)) {
					if (!isOlympiadModelRole(key)) {
						throw new Error(
							`Invalid Olympiad model role "${key}" in modelOverrides. Expected one of: ${OLYMPIAD_MODEL_ROLES.join(", ")}.`,
						);
					}
					if (rawPin === undefined) continue;
					hasModelOverrideUpdate = true;
					if (rawPin === null) {
						overridePatch[key] = null;
					} else {
						const normalizedSingle = normalizeModelOverrides({
							[key]: rawPin,
						} as Partial<OlympiadModelOverrides>);
						overridePatch[key] = normalizedSingle[key];
						rolesRequiringCatalogValidation.push(key);
					}
				}
			}

			const hasLocalVerifierUpdate = record.localVerifier !== undefined;
			if (defaultTrack === undefined && !hasBudgetUpdate && !hasModelOverrideUpdate && !hasLocalVerifierUpdate) {
				throw new Error(
					'Invalid input for "save-settings": provide defaultTrack, tierSoloMinutes, modelOverrides, or localVerifier.',
				);
			}

			const buildCandidateSettings = (existing: OlympiadSettings): OlympiadSettings => {
				const current = normalizeStoredSettings(existing);
				const mergedOverrides: OlympiadModelOverrides = {
					...normalizeModelOverrides(current.modelOverrides),
					...overridePatch,
				};
				const candidate: OlympiadSettings = {
					defaultTrack: defaultTrack ?? current.defaultTrack,
					tierSoloMinutes: {
						...current.tierSoloMinutes,
						...budgetPatch,
					},
					modelOverrides: mergedOverrides,
					localVerifier:
						record.localVerifier === undefined
							? (current.localVerifier ?? defaultLocalVerifierSettings())
							: mergeLocalVerifierSettings(
									current.localVerifier ?? defaultLocalVerifierSettings(),
									record.localVerifier,
								),
				};
				if (!isValidSettings(candidate) || candidate.localVerifier === undefined) {
					throw new Error("Updated Olympiad Studio settings failed validation.");
				}
				return candidate;
			};

			if (rolesRequiringCatalogValidation.length > 0) {
				const catalog = await ctx.inference.catalog();
				assertActive();
				const current = stores.loadAll();
				const nextSettings = buildCandidateSettings(current.settings.value);
				for (const role of rolesRequiringCatalogValidation) {
					requireResolvedModelForRole(role, nextSettings, catalog);
				}
				stores.settings.write(expectedRevision, nextSettings);
			} else {
				const current = stores.loadAll();
				const nextSettings = buildCandidateSettings(current.settings.value);
				stores.settings.write(expectedRevision, nextSettings);
			}

			emitChanged({ kind: "settings" });
			return { state: buildState() };
		}),
	);

	unregisters.push(
		ctx.handle("get-model-routing", async (input): Promise<ModelRoutingStateOutput> => {
			assertActive();
			if (input !== undefined && input !== null) {
				requireInputObject(input, [], "get-model-routing");
			}
			const catalog = await ctx.inference.catalog();
			assertActive();
			const current = stores.loadAll();
			const overrides = normalizeModelOverrides(current.settings.value.modelOverrides);
			const resolved = resolveAllModelRoles({ modelOverrides: overrides }, catalog);

			const projectSlot = (slotName: HostModelSlotName): ModelRoutingSlotSummary | null => {
				const slot = catalog.slots?.[slotName] ?? null;
				if (!slot || !slot.model || !slot.model.provider || !slot.model.id) return null;
				return {
					provider: slot.model.provider,
					id: slot.model.id,
					...(slot.thinkingLevel !== undefined
						? { thinkingLevel: slot.thinkingLevel as OlympiadThinkingLevel }
						: {}),
				};
			};

			const slots: Record<HostModelSlotName, ModelRoutingSlotSummary | null> = {
				strong: projectSlot("strong"),
				cheap: projectSlot("cheap"),
				vision: projectSlot("vision"),
			};
			const models: ModelRoutingCatalogModel[] = (catalog.models ?? []).map((entry) => ({
				id: entry.id,
				name: entry.name,
				provider: entry.provider,
				reasoning: entry.reasoning,
				input: [...entry.input],
				supportedLevels: [...(entry.supportedLevels as readonly OlympiadThinkingLevel[])],
			}));
			const providers: ModelRoutingProviderStatus[] = (catalog.providers ?? []).map((provider) => ({
				id: provider.id,
				envVar: provider.envVar,
				keyPresent: provider.keyPresent,
			}));

			return {
				slots,
				overrides,
				resolved,
				models,
				providers,
			};
		}),
	);

	unregisters.push(
		ctx.handle("list-tasks", (input): ListTasksOutput => {
			assertActive();
			const filter: TaskFilterCriteria = {};
			if (input !== undefined && input !== null) {
				const record = requireInputObject(input, ["filter"], "list-tasks");
				if (record.filter !== undefined) {
					const rawFilter = requireInputObject(
						record.filter,
						["query", "trackId", "tier", "syllabusNodeId", "provenance", "status"],
						"list-tasks.filter",
					);
					if (rawFilter.query !== undefined) {
						if (typeof rawFilter.query !== "string" || rawFilter.query.length > MAX_FILTER_QUERY_LENGTH) {
							throw new Error(
								`Invalid input for "list-tasks": query must be a string of at most ${MAX_FILTER_QUERY_LENGTH} characters.`,
							);
						}
						filter.query = rawFilter.query;
					}
					if (rawFilter.trackId !== undefined) {
						filter.trackId = requireTrackId(rawFilter.trackId, "list-tasks");
					}
					if (rawFilter.tier !== undefined) {
						filter.tier = requireTierId(rawFilter.tier, "list-tasks");
					}
					if (rawFilter.syllabusNodeId !== undefined) {
						if (!isValidNodeId(rawFilter.syllabusNodeId)) {
							throw new Error('Invalid input for "list-tasks": syllabusNodeId must be a valid node ID.');
						}
						filter.syllabusNodeId = rawFilter.syllabusNodeId;
					}
					if (rawFilter.provenance !== undefined) {
						if (!isTaskProvenance(rawFilter.provenance)) {
							throw new Error(
								`Invalid input for "list-tasks": provenance must be one of ${TASK_PROVENANCES.join(", ")}.`,
							);
						}
						filter.provenance = rawFilter.provenance;
					}
					if (rawFilter.status !== undefined) {
						if (!isTaskStatus(rawFilter.status)) {
							throw new Error(
								`Invalid input for "list-tasks": status must be one of ${TASK_STATUSES.join(", ")}.`,
							);
						}
						filter.status = rawFilter.status;
					}
				}
			}

			const current = stores.loadAll();
			const publicTasks = current.tasks.value.map((task) =>
				toPublicTaskView(task, current.attempts.value),
			);
			return {
				tasks: filterPublicTasks(publicTasks, filter, current.syllabus.value),
			};
		}),
	);

	unregisters.push(
		ctx.handle("get-task", (input): GetTaskOutput => {
			assertActive();
			const record = requireInputObject(input, ["taskId"], "get-task");
			const taskId = requireNonEmptyId(record.taskId, "taskId", "get-task");
			const current = stores.loadAll();
			const stored = current.tasks.value.find((task) => task.id === taskId);
			if (!stored) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			const attempts = current.attempts.value.filter((attempt) => attempt.taskId === taskId);
			return {
				task: toPublicTaskView(stored, attempts),
				attempts,
				tasksRevision: current.tasks.revision,
				attemptsRevision: current.attempts.revision,
			};
		}),
	);

	unregisters.push(
		ctx.handle("create-task", (input): CreateTaskOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				[
					"trackId",
					"tier",
					"title",
					"statement",
					"subparts",
					"syllabusNodeIds",
					"diagrams",
					"workspaceLinks",
					"sourceKind",
					"originFormat",
					"sourceCitation",
					"importedFileName",
					"soloMinutes",
					"spoilerVault",
					"expectedRevision",
				],
				"create-task",
			);
			const trackId = requireTrackId(record.trackId, "create-task");
			const tier = requireTierId(record.tier, "create-task");
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "create-task": title must be a string.');
			}
			if (typeof record.statement !== "string") {
				throw new Error('Invalid input for "create-task": statement must be a string.');
			}
			const sourceKind = requireTaskSourceKind(record.sourceKind, "create-task");
			const originFormat = requireTaskOriginFormat(record.originFormat, "create-task");
			const syllabusNodeIds = parseOptionalStringArray(
				record.syllabusNodeIds,
				"syllabusNodeIds",
				"create-task",
			);
			if (record.soloMinutes !== undefined && !isValidNodeSoloMinutes(record.soloMinutes)) {
				throw new Error(`Invalid input for "create-task": ${formatNodeSoloMinutesError()}`);
			}
			const expectedRevision = requireExpectedRevision(record, "create-task");

			const current = stores.loadAll();
			const soloMinutes = record.soloMinutes ?? current.settings.value.tierSoloMinutes[tier];
			const currentNowIso = nowIso();
			const taskRecord = createTaskRecord({
				id: `task_${randomUUID()}`,
				trackId,
				tier,
				title: record.title,
				statement: record.statement,
				...(record.subparts !== undefined ? { subparts: record.subparts as readonly TaskSubpart[] } : {}),
				...(syllabusNodeIds !== undefined ? { syllabusNodeIds } : {}),
				...(record.diagrams !== undefined
					? { diagrams: record.diagrams as readonly TaskDiagramAttachment[] }
					: {}),
				...(record.workspaceLinks !== undefined
					? { workspaceLinks: record.workspaceLinks as TaskWorkspaceLinks }
					: {}),
				sourceKind,
				originFormat,
				...(record.sourceCitation !== undefined
					? { sourceCitation: record.sourceCitation as string }
					: {}),
				...(record.importedFileName !== undefined
					? { importedFileName: record.importedFileName as string }
					: {}),
				soloMinutes,
				...(record.spoilerVault !== undefined
					? { spoilerVault: record.spoilerVault as TaskSpoilerVault }
					: {}),
				createdAt: currentNowIso,
				syllabi: current.syllabus.value,
			});

			stores.tasks.write(expectedRevision, [...current.tasks.value, taskRecord]);
			emitChanged({ kind: "tasks", trackId: taskRecord.trackId, taskId: taskRecord.id });
			const state = buildState();
			return {
				state,
				task: toPublicTaskView(taskRecord, current.attempts.value),
			};
		}),
	);

	unregisters.push(
		ctx.handle("update-task", (input): UpdateTaskOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				[
					"taskId",
					"trackId",
					"tier",
					"title",
					"statement",
					"subparts",
					"syllabusNodeIds",
					"diagrams",
					"workspaceLinks",
					"sourceKind",
					"originFormat",
					"sourceCitation",
					"importedFileName",
					"soloMinutes",
					"spoilerVault",
					"expectedRevision",
				],
				"update-task",
			);
			const taskId = requireNonEmptyId(record.taskId, "taskId", "update-task");
			const expectedRevision = requireExpectedRevision(record, "update-task");
			const trackId =
				record.trackId !== undefined ? requireTrackId(record.trackId, "update-task") : undefined;
			const tier = record.tier !== undefined ? requireTierId(record.tier, "update-task") : undefined;
			if (record.title !== undefined && typeof record.title !== "string") {
				throw new Error('Invalid input for "update-task": title must be a string.');
			}
			if (record.statement !== undefined && typeof record.statement !== "string") {
				throw new Error('Invalid input for "update-task": statement must be a string.');
			}
			const sourceKind =
				record.sourceKind !== undefined
					? requireTaskSourceKind(record.sourceKind, "update-task")
					: undefined;
			const originFormat =
				record.originFormat !== undefined
					? requireTaskOriginFormat(record.originFormat, "update-task")
					: undefined;
			const syllabusNodeIds = parseOptionalStringArray(
				record.syllabusNodeIds,
				"syllabusNodeIds",
				"update-task",
			);
			if (record.soloMinutes !== undefined && !isValidNodeSoloMinutes(record.soloMinutes)) {
				throw new Error(`Invalid input for "update-task": ${formatNodeSoloMinutesError()}`);
			}

			const current = stores.loadAll();
			const existing = current.tasks.value.find((task) => task.id === taskId);
			if (current.attempts.value.some(a => a.taskId === taskId && a.contest && a.status === "in_progress")) {
				throw new Error("Finish this contest task before editing it.");
			}
			if (!existing) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			if (
				trackId !== undefined &&
				trackId !== existing.trackId &&
				current.attempts.value.some((attempt) => attempt.taskId === taskId)
			) {
				throw new Error(
					`Cannot change Track for task "${taskId}" because it has recorded attempts in attempts.json.`,
				);
			}

			const updated = updateTaskRecord(existing, {
				...(trackId !== undefined ? { trackId } : {}),
				...(tier !== undefined ? { tier } : {}),
				...(record.title !== undefined ? { title: record.title } : {}),
				...(record.statement !== undefined ? { statement: record.statement } : {}),
				...(record.subparts !== undefined ? { subparts: record.subparts as readonly TaskSubpart[] } : {}),
				...(syllabusNodeIds !== undefined ? { syllabusNodeIds } : {}),
				...(record.diagrams !== undefined
					? { diagrams: record.diagrams as readonly TaskDiagramAttachment[] }
					: {}),
				...(record.workspaceLinks !== undefined
					? { workspaceLinks: record.workspaceLinks as TaskWorkspaceLinks | null }
					: {}),
				...(sourceKind !== undefined ? { sourceKind } : {}),
				...(originFormat !== undefined ? { originFormat } : {}),
				...(record.sourceCitation !== undefined
					? { sourceCitation: record.sourceCitation as string | null }
					: {}),
				...(record.importedFileName !== undefined
					? { importedFileName: record.importedFileName as string | null }
					: {}),
				...(record.soloMinutes !== undefined ? { soloMinutes: record.soloMinutes } : {}),
				...(record.spoilerVault !== undefined
					? { spoilerVault: record.spoilerVault as TaskSpoilerVault | null }
					: {}),
				updatedAt: nowIso(),
				syllabi: current.syllabus.value,
			});

			stores.tasks.write(
				expectedRevision,
				current.tasks.value.map((task) => (task.id === taskId ? updated : task)),
			);
			if (existing.spoilerVault === undefined && updated.spoilerVault !== undefined) {
				cleanupPresolveForTaskIfPresent(taskId);
			}
			emitChanged({ kind: "tasks", trackId: updated.trackId, taskId: updated.id });
			const state = buildState();
			return {
				state,
				task: toPublicTaskView(updated, current.attempts.value),
			};
		}),
	);

	unregisters.push(
		ctx.handle("delete-task", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["taskId", "expectedTasksRevision", "expectedAttemptsRevision"],
				"delete-task",
			);
			const taskId = requireNonEmptyId(record.taskId, "taskId", "delete-task");
			const expectedTasksRevision = requireRevisionField(
				record,
				"expectedTasksRevision",
				"delete-task",
			);
			const expectedAttemptsRevision =
				record.expectedAttemptsRevision !== undefined
					? requireRevisionField(record, "expectedAttemptsRevision", "delete-task")
					: undefined;

			const current = stores.loadAll();
			if (
				expectedAttemptsRevision !== undefined &&
				current.attempts.revision !== expectedAttemptsRevision
			) {
				throw new VersionConflictError(
					"attempts.json",
					expectedAttemptsRevision,
					current.attempts.revision,
				);
			}

			const existing = current.tasks.value.find((task) => task.id === taskId);
			if (!existing) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			if (current.attempts.value.some((attempt) => attempt.taskId === taskId)) {
				throw new Error(
					`Cannot delete task "${taskId}" because it has recorded attempts in attempts.json.`,
				);
			}

			stores.tasks.write(
				expectedTasksRevision,
				current.tasks.value.filter((task) => task.id !== taskId),
			);
			cleanupPresolveForTaskIfPresent(taskId);
			deleteUnlockTokensForTask(taskId);
			emitChanged({ kind: "tasks", trackId: existing.trackId, taskId: existing.id });
			return { state: buildState() };
		}),
	);

	unregisters.push(
		ctx.handle("request-task-spoiler-unlock", (input): RequestTaskSpoilerUnlockOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["taskId", "expectedRevision"],
				"request-task-spoiler-unlock",
			);
			const taskId = requireNonEmptyId(record.taskId, "taskId", "request-task-spoiler-unlock");
			const expectedRevision = requireExpectedRevision(record, "request-task-spoiler-unlock");

			const current = stores.loadAll();
			requireNoActiveContest(current);
			if (current.tasks.revision !== expectedRevision) {
				throw new VersionConflictError("tasks.json", expectedRevision, current.tasks.revision);
			}
			const task = current.tasks.value.find((entry) => entry.id === taskId);
			if (!task) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			if (!task.spoilerVault) {
				throw new Error(`Task "${taskId}" has no stored reference solution or marking scheme.`);
			}
			if (task.solutionViewedAt !== null) {
				throw new Error(`Task "${taskId}" spoiler vault is already unlocked.`);
			}

			const currentNowMs = nowMs();
			pruneExpiredUnlockTokens(currentNowMs);
			const unlockToken = randomBytes(24).toString("base64url");
			const expiresAtMs = currentNowMs + SPOILER_UNLOCK_TOKEN_TTL_MS;
			unlockTokens.set(unlockToken, {
				taskId,
				expectedRevision,
				expiresAtMs,
			});

			return {
				taskId,
				unlockToken,
				expiresAt: new Date(expiresAtMs).toISOString(),
				expectedRevision,
				warning: SPOILER_UNLOCK_WARNING,
				hasReferenceSolution: Boolean(task.spoilerVault.referenceSolution),
				hasMarkingScheme: Boolean(task.spoilerVault.markingScheme),
			};
		}),
	);

	unregisters.push(
		ctx.handle("confirm-task-spoiler-unlock", (input): ConfirmTaskSpoilerUnlockOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["taskId", "unlockToken", "acknowledged", "expectedRevision"],
				"confirm-task-spoiler-unlock",
			);
			const taskId = requireNonEmptyId(record.taskId, "taskId", "confirm-task-spoiler-unlock");
			const expectedRevision = requireExpectedRevision(record, "confirm-task-spoiler-unlock");
			if (record.acknowledged !== true) {
				throw new Error(
					'Invalid input for "confirm-task-spoiler-unlock": acknowledged must be strictly true.',
				);
			}
			if (typeof record.unlockToken !== "string" || record.unlockToken.trim().length === 0) {
				throw new Error(
					'Invalid input for "confirm-task-spoiler-unlock": unlockToken must be a non-empty string.',
				);
			}

			const currentNowMs = nowMs();
			pruneExpiredUnlockTokens(currentNowMs);
			const tokenEntry = unlockTokens.get(record.unlockToken);
			if (!tokenEntry || tokenEntry.taskId !== taskId) {
				throw new Error(
					"Invalid, expired, or already-used spoiler unlock token. Request unlock again before confirming.",
				);
			}

			const current = stores.loadAll();
			requireNoActiveContest(current);
			if (current.tasks.revision !== expectedRevision) {
				throw new VersionConflictError("tasks.json", expectedRevision, current.tasks.revision);
			}
			if (tokenEntry.expectedRevision !== expectedRevision) {
				throw new Error(
					"Spoiler unlock token does not match the current task revision. Request a fresh unlock confirmation.",
				);
			}

			const task = current.tasks.value.find((entry) => entry.id === taskId);
			if (!task) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			if (!task.spoilerVault) {
				throw new Error(`Task "${taskId}" has no stored reference solution or marking scheme.`);
			}
			if (task.solutionViewedAt !== null) {
				throw new Error(`Task "${taskId}" spoiler vault is already unlocked.`);
			}

			const unlocked = unlockTaskSpoiler(task, new Date(currentNowMs).toISOString());
			stores.tasks.write(
				expectedRevision,
				current.tasks.value.map((entry) => (entry.id === taskId ? unlocked : entry)),
			);
			deleteUnlockTokensForTask(taskId);
			emitChanged({ kind: "tasks", trackId: unlocked.trackId, taskId: unlocked.id });
			const state = buildState();
			return {
				state,
				task: toPublicTaskView(unlocked, current.attempts.value),
				solutionViewedAt: unlocked.solutionViewedAt!,
			};
		}),
	);

	unregisters.push(
		ctx.handle("read-task-spoiler", (input): ReadTaskSpoilerOutput => {
			assertActive();
			const record = requireInputObject(input, ["taskId"], "read-task-spoiler");
			const taskId = requireNonEmptyId(record.taskId, "taskId", "read-task-spoiler");
			const current = stores.loadAll();
			requireNoActiveContest(current);
			const task = current.tasks.value.find((entry) => entry.id === taskId);
			if (!task) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			return {
				spoiler: getRevealedSpoiler(task),
			};
		}),
	);

	async function gradeContest(contestId: string): Promise<ContestOutput> {
		const members = contestMembers(stores.loadAll().attempts.value, contestId);
		const entry = members[0]?.contest;
		if (!entry) throw new Error("Contest not found.");
		if (entry.status === "active" || entry.status === "aborted") {
			throw new Error(`Cannot grade an ${entry.status} contest.`);
		}
		for (const member of members) {
			if (member.critique) continue;
			assertActive();
			const current = stores.loadAll();
			const { attempt, task } = findAttemptAndTask(current, member.id);
			if (attempt.stage !== "critique") continue;
			inFlightCritiques.add(member.id);
			try {
				const result = await searchCoach.submitAttemptCritique({
					task, attempt, settings: current.settings.value, requestId: `grade_${member.id}`, submittedAt: entry.endedAt,
				});
				assertActive();
				const latest = stores.loadAll();
				const frozen = findAttemptAndTask(latest, member.id).attempt;
				if (frozen.stage !== "critique") continue;
				const graded = recordAttemptCritique(task, frozen, {
					submittedAt: entry.endedAt, critique: result.critique, coachSessionId: result.coachSessionId,
				});
				writeAttempts(latest, latest.attempts.value.map(a => a.id === member.id ? graded : a));
				emitChanged({ kind: "attempts", attemptId: member.id, taskId: task.id, trackId: task.trackId });
			} finally {
				inFlightCritiques.delete(member.id);
			}
		}
		return { state: buildState(), contestId };
	}

	unregisters.push(
		ctx.handle("grade-contest", (input): Promise<ContestOutput> => {
			assertActive();
			const op = "grade-contest";
			const record = requireInputObject(input, ["contestId"], op);
			const contestId = requireNonEmptyId(record.contestId, "contestId", op);
			const pending = contestGrades.get(contestId);
			if (pending) return pending;
			const grading = gradeContest(contestId).finally(() => contestGrades.delete(contestId));
			contestGrades.set(contestId, grading);
			return grading;
		}),
		ctx.handle("start-contest", (input): ContestOutput => {
			assertActive();
			const op = "start-contest";
			const record = requireInputObject(input, ["taskIds", "durationMinutes", "expectedRevision", "expectedTasksRevision"], op);
			const { taskIds, durationMinutes } = record;
			if (!Array.isArray(taskIds) || taskIds.length < 2 || taskIds.length > 4 ||
				!taskIds.every(isValidNodeId) || new Set(taskIds).size !== taskIds.length) {
				throw new Error("Select 2 to 4 distinct imported tasks.");
			}
			if (!isValidNodeSoloMinutes(durationMinutes)) throw new Error("Contest duration must be 5 to 600 whole minutes.");
			const current = stores.loadAll();
			const expected = requireExpectedRevision(record, op);
			const expectedTasks = requireRevisionField(record, "expectedTasksRevision", op);
			if (expected !== current.attempts.revision) throw new VersionConflictError("attempts.json", expected, current.attempts.revision);
			if (expectedTasks !== current.tasks.revision) throw new VersionConflictError("tasks.json", expectedTasks, current.tasks.revision);
			requireNoActiveContest(current);
			const tasks = taskIds.map(id => {
				const task = current.tasks.value.find(t => t.id === id);
				if (!task || task.sourceKind === "ai_generated") throw new Error("Choose imported tasks only.");
				if (current.attempts.value.some(a => a.taskId === id && a.status === "in_progress")) {
					throw new Error("A selected task already has an in-progress attempt.");
				}
				return task;
			});
			const trackId = tasks[0]!.trackId;
			if (tasks.some(t => t.trackId !== trackId)) throw new Error("Choose tasks from one track.");
			const contestId = `contest_${randomUUID()}`;
			const createdAt = nowIso();
			const members = tasks.map((task, position) => {
				const attempt = createAttemptRecord(task, {
					id: `attempt_${randomUUID()}`, createdAt, strictTimed: true, budgetMinutes: durationMinutes,
				});
				attempt.contest = {
					id: contestId, position, allocatedMs: 0, status: "active", selectedAt: position === 0 ? createdAt : null,
				};
				return attempt;
			});
			writeAttempts(current, [...current.attempts.value, ...members]);
			unlockTokens.clear();
			emitChanged({ kind: "attempts", trackId });
			return { state: buildState(createdAt), contestId };
		}),
		ctx.handle("switch-contest-task", (input): ContestOutput => {
			assertActive();
			const op = "switch-contest-task";
			const record = requireInputObject(input, ["contestId", "attemptId", "expectedRevision"], op);
			const contestId = requireNonEmptyId(record.contestId, "contestId", op);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", op);
			const revision = requireExpectedRevision(record, op);
			const current = stores.loadAll();
			if (current.attempts.revision !== revision) throw new VersionConflictError("attempts.json", revision, current.attempts.revision);
			const attempts = switchContestTask(current.attempts.value, contestId, attemptId, nowIso());
			writeAttempts(current, attempts);
			const members = contestMembers(attempts, contestId);
			for (const member of members) {
				if (member.id !== attemptId) localRuns.get(member.id)?.controller.abort();
			}
			emitChanged({ kind: "attempts", trackId: members[0]!.trackId, attemptId });
			return { state: buildState(), contestId };
		}),
		ctx.handle("finish-contest", (input): ContestOutput => {
			assertActive();
			const op = "finish-contest";
			const record = requireInputObject(input, ["contestId", "action", "expectedRevision"], op);
			const contestId = requireNonEmptyId(record.contestId, "contestId", op);
			const revision = requireExpectedRevision(record, op);
			const { action } = record;
			if (action !== "submit" && action !== "abort") throw new Error("Submit or abort the contest.");
			const current = stores.loadAll();
			const first = current.attempts.value.find(a => a.contest?.id === contestId);
			if (!first) throw new Error("Contest not found.");
			if (first.contest?.status === "active") {
				if (current.attempts.revision !== revision) throw new VersionConflictError("attempts.json", revision, current.attempts.revision);
				closeContest(current, contestId, action === "submit" ? "submitted" : "aborted", nowIso());
			}
			return { state: buildState(), contestId };
		}),
	);

	unregisters.push(
		ctx.handle("start-attempt", (input): StartAttemptOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["taskId", "notes", "strictTimed", "budgetMinutes", "expectedRevision"],
				"start-attempt",
			);
			const taskId = requireNonEmptyId(record.taskId, "taskId", "start-attempt");
			if (record.notes !== undefined && typeof record.notes !== "string") {
				throw new Error('Invalid input for "start-attempt": notes must be a string.');
			}
			if (record.strictTimed !== undefined && typeof record.strictTimed !== "boolean") {
				throw new Error('Invalid input for "start-attempt": strictTimed must be a boolean.');
			}
			if (record.budgetMinutes !== undefined && !isValidNodeSoloMinutes(record.budgetMinutes)) {
				throw new Error(`Invalid input for "start-attempt": ${formatNodeSoloMinutesError()}`);
			}
			const expectedRevision = requireExpectedRevision(record, "start-attempt");

			const current = stores.loadAll();
			if (current.attempts.revision !== expectedRevision) {
				throw new VersionConflictError(
					"attempts.json",
					expectedRevision,
					current.attempts.revision,
				);
			}
			const task = current.tasks.value.find((entry) => entry.id === taskId);
			if (!task) {
				throw new Error(`Task "${taskId}" not found.`);
			}
			if (current.attempts.value.some((entry) => entry.taskId === taskId && entry.status === "in_progress")) {
				throw new Error(`Task "${taskId}" already has an in-progress attempt.`);
			}

			const currentNowMs = nowMs();
			const currentNowIso = new Date(currentNowMs).toISOString();
			const attempt = createAttemptRecord(task, {
				id: `attempt_${randomUUID()}`,
				...(record.notes !== undefined ? { notes: record.notes } : {}),
				...(record.strictTimed !== undefined ? { strictTimed: record.strictTimed } : {}),
				...(record.budgetMinutes !== undefined ? { budgetMinutes: record.budgetMinutes } : {}),
				createdAt: currentNowIso,
			});
			const nextAttempts = [...current.attempts.value, attempt];
			const due = current.reattempts.value.some((entry) =>
				entry.taskId === taskId && entry.status === "scheduled" && entry.dueDate <= isoToCalendarDate(currentNowIso),
			);
			const resolved = due ? resolveScheduledReattemptForTask(current.reattempts.value, {
				taskId, status: "completed", resolvedAt: currentNowIso, resolvedByAttemptId: attempt.id,
			}) : undefined;
			writeAttempts(current, nextAttempts, resolved?.records);
			emitChanged({
				kind: "attempts",
				trackId: task.trackId,
				taskId: task.id,
				attemptId: attempt.id,
			});
			const state = buildState(currentNowIso);
			return {
				state,
				attempt,
				task: toPublicTaskView(task, nextAttempts),
				timerSnapshot: computeAttemptTimerSnapshot(attempt, currentNowMs),
				serverNow: currentNowIso,
			};
		}),
	);

	unregisters.push(
		ctx.handle("get-attempt", (input): GetAttemptOutput => {
			assertActive();
			const record = requireInputObject(input, ["attemptId"], "get-attempt");
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "get-attempt");
			const current = stores.loadAll();
			const attempt = current.attempts.value.find((entry) => entry.id === attemptId);
			if (!attempt) {
				throw new Error(`Attempt "${attemptId}" not found.`);
			}
			const task = current.tasks.value.find((entry) => entry.id === attempt.taskId);
			if (!task) {
				throw new Error(`Task "${attempt.taskId}" not found for attempt "${attemptId}".`);
			}
			const taskAttempts = current.attempts.value.filter((entry) => entry.taskId === task.id);
			const currentNowMs = nowMs();
			const currentNowIso = new Date(currentNowMs).toISOString();
			return {
				attempt,
				task: toPublicTaskView(task, taskAttempts),
				timerSnapshot: computeAttemptTimerSnapshot(attempt, currentNowMs),
				serverNow: currentNowIso,
				attemptsRevision: current.attempts.revision,
			};
		}),
	);

	unregisters.push(
		ctx.handle("pause-attempt", (input): AttemptMutationOutput => {
			assertActive();
			const record = requireInputObject(input, ["attemptId", "expectedRevision"], "pause-attempt");
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "pause-attempt");
			const expectedRevision = requireExpectedRevision(record, "pause-attempt");
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, nowIso: pausedAt }) =>
				pauseAttemptRecord(attempt, pausedAt),
			);
		}),
	);

	unregisters.push(
		ctx.handle("resume-attempt", (input): AttemptMutationOutput => {
			assertActive();
			const record = requireInputObject(input, ["attemptId", "expectedRevision"], "resume-attempt");
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "resume-attempt");
			const expectedRevision = requireExpectedRevision(record, "resume-attempt");
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, nowIso: resumedAt }) =>
				resumeAttemptRecord(attempt, resumedAt),
			);
		}),
	);

	function requireIdleAttempt(attemptId: string) {
		if (localRuns.has(attemptId) || inFlightHints.has(attemptId) || inFlightCritiques.has(attemptId)) {
			throw new Error("A local run, hint or critique is already in progress for this attempt.");
		}
	}

	function requireIaioAttempt(attempt: AttemptRecord) {
		requireContestFocus(attempt);
		if (attempt.trackId !== "IAIO" || !isAttemptSolvingStage(attempt.stage)) {
			throw new Error("Open an active IAIO attempt first.");
		}
	}

	unregisters.push(
		ctx.handle("bind-iaio-workspace", async (input): Promise<AttemptMutationOutput> => {
			assertActive();
			const op = "bind-iaio-workspace";
			const record = requireInputObject(input, ["attemptId", "expectedRevision", "directory", "script"], op);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", op);
			const revision = requireExpectedRevision(record, op);
			requireIdleAttempt(attemptId);
			requireIaioAttempt(findAttemptAndTask(stores.loadAll(), attemptId).attempt);
			const iaioWorkspace = await bindIaioWorkspace(record.directory, record.script ?? "");
			assertActive();
			requireIdleAttempt(attemptId);
			return mutateAttempt(attemptId, revision, ({ attempt, nowIso }) => ({
				...attempt, updatedAt: nowIso, iaioWorkspace,
			}));
		}),
		ctx.handle("run-iaio-evaluation", async (input): Promise<RunIaioEvaluationOutput> => {
			assertActive();
			const op = "run-iaio-evaluation";
			const record = requireInputObject(input, ["attemptId", "expectedRevision", "requestId"], op);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", op);
			const expectedRevision = requireExpectedRevision(record, op);
			const { requestId } = record;
			if (!isValidCritiqueRequestId(requestId)) throw new Error("Invalid evaluation requestId.");
			requireIdleAttempt(attemptId);
			const current = stores.loadAll();
			if (current.attempts.revision !== expectedRevision) {
				throw new VersionConflictError("attempts.json", expectedRevision, current.attempts.revision);
			}
			const { attempt } = findAttemptAndTask(current, attemptId);
			requireIaioAttempt(attempt);
			if (!attempt.iaioWorkspace) throw new Error("Bind a project directory before evaluating.");
			const controller = new AbortController();
			localRuns.set(attemptId, { requestId, controller });
			try {
				const settings = current.settings.value.localVerifier ?? defaultLocalVerifierSettings();
				const run = await runIaioEvaluation(attempt.iaioWorkspace, settings, controller.signal);
				controller.signal.throwIfAborted();
				assertActive();
				return mutateAttempt(attemptId, stores.loadAll().attempts.revision, ({ attempt, nowIso }) => {
					requireIaioAttempt(attempt);
					const runs = [...(attempt.iaioRuns ?? []), { ...run, createdAt: nowIso }];
					return { ...attempt, updatedAt: nowIso, iaioWorkspace: run.workspace, iaioRuns: runs.slice(-MAX_IAIO_RUNS) };
				});
			} catch (error) {
				if (controller.signal.aborted) return { cancelled: true };
				throw error;
			} finally {
				localRuns.delete(attemptId);
			}
		}),
		ctx.handle("run-ioi-tests", async (input): Promise<AttemptMutationOutput> => {
			assertActive();
			const op = "run-ioi-tests";
			const record = requireInputObject(input, ["attemptId", "expectedRevision", "expectedTasksRevision", "requestId", "mode"], op);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", op);
			const expectedRevision = requireExpectedRevision(record, op);
			const { mode, requestId } = record;
			if (!isIoiMode(mode) || !isValidCritiqueRequestId(requestId)) {
				throw new Error("Invalid IOI run mode or requestId.");
			}
			requireIdleAttempt(attemptId);
			const current = stores.loadAll();
			if (current.attempts.revision !== expectedRevision) {
				throw new VersionConflictError("attempts.json", expectedRevision, current.attempts.revision);
			}
			const { attempt, task } = findAttemptAndTask(current, attemptId);
			requireContestFocus(attempt);
			if (task.trackId !== "IOI" || attempt.trackId !== "IOI" ||
				(attempt.stage !== "solo" && attempt.stage !== "hinting") || !attempt.ioiDraft) {
				throw new Error("Save code in an active IOI attempt before running tests.");
			}
			if (mode !== "sample") {
				const expectedTasks = requireRevisionField(record, "expectedTasksRevision", op);
				if (current.tasks.revision !== expectedTasks) {
					throw new VersionConflictError("tasks.json", expectedTasks, current.tasks.revision);
				}
			}
			const draft = attempt.ioiDraft;
			const controller = new AbortController();
			localRuns.set(attemptId, { requestId, controller });
			try {
				const cases = await runIoiTests({
					draft: attempt.ioiDraft,
					mode,
					testdataPath: task.workspaceLinks?.ioiTestdataPath,
					settings: current.settings.value.localVerifier ?? defaultLocalVerifierSettings(),
					tempRoot: tempRootForDataDirectory(ctx.dataDirectory),
					signal: controller.signal,
				});
				controller.signal.throwIfAborted();
				assertActive();
				const revision = stores.loadAll().attempts.revision;
				return mutateAttempt(attemptId, revision, ({ attempt, task: latestTask, nowIso }) => {
					if (!attempt.ioiDraft || (attempt.stage !== "solo" && attempt.stage !== "hinting")) {
						throw new Error("The IOI attempt is no longer active.");
					}
					const testdataPath = mode === "sample" ? undefined : task.workspaceLinks?.ioiTestdataPath;
					const run: IoiRun = {
						mode, cases, disclaimer: IOI_TIMING_DISCLAIMER,
						...(testdataPath && { testdataPath }),
						stale: ioiInputsChanged(mode, draft, attempt.ioiDraft) ||
							(mode !== "sample" && testdataPath !== latestTask.workspaceLinks?.ioiTestdataPath),
					};
					const runs = (attempt.ioiRuns ?? []).filter((prior) => prior.mode !== mode);
					return { ...attempt, updatedAt: nowIso, ioiRuns: [...runs, run] };
				});
			} finally {
				localRuns.delete(attemptId);
			}
		}),
		...["cancel-ioi-tests", "cancel-iaio-evaluation"].map(op => ctx.handle(op, (input) => {
			assertActive();
			const record = requireInputObject(input, ["attemptId", "requestId"], op);
			const run = localRuns.get(requireNonEmptyId(record.attemptId, "attemptId", op));
			if (!run || run.requestId !== record.requestId) return { cancelled: false };
			run.controller.abort();
			return { cancelled: true };
		})),
	);

	unregisters.push(
		ctx.handle("save-attempt-draft", (input): AttemptMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "ioiDraft", "scratchpad", "notes", "subpartAnswers", "expectedRevision"],
				"save-attempt-draft",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "save-attempt-draft");
			const work = parseAttemptWork(record, "save-attempt-draft");
			const expectedRevision = requireExpectedRevision(record, "save-attempt-draft");
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, task, nowIso: updatedAt }) =>
				saveAttemptDraft(task, attempt, { ...work, updatedAt }),
			);
		}),
	);

	unregisters.push(
		ctx.handle("add-attempt-observation", (input): AddAttemptObservationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "kind", "text", "subpartId", "expectedRevision"],
				"add-attempt-observation",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "add-attempt-observation");
			if (!isObservationKind(record.kind)) {
				throw new Error(
					`Invalid input for "add-attempt-observation": kind must be one of ${OBSERVATION_KINDS.join(", ")}.`,
				);
			}
			if (typeof record.text !== "string") {
				throw new Error('Invalid input for "add-attempt-observation": text must be a string.');
			}
			if (record.subpartId !== undefined && typeof record.subpartId !== "string") {
				throw new Error('Invalid input for "add-attempt-observation": subpartId must be a string.');
			}
			const expectedRevision = requireExpectedRevision(record, "add-attempt-observation");
			const kind = record.kind;
			const text = record.text;
			const subpartId = record.subpartId;
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, task, nowIso: createdAt }) => {
				const { attempt: updated, observation } = addAttemptObservation(task, attempt, {
					id: `obs_${randomUUID()}`,
					kind,
					text,
					...(subpartId !== undefined ? { subpartId } : {}),
					createdAt,
				});
				return { updated, extra: { observation } };
			});
		}),
	);

	unregisters.push(
		ctx.handle("remove-attempt-observation", (input): AttemptMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "observationId", "expectedRevision"],
				"remove-attempt-observation",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "remove-attempt-observation");
			const observationId = requireNonEmptyId(
				record.observationId,
				"observationId",
				"remove-attempt-observation",
			);
			const expectedRevision = requireExpectedRevision(record, "remove-attempt-observation");
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, nowIso: updatedAt }) =>
				removeAttemptObservation(attempt, observationId, updatedAt),
			);
		}),
	);

	unregisters.push(
		ctx.handle("add-attempt-attachment", (input): AddAttemptAttachmentOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "kind", "src", "mimeType", "caption", "subpartId", "expectedRevision"],
				"add-attempt-attachment",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "add-attempt-attachment");
			if (!isAttemptAttachmentKind(record.kind)) {
				throw new Error(
					`Invalid input for "add-attempt-attachment": kind must be one of ${ATTEMPT_ATTACHMENT_KINDS.join(", ")}.`,
				);
			}
			if (typeof record.src !== "string") {
				throw new Error('Invalid input for "add-attempt-attachment": src must be a string.');
			}
			if (!isDiagramMimeType(record.mimeType)) {
				throw new Error(
					`Invalid input for "add-attempt-attachment": mimeType must be one of ${ALLOWED_DIAGRAM_MIME_TYPES.join(", ")}.`,
				);
			}
			if (record.caption !== undefined && typeof record.caption !== "string") {
				throw new Error('Invalid input for "add-attempt-attachment": caption must be a string.');
			}
			if (record.subpartId !== undefined && typeof record.subpartId !== "string") {
				throw new Error('Invalid input for "add-attempt-attachment": subpartId must be a string.');
			}
			const expectedRevision = requireExpectedRevision(record, "add-attempt-attachment");
			const kind = record.kind;
			const src = record.src;
			const mimeType = record.mimeType;
			const caption = record.caption;
			const subpartId = record.subpartId;
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, task, nowIso: createdAt }) => {
				const { attempt: updated, attachment } = addAttemptAttachment(task, attempt, {
					id: `attimg_${randomUUID()}`,
					kind,
					src,
					mimeType,
					...(caption !== undefined ? { caption } : {}),
					...(subpartId !== undefined ? { subpartId } : {}),
					createdAt,
				});
				return { updated, extra: { attachment } };
			});
		}),
	);

	unregisters.push(
		ctx.handle("remove-attempt-attachment", (input): AttemptMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "attachmentId", "expectedRevision"],
				"remove-attempt-attachment",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "remove-attempt-attachment");
			const attachmentId = requireNonEmptyId(
				record.attachmentId,
				"attachmentId",
				"remove-attempt-attachment",
			);
			const expectedRevision = requireExpectedRevision(record, "remove-attempt-attachment");
			return mutateAttempt(attemptId, expectedRevision, ({ attempt, nowIso: updatedAt }) =>
				removeAttemptAttachment(attempt, attachmentId, updatedAt),
			);
		}),
	);

	unregisters.push(
		ctx.handle("request-staged-hint", async (input): Promise<RequestStagedHintOutput> => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "expectedRevision", "rung", "subpartId", "requestId"],
				"request-staged-hint",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "request-staged-hint");
			const expectedRevision = requireExpectedRevision(record, "request-staged-hint");
			let requestedRung: (typeof HINT_RUNGS)[number] | undefined;
			if (record.rung !== undefined) {
				if (!isHintRung(record.rung)) {
					throw new Error(
						`Invalid input for "request-staged-hint": rung must be one of ${HINT_RUNGS.join(", ")}.`,
					);
				}
				requestedRung = record.rung;
			}
			let subpartId: string | undefined;
			if (record.subpartId !== undefined) {
				if (!isValidNodeId(record.subpartId)) {
					throw new Error('Invalid input for "request-staged-hint": subpartId must be a valid ID.');
				}
				subpartId = record.subpartId;
			}
			let requestId: string;
			if (record.requestId !== undefined) {
				if (!isValidHintRequestId(record.requestId)) {
					throw new Error(
						'Invalid input for "request-staged-hint": requestId must be 1-96 characters matching [A-Za-z0-9_-].',
					);
				}
				requestId = record.requestId;
			} else {
				requestId = `hint_${randomUUID().replace(/-/g, "")}`;
			}

			if (localRuns.has(attemptId)) throw new Error("Cancel the local run or wait for it to finish.");
			if (inFlightCritiques.has(attemptId)) {
				throw new Error(`Rubric critique already in progress for attempt "${attemptId}".`);
			}
			if (inFlightHints.has(attemptId)) {
				throw new Error(
					`A staged hint request is already in progress for attempt "${attemptId}".`,
				);
			}

			const current = stores.loadAll();
			requireNoActiveContest(current);
			const { attempt, task } = findAttemptAndTask(current, attemptId);
			if (attempt.contest) throw new Error("Staged hints are unavailable for contest attempts.");

			const existingByRequest = attempt.hints.find((entry) => entry.requestId === requestId);
			if (existingByRequest) {
				if (requestedRung !== undefined && existingByRequest.rung !== requestedRung) {
					throw new Error(
						`Conflicting hint requestId "${requestId}": already delivered rung "${existingByRequest.rung}", not "${requestedRung}".`,
					);
				}
				if ((existingByRequest.subpartId ?? undefined) !== subpartId) {
					throw new Error(
						`Conflicting hint requestId "${requestId}": already delivered for subpart "${existingByRequest.subpartId ?? "(none)"}", not "${subpartId ?? "(none)"}".`,
					);
				}
				const replayNowMs = nowMs();
				const replayNowIso = new Date(replayNowMs).toISOString();
				return {
					state: buildState(replayNowIso),
					attempt,
					task: toPublicTaskView(task, current.attempts.value),
					timerSnapshot: computeAttemptTimerSnapshot(attempt, replayNowMs),
					serverNow: replayNowIso,
					hint: cloneAttemptHintRecord(existingByRequest),
					hintGate: computeHintGateState(attempt),
					presolveGenerated: false,
				};
			}

			if (current.attempts.revision !== expectedRevision) {
				throw new VersionConflictError(
					"attempts.json",
					expectedRevision,
					current.attempts.revision,
				);
			}

			if (subpartId !== undefined && !task.subparts.some((part) => part.id === subpartId)) {
				throw new Error(`Subpart "${subpartId}" does not exist on task "${task.id}".`);
			}

			const gate = computeHintGateState(attempt);
			if (gate.status === "attempt_closed") {
				throw new Error(
					`Attempt "${attemptId}" is already ${gate.attemptStatus} and cannot receive hints.`,
				);
			}
			if (gate.status === "exhausted") {
				throw new Error(
					`Attempt "${attemptId}" has already exhausted all ${MAX_HINTS_PER_ATTEMPT} staged hints (H1-H4).`,
				);
			}
			if (gate.status === "locked_needs_observation") {
				throw new Error(gate.reason);
			}
			if (requestedRung !== undefined && requestedRung !== gate.nextRung) {
				throw new Error(
					`Expected next hint rung "${gate.nextRung}", received "${requestedRung}".`,
				);
			}

			const targetRung = gate.nextRung;
			const preflightHintsLength = attempt.hints.length;
			const preflightTriggeringObservations = gate.triggeringObservations;
			inFlightHints.add(attemptId);

			try {
				const coachResult = await searchCoach.requestStagedHint({
					task,
					attempt,
					settings: current.settings.value,
					rung: targetRung,
					triggeringObservations: preflightTriggeringObservations,
					requestId,
					...(subpartId !== undefined ? { subpartId } : {}),
				});

				for (let commitTry = 0; commitTry < MAX_HINT_COMMIT_ATTEMPTS; commitTry++) {
					assertActive();
					const latest = stores.loadAll();
					const latestAttempt = latest.attempts.value.find((entry) => entry.id === attemptId);
					if (!latestAttempt) {
						throw new Error(`Attempt "${attemptId}" no longer exists.`);
					}
					const latestTask = latest.tasks.value.find((entry) => entry.id === latestAttempt.taskId);
					if (!latestTask) {
						throw new Error(`Task "${latestAttempt.taskId}" no longer exists.`);
					}
					if (latestAttempt.status !== "in_progress") {
						throw new Error(
							`Attempt "${attemptId}" became ${latestAttempt.status} while generating staged hint ${targetRung}.`,
						);
					}
					if (latestAttempt.hints.length !== preflightHintsLength) {
						throw new Error(
							`Attempt "${attemptId}" hint history changed while generating staged hint ${targetRung}.`,
						);
					}
					const latestGate = computeHintGateState(latestAttempt);
					if (latestGate.status !== "ready" || latestGate.nextRung !== targetRung) {
						const detail =
							latestGate.status === "locked_needs_observation"
								? latestGate.reason
								: `Hint gate state changed to "${latestGate.status}" while generating ${targetRung}.`;
						throw new Error(detail);
					}
					if (
						subpartId !== undefined &&
						!latestTask.subparts.some((part) => part.id === subpartId)
					) {
						throw new Error(`Subpart "${subpartId}" no longer exists on task "${latestTask.id}".`);
					}

					const commitNowMs = nowMs();
					const commitNowIso = new Date(commitNowMs).toISOString();
					const { attempt: updatedAttempt, hint } = recordAttemptHint(latestTask, latestAttempt, {
						id: `hint_${randomUUID()}`,
						requestId,
						rung: targetRung,
						text: coachResult.text,
						groundingSource: coachResult.groundingSource,
						...(coachResult.presolveId !== undefined ? { presolveId: coachResult.presolveId } : {}),
						...(subpartId !== undefined ? { subpartId } : {}),
						deliveredAt: commitNowIso,
						triggeringObservations: preflightTriggeringObservations,
						visionMode: coachResult.visionMode,
						inspectedAttachmentIds: coachResult.inspectedAttachmentIds,
						...(coachResult.warnings.length > 0 ? { warnings: coachResult.warnings } : {}),
						model: coachResult.model,
						coachSessionId: coachResult.coachSessionId,
					});

					const nextAttempts = latest.attempts.value.map((entry) =>
						entry.id === attemptId ? updatedAttempt : entry,
					);
					try {
						stores.attempts.write(latest.attempts.revision, nextAttempts);
					} catch (error) {
						if (error instanceof VersionConflictError && commitTry < MAX_HINT_COMMIT_ATTEMPTS - 1) {
							continue;
						}
						throw error;
					}

					emitChanged({
						kind: "attempts",
						trackId: latestTask.trackId,
						taskId: latestTask.id,
						attemptId: updatedAttempt.id,
					});
					const state = buildState(commitNowIso);
					return {
						state,
						attempt: updatedAttempt,
						task: toPublicTaskView(latestTask, nextAttempts),
						timerSnapshot: computeAttemptTimerSnapshot(updatedAttempt, commitNowMs),
						serverNow: commitNowIso,
						hint,
						hintGate: computeHintGateState(updatedAttempt),
						presolveGenerated: coachResult.presolveGenerated,
					};
				}

				throw new Error(`Failed to commit staged hint "${targetRung}" due to concurrent attempt writes.`);
			} finally {
				inFlightHints.delete(attemptId);
			}
		}),
	);

	unregisters.push(
		ctx.handle("cancel-staged-hint", (input): CancelStagedHintOutput => {
			assertActive();
			const record = requireInputObject(input, ["attemptId"], "cancel-staged-hint");
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "cancel-staged-hint");
			return {
				cancelled: searchCoach.cancelAttemptHint(attemptId),
			};
		}),
	);

	unregisters.push(
		ctx.handle("submit-attempt-critique", async (input): Promise<SubmitAttemptCritiqueOutput> => {
			assertActive();
			const operation = "submit-attempt-critique";
			const record = requireInputObject(
				input,
				["attemptId", "expectedRevision", "requestId", "ioiDraft", "scratchpad", "notes", "subpartAnswers"],
				operation,
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", operation);
			const expectedRevision = requireExpectedRevision(record, operation);
			const work = parseAttemptWork(record, operation);
			if (record.requestId !== undefined && !isValidCritiqueRequestId(record.requestId)) {
				throw new Error("Invalid critique requestId. Use 1-96 letters, digits, underscores or hyphens.");
			}
			const requestId = record.requestId ?? `critique_${randomUUID()}`;
			if (localRuns.has(attemptId)) throw new Error("Cancel the local run or wait for it to finish.");
			if (inFlightHints.has(attemptId) || inFlightCritiques.has(attemptId)) {
				throw new Error(`A hint or critique is already in progress for attempt "${attemptId}".`);
			}
			const current = stores.loadAll();
			const { attempt, task } = findAttemptAndTask(current, attemptId);
			if (attempt.contest) throw new Error("Submit the full contest for critique.");
			const submittedAt = nowIso();
			if (attempt.critique?.requestId === requestId) {
				return {
					state: buildState(submittedAt),
					attempt,
					task: toPublicTaskView(task, current.attempts.value),
					timerSnapshot: computeAttemptTimerSnapshot(attempt, Date.parse(submittedAt)),
					serverNow: submittedAt,
					critique: attempt.critique,
					presolveGenerated: false,
				};
			}
			if (current.attempts.revision !== expectedRevision) {
				throw new VersionConflictError("attempts.json", expectedRevision, current.attempts.revision);
			}
			if (!isCritiqueTrackId(task.trackId)) {
				throw new Error("Unknown rubric critique Track.");
			}
			if (attempt.status !== "in_progress" || attempt.critique) {
				throw new Error(`Attempt "${attemptId}" was already submitted or finalized.`);
			}
			const submitted = saveAttemptDraft(task, attempt, {
				...work,
				scratchpad: work.scratchpad ?? attempt.scratchpad,
				updatedAt: submittedAt,
			});
			if (!hasSubmittableAttemptWork(submitted)) {
				throw new Error("Cannot submit an empty attempt for critique. Add your work first.");
			}

			inFlightCritiques.add(attemptId);
			try {
				const result = await searchCoach.submitAttemptCritique({
					task, attempt: submitted, settings: current.settings.value, requestId, submittedAt,
				});
				assertActive();
				const latest = stores.loadAll();
				if (latest.tasks.revision !== current.tasks.revision) {
					throw new VersionConflictError("tasks.json", current.tasks.revision, latest.tasks.revision);
				}
				const latestAttempt = latest.attempts.value.find((entry) => entry.id === attemptId);
				if (!latestAttempt) {
					throw new Error(`Attempt "${attemptId}" no longer exists.`);
				}
				const learnerWorkChanged =
					JSON.stringify(latestAttempt.iaioWorkspace) !== JSON.stringify(attempt.iaioWorkspace) ||
					JSON.stringify(latestAttempt.iaioRuns) !== JSON.stringify(attempt.iaioRuns) ||
					JSON.stringify(latestAttempt.ioiDraft) !== JSON.stringify(attempt.ioiDraft) ||
					JSON.stringify(latestAttempt.ioiRuns) !== JSON.stringify(attempt.ioiRuns) ||
					latestAttempt.scratchpad !== attempt.scratchpad ||
					latestAttempt.notes !== attempt.notes ||
					JSON.stringify(latestAttempt.subpartAnswers) !== JSON.stringify(attempt.subpartAnswers) ||
					JSON.stringify(latestAttempt.observations) !== JSON.stringify(attempt.observations) ||
					JSON.stringify(latestAttempt.attachments) !== JSON.stringify(attempt.attachments);
				if (learnerWorkChanged) {
					throw new VersionConflictError(
						"attempts.json",
						expectedRevision,
						latest.attempts.revision,
					);
				}
				return mutateAttempt(attemptId, latest.attempts.revision, ({ attempt: committedAttempt }) => {
					const submittedWithVerification = {
						...submitted,
						verificationObservations: committedAttempt.verificationObservations ?? [],
					};
					const updated = recordAttemptCritique(task, submittedWithVerification, {
						submittedAt, critique: result.critique, coachSessionId: result.coachSessionId,
					});
					return {
						updated,
						extra: { critique: updated.critique, presolveGenerated: result.presolveGenerated },
					};
				});
			} finally {
				inFlightCritiques.delete(attemptId);
			}
		}),
	);

	unregisters.push(
		ctx.handle("cancel-attempt-critique", (input): CancelAttemptCritiqueOutput => {
			assertActive();
			const record = requireInputObject(input, ["attemptId"], "cancel-attempt-critique");
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "cancel-attempt-critique");
			return { cancelled: searchCoach.cancelAttemptCritique(attemptId) };
		}),
	);

	unregisters.push(
		ctx.handle("save-attempt-postmortem", (input): SaveAttemptPostmortemOutput => {
			assertActive();
			const operation = "save-attempt-postmortem";
			const record = requireInputObject(input, [
				"attemptId", "errorTags", "reflection", "keyGapSummary", "outcome", "finalize",
				"scheduleReattempt", "expectedAttemptsRevision", "expectedReattemptsRevision",
			], operation);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", operation);
			const expectedRevision = requireRevisionField(record, "expectedAttemptsRevision", operation);
			const { reflection, keyGapSummary, outcome, finalize, scheduleReattempt } = record;
			if (reflection !== undefined && typeof reflection !== "string") {
				throw new Error("Post-mortem reflection must be a string.");
			}
			if (keyGapSummary != null && typeof keyGapSummary !== "string") {
				throw new Error("Post-mortem keyGapSummary must be a string or null.");
			}
			if (outcome !== undefined && outcome !== "solved" && outcome !== "partial") {
				throw new Error("Post-mortem outcome must be solved or partial.");
			}
			if (finalize !== undefined && typeof finalize !== "boolean") {
				throw new Error("Post-mortem finalize must be a boolean.");
			}
			const result = mutateAttempt(attemptId, expectedRevision, ({ current, attempt, task, nowIso }) => {
				const errorTags = parseErrorTags(record.errorTags, task.trackId);
				let reattempts: ScheduledReattemptRecord[] | undefined;
				let scheduledReattemptDueDate: string | null | undefined;
				if (scheduleReattempt !== undefined) {
					const expected = requireRevisionField(record, "expectedReattemptsRevision", operation);
					if (expected !== current.reattempts.revision) {
						throw new VersionConflictError("reattempts.json", expected, current.reattempts.revision);
					}
					const records = current.reattempts.value;
					if (scheduleReattempt === null) {
						const reminder = records.find((entry) =>
							entry.status === "scheduled" && entry.sourceAttemptId === attemptId,
						);
						if (reminder) reattempts = dismissScheduledReattemptById(records, reminder.id, nowIso).records;
						scheduledReattemptDueDate = null;
					} else {
						const schedule = parseReattemptDate(
							requireInputObject(scheduleReattempt, ["dueDate", "reason"], "scheduleReattempt"), nowIso,
						);
						reattempts = upsertScheduledReattempt(records, {
							id: `reattempt_${randomUUID()}`,
							taskId: task.id,
							trackId: task.trackId,
							sourceAttemptId: attemptId,
							errorTags,
							nowIso,
							...schedule,
						}).records;
						scheduledReattemptDueDate = schedule.dueDate;
					}
				}
				const updated = recordAttemptPostmortem(task, attempt, {
					errorTags, reflection, keyGapSummary, outcome, finalize: finalize ?? true,
					scheduledReattemptDueDate, updatedAt: nowIso,
				});
				return { updated, reattempts, extra: { postmortem: updated.postmortem! } };
			});
			return {
				...result,
				reattempt: result.state.reattempts.find((entry) => entry.sourceAttemptId === attemptId) ?? null,
			};
		}),
	);

	unregisters.push(
		ctx.handle("schedule-reattempt", (input): ScheduleReattemptOutput => {
			assertActive();
			const operation = "schedule-reattempt";
			const record = requireInputObject(input, [
				"taskId", "sourceAttemptId", "dueDate", "reason", "errorTags", "expectedRevision",
			], operation);
			const taskId = requireNonEmptyId(record.taskId, "taskId", operation);
			const sourceId = record.sourceAttemptId === undefined ? undefined
				: requireNonEmptyId(record.sourceAttemptId, "sourceAttemptId", operation);
			const expectedRevision = requireExpectedRevision(record, operation);
			const current = stores.loadAll();
			const task = current.tasks.value.find((entry) => entry.id === taskId);
			if (!task) throw new Error(`Task "${taskId}" not found.`);
			const source = current.attempts.value.findLast((attempt) =>
				attempt.taskId === taskId &&
				(sourceId === undefined || sourceId === attempt.id) &&
				(attempt.status !== "in_progress" || attempt.stage === "postmortem"),
			);
			if (!source) throw new Error("Choose a graded or finished attempt on this task.");
			const now = nowIso();
			const scheduled = upsertScheduledReattempt(current.reattempts.value, {
				id: `reattempt_${randomUUID()}`,
				taskId,
				trackId: task.trackId,
				sourceAttemptId: source.id,
				errorTags: parseErrorTags(record.errorTags ?? source.postmortem?.errorTags ?? [], task.trackId),
				nowIso: now,
				...parseReattemptDate(record, now),
			});
			stores.reattempts.write(expectedRevision, scheduled.records);
			const reattemptId = scheduled.record.id;
			emitChanged({ kind: "reattempts", taskId, trackId: task.trackId, reattemptId });
			const state = buildState(now);
			return { state, reattempt: state.reattempts.find((entry) => entry.id === reattemptId)! };
		}),
	);

	unregisters.push(
		ctx.handle("dismiss-reattempt", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(input, ["reattemptId", "expectedRevision"], "dismiss-reattempt");
			const reattemptId = requireNonEmptyId(record.reattemptId, "reattemptId", "dismiss-reattempt");
			const expectedRevision = requireExpectedRevision(record, "dismiss-reattempt");
			const current = stores.loadAll();
			const now = nowIso();
			const { records, dismissed } = dismissScheduledReattemptById(current.reattempts.value, reattemptId, now);
			stores.reattempts.write(expectedRevision, records);
			emitChanged({ kind: "reattempts", taskId: dismissed.taskId, trackId: dismissed.trackId, reattemptId });
			return { state: buildState(now) };
		}),
	);

	unregisters.push(
		ctx.handle("complete-attempt", (input): CompleteAttemptOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["attemptId", "outcome", "hintsUsed", "ioiDraft", "scratchpad", "notes", "subpartAnswers", "expectedRevision"],
				"complete-attempt",
			);
			const attemptId = requireNonEmptyId(record.attemptId, "attemptId", "complete-attempt");
			const outcome = record.outcome;
			if (outcome !== "solved" && outcome !== "partial" && outcome !== "abandoned") {
				throw new Error(
					'Invalid input for "complete-attempt": outcome must be "solved", "partial", or "abandoned".',
				);
			}
			if (record.hintsUsed !== undefined && typeof record.hintsUsed !== "number") {
				throw new Error('Invalid input for "complete-attempt": hintsUsed must be a number.');
			}
			const work = parseAttemptWork(record, "complete-attempt");
			const expectedRevision = requireExpectedRevision(record, "complete-attempt");
			const hintsUsed = record.hintsUsed;

			const result = mutateAttempt(
				attemptId,
				expectedRevision,
				({ attempt, task, nowIso: completedAt }) =>
					completeAttemptRecord(task, attempt, {
						outcome,
						...(hintsUsed !== undefined ? { hintsUsed } : {}),
						...work,
						completedAt,
					}),
			);
			searchCoach.cancelAttemptHint(attemptId);
			localRuns.get(attemptId)?.controller.abort();
			if (inFlightCritiques.has(attemptId)) searchCoach.cancelAttemptCritique(attemptId);
			return result;
		}),
	);

	unregisters.push(
		ctx.handle("start-parser-draft", async (input): Promise<StartParserDraftOutput> => {
			assertActive();
			if (!hasWorkers || typeof ctx.workers.start !== "function") {
				throw new Error("Olympiad Studio parser worker service is not available in this host.");
			}

			const record = requireInputObject(
				input,
				[
					"preferredTrackId",
					"sourceKind",
					"originFormat",
					"importedFileName",
					"preferredTier",
					"rawStatementMarkdown",
					"diagrams",
					"workspaceLinks",
					"sourceCitation",
					"spoilerVault",
					"sourceDraftId",
					"carrySpoiler",
					"requestId",
					"expectedRevision",
				],
				"start-parser-draft",
			);
			const preferredTrackId = requireTrackId(
				record.preferredTrackId,
				"start-parser-draft",
				"preferredTrackId",
			);
			const sourceKind = requireTaskSourceKind(record.sourceKind, "start-parser-draft");
			const originFormat = requireTaskOriginFormat(record.originFormat, "start-parser-draft");
			const preferredTier =
				record.preferredTier !== undefined
					? requireTierId(record.preferredTier, "start-parser-draft", "preferredTier")
					: undefined;
			if (preferredTier !== undefined && !isSourceKindAllowedForTier(preferredTier, sourceKind)) {
				throw new Error(
					`Tier ${preferredTier} requires a curated external olympiad task ("curated_external"); "${sourceKind}" is only permitted for Tiers T1-T2.`,
				);
			}
			if (
				typeof record.rawStatementMarkdown !== "string" ||
				record.rawStatementMarkdown.trim().length === 0 ||
				record.rawStatementMarkdown.length > MAX_PARSER_RAW_MARKDOWN_LENGTH
			) {
				throw new Error(
					`Invalid input for "start-parser-draft": rawStatementMarkdown must be a non-empty string of at most ${MAX_PARSER_RAW_MARKDOWN_LENGTH} characters.`,
				);
			}
			const rawStatementMarkdown = record.rawStatementMarkdown;
			const importedFileName = parseOptionalTrimmedBoundedString(
				record.importedFileName,
				"importedFileName",
				MAX_IMPORTED_FILE_NAME_LENGTH,
				"start-parser-draft",
				true,
			);
			const sourceCitation = parseOptionalTrimmedBoundedString(
				record.sourceCitation,
				"sourceCitation",
				MAX_TASK_CITATION_LENGTH,
				"start-parser-draft",
			);
			const diagrams = normalizeDiagramAttachments(
				record.diagrams as readonly TaskDiagramAttachment[] | undefined,
			);
			const workspaceLinks = normalizeWorkspaceLinks(
				record.workspaceLinks as TaskWorkspaceLinks | undefined,
				preferredTrackId,
			);
			const explicitSpoilerVault = normalizeSpoilerVault(
				record.spoilerVault as TaskSpoilerVault | undefined,
			);
			const sourceDraftId =
				record.sourceDraftId !== undefined
					? requireNonEmptyId(record.sourceDraftId, "sourceDraftId", "start-parser-draft")
					: undefined;
			const carrySpoiler = parseOptionalCarrySpoiler(record.carrySpoiler, "start-parser-draft");
			if (carrySpoiler !== undefined && sourceDraftId === undefined) {
				throw new Error(
					'Invalid input for "start-parser-draft": carrySpoiler requires sourceDraftId.',
				);
			}
			const requestId =
				parseOptionalTrimmedBoundedString(
					record.requestId,
					"requestId",
					MAX_REQUEST_ID_LENGTH,
					"start-parser-draft",
					true,
				) ?? randomUUID();
			const expectedRevision = requireExpectedRevision(record, "start-parser-draft");

			const priorStart = inFlightDraftStarts.get(requestId);
			if (priorStart) {
				await priorStart.catch(() => undefined);
				assertActive();
			}

			const executeStart = async (): Promise<StartParserDraftOutput> => {
				const catalog = await ctx.inference.catalog();
				assertActive();

				const current = stores.loadAll();
				const resolved = requireResolvedModelForRole("parser", current.settings.value, catalog);
				let sourceDraft: StoredParserDraftRecord | undefined;
				if (sourceDraftId !== undefined) {
					sourceDraft = current.drafts.value.find((entry) => entry.id === sourceDraftId);
					if (!sourceDraft) {
						throw new Error(`Source parser draft "${sourceDraftId}" not found.`);
					}
					if (
						sourceDraft.status !== "ready" &&
						sourceDraft.status !== "failed" &&
						sourceDraft.status !== "cancelled" &&
						sourceDraft.status !== "interrupted"
					) {
						throw new Error(
							`Source parser draft "${sourceDraftId}" cannot be replaced while its status is "${sourceDraft.status}".`,
						);
					}
				}
				const spoilerVault = sourceDraft
					? mergeDraftSpoilerVault(
							explicitSpoilerVault,
							sourceDraft.spoilerVault,
							carrySpoiler ?? { referenceSolution: true, markingScheme: true },
						)
					: explicitSpoilerVault;

				const requestHash = computeParserRequestHash({
					preferredTrackId,
					sourceKind,
					originFormat,
					...(importedFileName !== undefined ? { importedFileName } : {}),
					...(preferredTier !== undefined ? { preferredTier } : {}),
					rawStatementMarkdown,
					diagrams,
					...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
					...(sourceCitation !== undefined ? { sourceCitation } : {}),
					...(spoilerVault !== undefined ? { spoilerVault } : {}),
					model: {
						provider: resolved.spec.provider,
						id: resolved.spec.id,
						...(resolved.spec.thinkingLevel !== undefined
							? { thinkingLevel: resolved.spec.thinkingLevel as OlympiadThinkingLevel }
							: {}),
					},
				});

				const existingByRequest = current.drafts.value.find((draft) => draft.requestId === requestId);
				if (existingByRequest) {
					if (existingByRequest.requestHash !== requestHash) {
						throw new Error(
							`Conflicting parser draft requestId "${requestId}": an existing draft uses this requestId with a different payload or model.`,
						);
					}
					if (existingByRequest.status === "failed" || existingByRequest.status === "discarded") {
						throw new Error(
							`Parser draft for requestId "${requestId}" already ended with status "${existingByRequest.status}". Use a new requestId to start another parser run.`,
						);
					}
					return {
						state: buildState(),
						draft: toPublicParserDraftView(existingByRequest),
					};
				}

				if (current.drafts.revision !== expectedRevision) {
					throw new VersionConflictError("drafts.json", expectedRevision, current.drafts.revision);
				}

				const currentNowIso = nowIso();
				const draftId = `draft_${randomUUID()}`;
				const targetTaskId = `task_${randomUUID()}`;
				const draftRecord: StoredParserDraftRecord = {
					id: draftId,
					targetTaskId,
					requestId,
					requestHash,
					status: "queued",
					preferredTrackId,
					sourceKind,
					originFormat,
					...(importedFileName !== undefined ? { importedFileName } : {}),
					...(preferredTier !== undefined ? { preferredTier } : {}),
					rawStatementMarkdown,
					diagrams,
					...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
					...(sourceCitation !== undefined ? { sourceCitation } : {}),
					...(spoilerVault !== undefined ? { spoilerVault } : {}),
					createdAt: currentNowIso,
					updatedAt: currentNowIso,
				};

				const afterCreate = stores.drafts.write(expectedRevision, [...current.drafts.value, draftRecord]);

				const workerInput = buildParserWorkerInput({
					draftId,
					preferredTrackId,
					sourceKind,
					originFormat,
					...(importedFileName !== undefined ? { importedFileName } : {}),
					...(preferredTier !== undefined ? { preferredTier } : {}),
					syllabi: current.syllabus.value,
					rawStatementMarkdown,
				});
				const prompt = buildParserWorkerPrompt(workerInput);

				let workerTask: PluginTaskSnapshot;
				try {
					workerTask = ctx.workers.start(PARSER_WORKER_ID, {
						requestId,
						input: workerInput,
						prompt,
						model: resolved.spec,
						purpose: "user",
						maxTurns: PARSER_MAX_TURNS,
						timeoutMs: PARSER_TIMEOUT_MS,
						...(resolved.spec.provider === "antigravity" ? {} : { options: { maxRetries: 0 } }),
					});
				} catch (startError) {
					let accepted: PluginTaskSnapshot | undefined;
					try {
						accepted = ctx.workers
							.list()
							.find((task) => task.definitionId === PARSER_WORKER_ID && task.requestId === requestId);
					} catch {
						accepted = undefined;
					}
					if (!accepted) {
						try {
							const latestDrafts = stores.drafts.read();
							if (latestDrafts && latestDrafts.value.some((entry) => entry.id === draftId)) {
								stores.drafts.write(
									latestDrafts.revision,
									latestDrafts.value.filter((entry) => entry.id !== draftId),
								);
								emitChanged({ kind: "drafts", draftId });
							}
						} catch {
						}
						throw startError;
					}
					workerTask = accepted;
				}

				const updateIso = nowIso();
				let savedDraft: StoredParserDraftRecord;
				let shouldWatch = false;
				if (workerTask.status === "queued" || workerTask.status === "running") {
					savedDraft = {
						...draftRecord,
						workerTaskId: workerTask.id,
						status: workerTask.status,
						updatedAt: updateIso,
					};
					shouldWatch = true;
				} else {
					savedDraft = applyWorkerOutcomeToDraft(
						draftRecord,
						snapshotToWorkerOutcome(workerTask),
						current.syllabus.value,
						updateIso,
					);
				}

				const nextDraftsAfterStart = afterCreate.value
					.filter((entry) => sourceDraftId === undefined || entry.id !== sourceDraftId)
					.map((entry) => (entry.id === draftId ? savedDraft : entry));
				stores.drafts.write(afterCreate.revision, nextDraftsAfterStart);
				emitChanged({ kind: "drafts", draftId });

				if (shouldWatch) {
					watchDraft(draftId, workerTask.id);
				}

				const state = buildState();
				const latestDraft = state.drafts.find((entry) => entry.id === draftId) ?? toPublicParserDraftView(savedDraft);
				return {
					state,
					draft: latestDraft,
				};
			};

			const pending = executeStart();
			inFlightDraftStarts.set(requestId, pending);
			try {
				return await pending;
			} finally {
				if (inFlightDraftStarts.get(requestId) === pending) {
					inFlightDraftStarts.delete(requestId);
				}
			}
		}),
	);

	unregisters.push(
		ctx.handle("get-parser-draft", (input): GetParserDraftOutput => {
			assertActive();
			const record = requireInputObject(input, ["draftId"], "get-parser-draft");
			const draftId = requireNonEmptyId(record.draftId, "draftId", "get-parser-draft");
			const current = stores.loadAll();
			const draft = current.drafts.value.find((entry) => entry.id === draftId);
			if (!draft) {
				throw new Error(`Parser draft "${draftId}" not found.`);
			}
			return {
				draft: toPublicParserDraftView(draft),
			};
		}),
	);

	unregisters.push(
		ctx.handle("cancel-parser-draft", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["draftId", "expectedRevision"],
				"cancel-parser-draft",
			);
			const draftId = requireNonEmptyId(record.draftId, "draftId", "cancel-parser-draft");
			const expectedRevision = requireExpectedRevision(record, "cancel-parser-draft");

			const current = stores.loadAll();
			if (current.drafts.revision !== expectedRevision) {
				throw new VersionConflictError("drafts.json", expectedRevision, current.drafts.revision);
			}
			const draft = current.drafts.value.find((entry) => entry.id === draftId);
			if (!draft) {
				throw new Error(`Parser draft "${draftId}" not found.`);
			}
			if (draft.status !== "queued" && draft.status !== "running") {
				throw new Error(
					`Parser draft "${draftId}" is already ${draft.status} and cannot be cancelled.`,
				);
			}

			cancelDraftWorker(draft);

			const cancelled: StoredParserDraftRecord = {
				...draft,
				status: "cancelled",
				updatedAt: nowIso(),
			};
			delete cancelled.error;
			stores.drafts.write(
				expectedRevision,
				current.drafts.value.map((entry) => (entry.id === draftId ? cancelled : entry)),
			);
			emitChanged({ kind: "drafts", draftId });
			return { state: buildState() };
		}),
	);

	unregisters.push(
		ctx.handle("discard-parser-draft", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["draftId", "expectedRevision"],
				"discard-parser-draft",
			);
			const draftId = requireNonEmptyId(record.draftId, "draftId", "discard-parser-draft");
			const expectedRevision = requireExpectedRevision(record, "discard-parser-draft");

			const current = stores.loadAll();
			if (current.drafts.revision !== expectedRevision) {
				throw new VersionConflictError("drafts.json", expectedRevision, current.drafts.revision);
			}
			const draft = current.drafts.value.find((entry) => entry.id === draftId);
			if (!draft) {
				throw new Error(`Parser draft "${draftId}" not found.`);
			}
			if (draft.status === "committed" || draft.status === "discarded") {
				throw new Error(
					`Parser draft "${draftId}" is already ${draft.status} and cannot be discarded.`,
				);
			}

			if (draft.status === "queued" || draft.status === "running") {
				cancelDraftWorker(draft);
			}

			stores.drafts.write(
				expectedRevision,
				current.drafts.value.filter((entry) => entry.id !== draftId),
			);
			emitChanged({ kind: "drafts", draftId });
			return { state: buildState() };
		}),
	);

	unregisters.push(
		ctx.handle("commit-parser-draft", (input): CommitParserDraftOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				[
					"draftId",
					"trackId",
					"tier",
					"title",
					"statement",
					"subparts",
					"syllabusNodeIds",
					"diagrams",
					"workspaceLinks",
					"sourceKind",
					"sourceCitation",
					"soloMinutes",
					"spoilerVault",
					"carrySpoiler",
					"expectedDraftsRevision",
					"expectedTasksRevision",
				],
				"commit-parser-draft",
			);
			const draftId = requireNonEmptyId(record.draftId, "draftId", "commit-parser-draft");
			const trackId = requireTrackId(record.trackId, "commit-parser-draft");
			const tier = requireTierId(record.tier, "commit-parser-draft");
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "commit-parser-draft": title must be a string.');
			}
			if (typeof record.statement !== "string") {
				throw new Error('Invalid input for "commit-parser-draft": statement must be a string.');
			}
			const sourceKindOverride =
				record.sourceKind !== undefined
					? requireTaskSourceKind(record.sourceKind, "commit-parser-draft")
					: undefined;
			const syllabusNodeIdsInput = parseOptionalStringArray(
				record.syllabusNodeIds,
				"syllabusNodeIds",
				"commit-parser-draft",
			);
			if (record.soloMinutes !== undefined && !isValidNodeSoloMinutes(record.soloMinutes)) {
				throw new Error(`Invalid input for "commit-parser-draft": ${formatNodeSoloMinutesError()}`);
			}
			const expectedDraftsRevision = requireRevisionField(
				record,
				"expectedDraftsRevision",
				"commit-parser-draft",
			);
			const carrySpoiler = parseOptionalCarrySpoiler(record.carrySpoiler, "commit-parser-draft");
			const expectedTasksRevision = requireRevisionField(
				record,
				"expectedTasksRevision",
				"commit-parser-draft",
			);

			const current = stores.loadAll();
			const draft = current.drafts.value.find((entry) => entry.id === draftId);
			if (!draft) {
				throw new Error(`Parser draft "${draftId}" not found.`);
			}

			if (draft.status === "committed") {
				const existingTaskId = draft.committedTaskId ?? draft.targetTaskId;
				const existingTask = current.tasks.value.find((task) => task.id === existingTaskId);
				if (!existingTask) {
					throw new Error(
						`Parser draft "${draftId}" was already committed, but task "${existingTaskId}" is no longer present.`,
					);
				}
				return {
					state: buildState(),
					task: toPublicTaskView(existingTask, current.attempts.value),
					draft: toPublicParserDraftView(draft),
				};
			}

			if (
				draft.status !== "ready" &&
				draft.status !== "failed" &&
				draft.status !== "cancelled" &&
				draft.status !== "interrupted"
			) {
				throw new Error(
					`Parser draft "${draftId}" cannot be committed while its status is "${draft.status}".`,
				);
			}

			if (current.drafts.revision !== expectedDraftsRevision) {
				throw new VersionConflictError(
					"drafts.json",
					expectedDraftsRevision,
					current.drafts.revision,
				);
			}

			const currentNowIso = nowIso();
			let targetTask = current.tasks.value.find((task) => task.id === draft.targetTaskId);
			if (!targetTask) {
				if (current.tasks.revision !== expectedTasksRevision) {
					throw new VersionConflictError(
						"tasks.json",
						expectedTasksRevision,
						current.tasks.revision,
					);
				}

				const sourceKind = sourceKindOverride ?? draft.sourceKind;
				const soloMinutes = record.soloMinutes ?? current.settings.value.tierSoloMinutes[tier];
				const subparts =
					record.subparts !== undefined
						? (record.subparts as readonly TaskSubpart[])
						: (draft.proposal?.subparts ?? []);
				const syllabusNodeIds =
					syllabusNodeIdsInput !== undefined
						? syllabusNodeIdsInput
						: draft.proposal && draft.proposal.suggestedTrackId === trackId
							? draft.proposal.syllabusNodeIds
							: [];
				const diagrams =
					record.diagrams !== undefined
						? (record.diagrams as readonly TaskDiagramAttachment[])
						: draft.diagrams;
				const workspaceLinks =
					record.workspaceLinks === null
						? undefined
						: record.workspaceLinks !== undefined
							? (record.workspaceLinks as TaskWorkspaceLinks)
							: draft.workspaceLinks;
				const sourceCitation =
					record.sourceCitation === null
						? undefined
						: record.sourceCitation !== undefined
							? (record.sourceCitation as string)
							: (draft.sourceCitation ?? draft.proposal?.suggestedSourceCitation);
				const normalizedExplicitVault =
					record.spoilerVault === undefined
						? undefined
						: record.spoilerVault === null
							? null
							: normalizeSpoilerVault(record.spoilerVault as TaskSpoilerVault);
				const spoilerVault =
					carrySpoiler !== undefined
						? mergeDraftSpoilerVault(normalizedExplicitVault, draft.spoilerVault, carrySpoiler)
						: normalizedExplicitVault === undefined
							? draft.spoilerVault
							: normalizedExplicitVault === null
								? undefined
								: normalizedExplicitVault;

				targetTask = createTaskRecord({
					id: draft.targetTaskId,
					trackId,
					tier,
					title: record.title,
					statement: record.statement,
					subparts,
					syllabusNodeIds,
					diagrams,
					...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
					sourceKind,
					originFormat: draft.originFormat,
					...(sourceCitation !== undefined ? { sourceCitation } : {}),
					...(draft.importedFileName !== undefined ? { importedFileName: draft.importedFileName } : {}),
					soloMinutes,
					...(spoilerVault !== undefined ? { spoilerVault } : {}),
					createdAt: currentNowIso,
					syllabi: current.syllabus.value,
				});

				stores.tasks.write(expectedTasksRevision, [...current.tasks.value, targetTask]);
			}

			const committedDraft: StoredParserDraftRecord = {
				...draft,
				status: "committed",
				committedTaskId: targetTask.id,
				diagrams: [],
				updatedAt: currentNowIso,
			};
			delete committedDraft.spoilerVault;

			stores.drafts.write(
				expectedDraftsRevision,
				current.drafts.value.map((entry) => (entry.id === draftId ? committedDraft : entry)),
			);

			emitChanged({ kind: "tasks", trackId: targetTask.trackId, taskId: targetTask.id });
			emitChanged({ kind: "drafts", draftId });
			const state = buildState();
			return {
				state,
				task: toPublicTaskView(targetTask, current.attempts.value),
				draft: toPublicParserDraftView(committedDraft),
			};
		}),
	);

	function readPlacementStore(current: LoadedOlympiadStores): PlacementStoreValue {
		return reconcilePlacementStore(current.placement.value ?? emptyPlacementStoreValue(), current.syllabus.value);
	}

	function writePlacementStore(expectedRevision: number, value: PlacementStoreValue): void {
		stores.placement.write(expectedRevision, value);
	}

	function publicTasksOf(current: LoadedOlympiadStores) {
		return current.tasks.value.map((task) => toPublicTaskView(task, current.attempts.value));
	}

	function requireBranch(syllabi: SyllabiByTrack, trackId: TrackId, branchNodeId: string, operation: string): SyllabusNode {
		const branch = findSyllabusNode(syllabi[trackId], branchNodeId);
		if (!branch) {
			throw new Error(`Invalid input for "${operation}": syllabus node "${branchNodeId}" was not found on ${trackId}.`);
		}
		return branch;
	}

	function findActiveRunById(
		store: PlacementStoreValue,
		runId: string,
	): AwaitingPlacementRun | undefined {
		for (const trackId of TRACK_IDS) {
			const run = store.activeRuns[trackId];
			if (run?.id === runId) return run;
		}
		return undefined;
	}

	async function authorStoredCheck(input: {
		trackId: TrackId;
		branch: SyllabusNode;
		probeTier: StoredPlacementCheck["probeTier"];
		checkIndex: StoredPlacementCheck["index"];
		prior: AwaitingPlacementRun["checks"];
		graph: ReturnType<typeof buildPlacementGraphContext>;
	}): Promise<StoredPlacementCheck> {
		const authored = await placementCoach.authorCheck({
			trackId: input.trackId,
			branch: input.branch,
			probeTier: input.probeTier,
			checkIndex: input.checkIndex,
			prior: input.prior
				.filter((check) => check.outcome !== null && check.feedback !== null)
				.map((check) => ({
					id: check.id,
					index: check.index,
					probeTier: check.probeTier,
					prompt: check.prompt,
					outcome: check.outcome!,
					feedback: check.feedback!,
				})),
			graph: input.graph,
			signal: ctx.signal,
		});
		return {
			id: `check_${randomUUID().replace(/-/g, "")}`,
			index: input.checkIndex,
			probeTier: input.probeTier,
			skillFocus: authored.skillFocus,
			prompt: authored.prompt,
			scoringKey: authored.scoringKey,
			graphPropositionIds: authored.graphPropositionIds,
			authoredAt: nowIso(),
			answer: null,
			outcome: null,
			feedback: null,
			scoredAt: null,
		};
	}

	function toPublicRun(
		run: AwaitingPlacementRun | CompletedPlacementRun,
		current: LoadedOlympiadStores,
		branchTitle: string,
	) {
		if (run.status === "awaiting_answer") {
			return toPublicPlacementRun(run, branchTitle);
		}
		return toPublicPlacementRun(
			run,
			branchTitle,
			buildPlacementSummary({
				placement: run.placement,
				checks: run.checks,
				tasks: publicTasksOf(current),
				syllabi: current.syllabus.value,
				branchTitle,
			}),
		);
	}

	unregisters.push(
		ctx.handle("start-placement", async (input): Promise<StartPlacementOutput> => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "branchNodeId", "expectedRevision"],
				"start-placement",
			);
			const trackId = requireTrackId(record.trackId, "start-placement");
			const branchNodeId = requireNonEmptyId(record.branchNodeId, "branchNodeId", "start-placement");
			if (!isValidNodeId(branchNodeId)) {
				throw new Error('Invalid input for "start-placement": branchNodeId must be a valid syllabus node id.');
			}
			const expectedRevision = requireExpectedRevision(record, "start-placement");
			if (inFlightPlacement.has(trackId)) {
				throw new Error(`Diagnostic Placement is already in progress for ${trackId}.`);
			}

			const current = stores.loadAll();
			if (current.placement.revision !== expectedRevision) {
				throw new VersionConflictError("placement.json", expectedRevision, current.placement.revision);
			}
			const branch = requireBranch(current.syllabus.value, trackId, branchNodeId, "start-placement");
			const store = readPlacementStore(current);
			const active = store.activeRuns[trackId];
			if (active) {
				if (active.branchNodeId === branchNodeId) {
					return {
						state: buildState(),
						run: toPublicRun(active, current, branch.title),
					};
				}
				throw new Error(
					`Diagnostic Placement is already running on "${active.branchNodeId}". Cancel that run before starting another branch.`,
				);
			}

			inFlightPlacement.add(trackId);
			try {
				const graph = buildPlacementGraphContext(ctx.learning.graph(), trackId, branch);
				const firstCheck = await authorStoredCheck({
					trackId,
					branch,
					probeTier: "T1",
					checkIndex: 1,
					prior: [],
					graph,
				});
				assertActive();
				const latest = stores.loadAll();
				if (latest.placement.revision !== expectedRevision) {
					throw new VersionConflictError("placement.json", expectedRevision, latest.placement.revision);
				}
				const run = createAwaitingRun({
					id: `run_${randomUUID().replace(/-/g, "")}`,
					trackId,
					branchNodeId,
					firstCheck,
					now: nowIso(),
				});
				const nextStore: PlacementStoreValue = {
					placements: readPlacementStore(latest).placements,
					activeRuns: {
						...readPlacementStore(latest).activeRuns,
						[trackId]: run,
					},
				};
				writePlacementStore(expectedRevision, nextStore);
				emitChanged({ kind: "placement", trackId, branchNodeId, runId: run.id });
				const state = buildState();
				return { state, run: toPublicRun(run, latest, branch.title) };
			} finally {
				inFlightPlacement.delete(trackId);
			}
		}),
	);

	unregisters.push(
		ctx.handle("submit-placement-answer", async (input): Promise<SubmitPlacementAnswerOutput> => {
			assertActive();
			const record = requireInputObject(
				input,
				["runId", "checkId", "answer", "expectedRevision"],
				"submit-placement-answer",
			);
			const runId = requireNonEmptyId(record.runId, "runId", "submit-placement-answer");
			const checkId = requireNonEmptyId(record.checkId, "checkId", "submit-placement-answer");
			if (typeof record.answer !== "string") {
				throw new Error('Invalid input for "submit-placement-answer": answer must be a string.');
			}
			const answer = record.answer.trim();
			if (answer.length === 0 || answer.length > PLACEMENT_ANSWER_MAX_LENGTH) {
				throw new Error(
					`Invalid input for "submit-placement-answer": answer must be 1-${PLACEMENT_ANSWER_MAX_LENGTH} characters.`,
				);
			}
			const expectedRevision = requireExpectedRevision(record, "submit-placement-answer");

			const current = stores.loadAll();
			if (current.placement.revision !== expectedRevision) {
				throw new VersionConflictError("placement.json", expectedRevision, current.placement.revision);
			}
			const store = readPlacementStore(current);
			const active = findActiveRunById(store, runId);
			if (!active) {
				throw new Error(`Diagnostic Placement run "${runId}" was not found.`);
			}
			const branch = requireBranch(
				current.syllabus.value,
				active.trackId,
				active.branchNodeId,
				"submit-placement-answer",
			);
			const existing = active.checks.find((check) => check.id === checkId);
			if (existing?.outcome !== null && existing !== undefined) {
				return {
					state: buildState(),
					run: toPublicRun(active, current, branch.title),
				};
			}
			if (active.openCheck.id !== checkId) {
				throw new Error(`Placement check "${checkId}" is not the open check.`);
			}
			if (inFlightPlacement.has(active.trackId)) {
				throw new Error(`Diagnostic Placement is already in progress for ${active.trackId}.`);
			}

			inFlightPlacement.add(active.trackId);
			try {
				const graph = buildPlacementGraphContext(ctx.learning.graph(), active.trackId, branch);
				const scored = await placementCoach.scoreAnswer({
					trackId: active.trackId,
					branch,
					check: active.openCheck,
					answer,
					graph,
					signal: ctx.signal,
				});
				assertActive();

				const scoredPreview = {
					...active.openCheck,
					answer,
					outcome: scored.outcome,
					feedback: scored.feedback,
					scoredAt: nowIso(),
				};
				const previewChecks = active.checks.map((check) =>
					check.id === scoredPreview.id ? scoredPreview : check,
				);
				const previewBracket = applyCheckToBracket(
					active.bracket,
					active.openCheck.probeTier,
					scored.outcome,
				);
				const checksCompleted = previewChecks.filter((check) => check.outcome !== null).length;
				let nextCheck: StoredPlacementCheck | null = null;
				if (!shouldCompleteRun(checksCompleted, previewBracket)) {
					nextCheck = await authorStoredCheck({
						trackId: active.trackId,
						branch,
						probeTier: nextProbeTier(previewBracket, checksCompleted),
						checkIndex: (checksCompleted + 1) as StoredPlacementCheck["index"],
						prior: previewChecks,
						graph,
					});
				}

				const latest = stores.loadAll();
				if (latest.placement.revision !== expectedRevision) {
					throw new VersionConflictError("placement.json", expectedRevision, latest.placement.revision);
				}
				const latestStore = readPlacementStore(latest);
				const latestRun = findActiveRunById(latestStore, runId);
				if (!latestRun) {
					throw new Error(`Diagnostic Placement run "${runId}" was not found.`);
				}
				const applied = applyScoredAnswer({
					run: latestRun,
					checkId,
					answer,
					scored,
					nextCheck,
					now: nowIso(),
					tasks: publicTasksOf(latest),
					syllabi: latest.syllabus.value,
					branchTitle: branch.title,
				});

				let nextStore: PlacementStoreValue = {
					placements: latestStore.placements,
					activeRuns: { ...latestStore.activeRuns },
				};
				if (applied.status === "completed") {
					nextStore = upsertBranchPlacement(nextStore, applied.placement);
					const { [applied.trackId]: _removed, ...remaining } = nextStore.activeRuns;
					nextStore = { placements: nextStore.placements, activeRuns: remaining };
				} else {
					nextStore = {
						placements: nextStore.placements,
						activeRuns: { ...nextStore.activeRuns, [applied.trackId]: applied },
					};
				}
				writePlacementStore(expectedRevision, nextStore);
				emitChanged({
					kind: "placement",
					trackId: applied.trackId,
					branchNodeId: applied.branchNodeId,
					runId: applied.id,
				});
				const state = buildState();
				return { state, run: toPublicRun(applied, latest, branch.title) };
			} finally {
				inFlightPlacement.delete(active.trackId);
			}
		}),
	);

	unregisters.push(
		ctx.handle("cancel-placement", (input): CancelPlacementOutput => {
			assertActive();
			const record = requireInputObject(input, ["runId", "expectedRevision"], "cancel-placement");
			const runId = requireNonEmptyId(record.runId, "runId", "cancel-placement");
			const expectedRevision = requireExpectedRevision(record, "cancel-placement");
			const current = stores.loadAll();
			if (current.placement.revision !== expectedRevision) {
				throw new VersionConflictError("placement.json", expectedRevision, current.placement.revision);
			}
			const store = readPlacementStore(current);
			const active = findActiveRunById(store, runId);
			if (!active) {
				throw new Error(`Diagnostic Placement run "${runId}" was not found.`);
			}
			cancelAwaitingRun(active, nowIso());
			const { [active.trackId]: _removed, ...remaining } = store.activeRuns;
			writePlacementStore(expectedRevision, {
				placements: store.placements,
				activeRuns: remaining,
			});
			emitChanged({
				kind: "placement",
				trackId: active.trackId,
				branchNodeId: active.branchNodeId,
				runId: active.id,
			});
			return { state: buildState() };
		}),
	);

	unregisters.push(
		ctx.handle("approve-local-verification", (input): LocalVerificationDecisionOutput => {
			assertActive();
			const record = requireInputObject(input, ["approvalId"], "approve-local-verification");
			const approvalId = requireNonEmptyId(record.approvalId, "approvalId", "approve-local-verification");
			verificationGate.approve(approvalId);
			return { pending: null };
		}),
	);

	unregisters.push(
		ctx.handle("deny-local-verification", (input): LocalVerificationDecisionOutput => {
			assertActive();
			const record = requireInputObject(input, ["approvalId"], "deny-local-verification");
			const approvalId = requireNonEmptyId(record.approvalId, "approvalId", "deny-local-verification");
			verificationGate.deny(approvalId);
			return { pending: null };
		}),
	);

	unregisters.push(
		ctx.handle("cancel-warmup-generation", (input): CancelWarmupGenerationOutput => {
			assertActive();
			const record = requireInputObject(input, ["generationId"], "cancel-warmup-generation");
			const generationId = requireNonEmptyId(record.generationId, "generationId", "cancel-warmup-generation");
			if (activeWarmupGenerationId !== generationId || !activeWarmupController) {
				return { cancelled: false };
			}
			verificationGate.cancelOwner({ kind: "warmup", generationId });
			activeWarmupController.abort();
			return { cancelled: true };
		}),
	);

	unregisters.push(
		ctx.handle("generate-warmup-task", async (input): Promise<GenerateWarmupTaskOutput> => {
			assertActive();
			const operation = "generate-warmup-task";
			const record = requireInputObject(
				input,
				["trackId", "tier", "syllabusNodeId", "focus", "expectedRevision"],
				operation,
			);
			const allowed = assertWarmupGenerationAllowed({
				trackId: record.trackId,
				tier: record.tier,
				syllabusNodeId: record.syllabusNodeId,
			});
			const expectedRevision = requireExpectedRevision(record, operation);
			if (record.focus !== undefined && typeof record.focus !== "string") {
				throw new Error('Invalid input for "generate-warmup-task": focus must be a string.');
			}
			if (activeWarmupGenerationId) {
				throw new Error("A warm-up generation is already in progress.");
			}
			const current = stores.loadAll();
			if (current.tasks.revision !== expectedRevision) {
				throw new VersionConflictError("tasks.json", expectedRevision, current.tasks.revision);
			}
			const node = findSyllabusNode(current.syllabus.value[allowed.trackId], allowed.syllabusNodeId);
			if (!node) {
				throw new Error(
					`Syllabus node "${allowed.syllabusNodeId}" was not found in Track ${allowed.trackId}.`,
				);
			}

			const generationId = `warmup_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
			const controller = new AbortController();
			activeWarmupGenerationId = generationId;
			activeWarmupController = controller;
			warmupObservations.set(generationId, []);
			emitChanged({ kind: "verification" });
			const runSignal = AbortSignal.any([ctx.signal, controller.signal]);

			try {
				const catalog = await ctx.inference.catalog();
				assertActive();
				const coachModel = requireResolvedModelForRole("coach", current.settings.value, catalog);
				const completion = await ctx.inference.complete({
					model: coachModel.spec,
					purpose: "user",
					signal: runSignal,
					context: {
						systemPrompt:
							"You generate original olympiad warm-up tasks. Return only JSON. Never include the reference solution in the statement.",
						messages: [
							{
							role: "user",
							timestamp: Date.now(),
							content: buildWarmupGeneratorPrompt({
									trackId: allowed.trackId,
									tier: allowed.tier,
									syllabusNodeId: allowed.syllabusNodeId,
									syllabusTitle: node.title,
									...(typeof record.focus === "string" && record.focus.trim()
										? { focus: record.focus.trim() }
										: {}),
								}),
							},
						],
					},
				});
				if (runSignal.aborted) {
					throw new DOMException("Warm-up generation was cancelled.", "AbortError");
				}
				const textBlock = completion.content.find((block) => block.type === "text");
				const draft = parseGeneratedWarmupDraft(textBlock && "text" in textBlock ? textBlock.text : "");

				const settings = normalizeStoredSettings(stores.loadAll().settings.value);
				let generationVerification: {
					status: "skipped_off" | "not_applicable" | "ran";
					observations: VerificationObservation[];
				};
				if (!settings.localVerifier?.enabled) {
					generationVerification = { status: "skipped_off", observations: [] };
				} else if (!draft.checkScript) {
					generationVerification = { status: "not_applicable", observations: [] };
				} else {
					const observation = await verificationGate.requestRun(
						{
							owner: { kind: "warmup", generationId },
							runtime: draft.checkRuntime ?? "python",
							script: draft.checkScript,
							purpose: "Warm-up generation check",
						},
						runSignal,
					);
					const observations = warmupObservations.get(generationId) ?? [];
					const verified =
						observation.spawned &&
						observation.process?.status === "exited" &&
						observation.process.exitCode === 0;
					if (!verified) {
						throw new Error("Warm-up local verification did not succeed.");
					}
					generationVerification = {
						status: "ran",
						observations,
					};
				}

				const latest = stores.loadAll();
				if (latest.tasks.revision !== expectedRevision) {
					throw new VersionConflictError("tasks.json", expectedRevision, latest.tasks.revision);
				}
				const createdAt = nowIso();
				const taskRecord = createTaskRecord({
					id: `task_${randomUUID()}`,
					trackId: allowed.trackId,
					tier: allowed.tier,
					title: draft.title,
					statement: draft.statement,
					subparts: draft.subparts,
					syllabusNodeIds: [allowed.syllabusNodeId],
					sourceKind: "ai_generated",
					originFormat: "ai_generated",
					soloMinutes: latest.settings.value.tierSoloMinutes[allowed.tier],
					spoilerVault: {
						referenceSolution: draft.referenceSolution,
						...(draft.markingScheme !== undefined ? { markingScheme: draft.markingScheme } : {}),
					},
					generationVerification,
					createdAt,
					syllabi: latest.syllabus.value,
				});
				stores.tasks.write(expectedRevision, [...latest.tasks.value, taskRecord]);
				emitChanged({ kind: "tasks", trackId: taskRecord.trackId, taskId: taskRecord.id });
				return {
					state: buildState(),
					task: toPublicTaskView(taskRecord, latest.attempts.value),
				};
			} finally {
				warmupObservations.delete(generationId);
				if (activeWarmupGenerationId === generationId) {
					activeWarmupGenerationId = null;
					activeWarmupController = null;
				}
				emitChanged({ kind: "verification" });
			}
		}),
	);

	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		searchCoach.dispose();
		verificationGate.dispose();
		activeWarmupController?.abort();
		for (const run of localRuns.values()) run.controller.abort();
		localRuns.clear();
		inFlightHints.clear();
		inFlightCritiques.clear();
		unlockTokens.clear();
		inFlightDraftStarts.clear();
		for (const cleanupWatcher of [...activeDraftWatchers.values()]) {
			cleanupWatcher();
		}
		activeDraftWatchers.clear();
		for (const unregister of unregisters.splice(0).reverse()) {
			unregister();
		}
	};

	ctx.cleanup(dispose);
	return dispose;
}
