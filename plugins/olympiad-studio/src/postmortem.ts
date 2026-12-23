import type { AttemptProvenance, AttemptRecord } from "./attempts.ts";
import {
	findSyllabusNode,
	isPlainObject,
	isTrackId,
	isValidNodeId,
	type SyllabiByTrack,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { isValidIsoTimestamp } from "./media.ts";
import type { NodeReadinessSummary } from "./readiness.ts";
import type { PublicTaskView, StoredTaskRecord } from "./tasks.ts";

export const ERROR_TAXONOMY_TAGS = [
	"missing_lemma",
	"search_dead_end",
	"physics_modeling",
	"algebra_dimensional_slip",
	"proof_rigor_gap",
	"case_analysis_omission",
	"conceptual_gap",
	"time_management",
	"complexity_tle",
	"implementation_bug",
	"experiment_metric_flaw",
] as const;
export type ErrorTaxonomyTag = (typeof ERROR_TAXONOMY_TAGS)[number];

export const MAX_POSTMORTEM_ERROR_TAGS = ERROR_TAXONOMY_TAGS.length;
export const MAX_POSTMORTEM_REFLECTION_LENGTH = 4_000;
export const MAX_POSTMORTEM_GAP_SUMMARY_LENGTH = 1_000;
export const MAX_REATTEMPT_REASON_LENGTH = 500;

export const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const REATTEMPT_STATUSES = ["scheduled", "completed", "dismissed"] as const;
export type ReattemptStatus = (typeof REATTEMPT_STATUSES)[number];

export const REATTEMPT_DUE_STATES = ["overdue", "due_today", "upcoming"] as const;
export type ReattemptDueState = (typeof REATTEMPT_DUE_STATES)[number];

export interface ErrorTaxonomyEntry {
	readonly tag: ErrorTaxonomyTag;
	readonly label: string;
	readonly description: string;
	readonly tracks: readonly TrackId[];
	readonly defaultHandoffMode: "teach" | "practice";
}

export const ERROR_TAXONOMY_CATALOG: readonly ErrorTaxonomyEntry[] = Object.freeze([
	Object.freeze({
		tag: "missing_lemma" as const,
		label: "Missing lemma",
		description:
			"Needed a pivotal intermediate theorem, invariant, or standard lemma that was not recalled or proved.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "teach" as const,
	}),
	Object.freeze({
		tag: "search_dead_end" as const,
		label: "Search dead-end",
		description:
			"Invested too long in an unproductive transformation, construction, or heuristic instead of pivoting.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "physics_modeling" as const,
		label: "Physics modeling",
		description:
			"Set up an incorrect physical model, constraint, coordinate system, approximation, or conservation law.",
		tracks: Object.freeze(["IPhO"] as const),
		defaultHandoffMode: "teach" as const,
	}),
	Object.freeze({
		tag: "algebra_dimensional_slip" as const,
		label: "Algebra / dimensional slip",
		description:
			"Introduced a sign, algebraic manipulation, units, or dimensional consistency slip during derivation.",
		tracks: Object.freeze(["IMO", "IPhO", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "proof_rigor_gap" as const,
		label: "Proof rigor gap",
		description:
			"Left a logical jump, unjustified claim, or hidden assumption in the written proof or derivation.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "case_analysis_omission" as const,
		label: "Case analysis / boundary omission",
		description:
			"Missed an edge case, degenerate configuration, boundary condition, or equality case.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "conceptual_gap" as const,
		label: "Conceptual foundation gap",
		description:
			"Underlying theory, definition, or principle was not solid enough to build an independent argument.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "teach" as const,
	}),
	Object.freeze({
		tag: "time_management" as const,
		label: "Time management",
		description:
			"Exhausted solo budget or misallocated time across exploration, sub-parts, and final write-up.",
		tracks: Object.freeze(["IMO", "IPhO", "IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "complexity_tle" as const,
		label: "Complexity / TLE",
		description:
			"Algorithmic time or memory complexity exceeded contest limits for larger subtasks.",
		tracks: Object.freeze(["IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "implementation_bug" as const,
		label: "Implementation bug",
		description:
			"Core approach was right but failed due to indexing, precision, overflow, or coding mistakes.",
		tracks: Object.freeze(["IOI", "IAIO"] as const),
		defaultHandoffMode: "practice" as const,
	}),
	Object.freeze({
		tag: "experiment_metric_flaw" as const,
		label: "Experiment / metric flaw",
		description:
			"Validation split, objective alignment, leakage control, or evaluation metric analysis was flawed.",
		tracks: Object.freeze(["IAIO"] as const),
		defaultHandoffMode: "teach" as const,
	}),
]);

export const ERROR_TAXONOMY_BY_TAG: Readonly<Record<ErrorTaxonomyTag, ErrorTaxonomyEntry>> =
	Object.freeze({
		missing_lemma: ERROR_TAXONOMY_CATALOG[0]!,
		search_dead_end: ERROR_TAXONOMY_CATALOG[1]!,
		physics_modeling: ERROR_TAXONOMY_CATALOG[2]!,
		algebra_dimensional_slip: ERROR_TAXONOMY_CATALOG[3]!,
		proof_rigor_gap: ERROR_TAXONOMY_CATALOG[4]!,
		case_analysis_omission: ERROR_TAXONOMY_CATALOG[5]!,
		conceptual_gap: ERROR_TAXONOMY_CATALOG[6]!,
		time_management: ERROR_TAXONOMY_CATALOG[7]!,
		complexity_tle: ERROR_TAXONOMY_CATALOG[8]!,
		implementation_bug: ERROR_TAXONOMY_CATALOG[9]!,
		experiment_metric_flaw: ERROR_TAXONOMY_CATALOG[10]!,
	});

export interface AttemptPostmortemRecord {
	readonly errorTags: readonly ErrorTaxonomyTag[];
	readonly reflection: string;
	readonly keyGapSummary?: string;
	readonly scheduledReattemptDueDate?: string;
	readonly recordedAt: string;
	readonly updatedAt: string;
}

export interface ScheduledReattemptRecord {
	readonly id: string;
	readonly taskId: string;
	readonly trackId: TrackId;
	readonly sourceAttemptId: string;
	readonly dueDate: string;
	readonly reason: string;
	readonly errorTags: readonly ErrorTaxonomyTag[];
	readonly status: ReattemptStatus;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly resolvedAt?: string;
	readonly resolvedByAttemptId?: string;
}

export interface ScheduledReattemptView {
	readonly id: string;
	readonly taskId: string;
	readonly trackId: TrackId;
	readonly taskTitle: string;
	readonly taskTier: TierId;
	readonly sourceAttemptId: string;
	readonly dueDate: string;
	readonly dueState: ReattemptDueState;
	readonly isDue: boolean;
	readonly daysUntilDue: number;
	readonly reason: string;
	readonly errorTags: readonly ErrorTaxonomyTag[];
	readonly nextAttemptProvenance: AttemptProvenance;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface UpsertScheduledReattemptInput {
	readonly id: string;
	readonly taskId: string;
	readonly trackId: TrackId;
	readonly sourceAttemptId: string;
	readonly dueDate: string;
	readonly reason?: string;
	readonly errorTags?: readonly ErrorTaxonomyTag[];
	readonly nowIso: string;
}

export interface ResolveScheduledReattemptParams {
	readonly taskId: string;
	readonly status: "completed" | "dismissed";
	readonly resolvedAt: string;
	readonly resolvedByAttemptId?: string;
}

export interface HandoffDraftContext {
	readonly trackId: TrackId;
	readonly tier: TierId;
	readonly taskTitle?: string;
	readonly syllabusTitles: readonly string[];
	readonly errorTags: readonly ErrorTaxonomyTag[];
	readonly keyGapSummary?: string;
	readonly reflection?: string;
	readonly scoreSummary?: string;
	readonly gapHighlights?: readonly string[];
	readonly readinessLabel?: string;
	readonly readinessRationale?: string;
}

export interface HostOpenDraftPayload {
	readonly mode: "teach" | "practice";
	readonly text: string;
}

const ERROR_TAXONOMY_TAG_SET: ReadonlySet<string> = new Set(ERROR_TAXONOMY_TAGS);
const REATTEMPT_STATUS_SET: ReadonlySet<string> = new Set(REATTEMPT_STATUSES);

const MS_PER_DAY = 86_400_000;

const POSTMORTEM_REQUIRED_KEYS = ["errorTags", "reflection", "recordedAt", "updatedAt"] as const;
const POSTMORTEM_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...POSTMORTEM_REQUIRED_KEYS,
	"keyGapSummary",
	"scheduledReattemptDueDate",
]);

const REATTEMPT_REQUIRED_KEYS = [
	"id",
	"taskId",
	"trackId",
	"sourceAttemptId",
	"dueDate",
	"reason",
	"errorTags",
	"status",
	"createdAt",
	"updatedAt",
] as const;
const REATTEMPT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...REATTEMPT_REQUIRED_KEYS,
	"resolvedAt",
	"resolvedByAttemptId",
]);

export function isErrorTaxonomyTag(value: unknown): value is ErrorTaxonomyTag {
	return typeof value === "string" && ERROR_TAXONOMY_TAG_SET.has(value);
}

export function isReattemptStatus(value: unknown): value is ReattemptStatus {
	return typeof value === "string" && REATTEMPT_STATUS_SET.has(value);
}

export function getErrorTaxonomyForTrack(trackId: TrackId): readonly ErrorTaxonomyEntry[] {
	return ERROR_TAXONOMY_CATALOG.filter((entry) => entry.tracks.includes(trackId));
}

export function normalizeErrorTaxonomyTags(tags: unknown): ErrorTaxonomyTag[] {
	if (!Array.isArray(tags)) {
		throw new Error("errorTags must be an array.");
	}
	if (tags.length > MAX_POSTMORTEM_ERROR_TAGS) {
		throw new Error(`errorTags may contain at most ${MAX_POSTMORTEM_ERROR_TAGS} tags.`);
	}
	const seen = new Set<ErrorTaxonomyTag>();
	const normalized: ErrorTaxonomyTag[] = [];
	for (const raw of tags) {
		if (!isErrorTaxonomyTag(raw)) {
			throw new Error(
				`Invalid error taxonomy tag "${String(raw)}". Expected one of: ${ERROR_TAXONOMY_TAGS.join(", ")}.`,
			);
		}
		if (!seen.has(raw)) {
			seen.add(raw);
			normalized.push(raw);
		}
	}
	return normalized;
}

function isValidStoredErrorTagArray(value: unknown): value is ErrorTaxonomyTag[] {
	if (!Array.isArray(value) || value.length > MAX_POSTMORTEM_ERROR_TAGS) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isErrorTaxonomyTag(item) || seen.has(item)) return false;
		seen.add(item);
	}
	return true;
}

function parseCalendarDateParts(value: string): { year: number; month: number; day: number } | null {
	if (!CALENDAR_DATE_PATTERN.test(value)) return null;
	const year = Number(value.slice(0, 4));
	const month = Number(value.slice(5, 7));
	const day = Number(value.slice(8, 10));
	if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
	const dt = new Date(0);
	dt.setUTCFullYear(year, month - 1, day);
	dt.setUTCHours(0, 0, 0, 0);
	if (
		dt.getUTCFullYear() !== year ||
		dt.getUTCMonth() !== month - 1 ||
		dt.getUTCDate() !== day
	) {
		return null;
	}
	return { year, month, day };
}

function calendarDateToUtcMs(date: string): number {
	const parts = parseCalendarDateParts(date);
	if (!parts) {
		throw new Error(`Invalid calendar date "${String(date)}". Expected valid YYYY-MM-DD.`);
	}
	const dt = new Date(0);
	dt.setUTCFullYear(parts.year, parts.month - 1, parts.day);
	dt.setUTCHours(0, 0, 0, 0);
	return dt.getTime();
}

function formatUtcDate(dt: Date): string {
	const year = String(dt.getUTCFullYear()).padStart(4, "0");
	const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
	const day = String(dt.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function isValidCalendarDate(value: unknown): value is string {
	return typeof value === "string" && parseCalendarDateParts(value) !== null;
}

export function isoToCalendarDate(iso: string): string {
	if (!isValidIsoTimestamp(iso)) {
		throw new Error(`Invalid ISO-8601 timestamp "${String(iso)}".`);
	}
	return formatUtcDate(new Date(Date.parse(iso)));
}

export function addDaysToCalendarDate(date: string, days: number): string {
	if (typeof days !== "number" || !Number.isSafeInteger(days)) {
		throw new Error("days must be a safe integer.");
	}
	const nextMs = calendarDateToUtcMs(date) + days * MS_PER_DAY;
	const dt = new Date(nextMs);
	const year = dt.getUTCFullYear();
	if (!Number.isFinite(nextMs) || year < 1 || year > 9999) {
		throw new Error("Resulting calendar date is out of supported range (0001-01-01 to 9999-12-31).");
	}
	return formatUtcDate(dt);
}

export function diffCalendarDays(fromDate: string, toDate: string): number {
	const fromMs = calendarDateToUtcMs(fromDate);
	const toMs = calendarDateToUtcMs(toDate);
	return Math.round((toMs - fromMs) / MS_PER_DAY);
}

export function isValidAttemptPostmortemRecord(value: unknown): value is AttemptPostmortemRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!POSTMORTEM_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of POSTMORTEM_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const {
		errorTags,
		reflection,
		keyGapSummary,
		scheduledReattemptDueDate,
		recordedAt,
		updatedAt,
	} = value;

	if (!isValidStoredErrorTagArray(errorTags)) return false;
	if (typeof reflection !== "string" || reflection.length > MAX_POSTMORTEM_REFLECTION_LENGTH) {
		return false;
	}
	if (keyGapSummary !== undefined) {
		if (
			typeof keyGapSummary !== "string" ||
			keyGapSummary.trim().length === 0 ||
			keyGapSummary.length > MAX_POSTMORTEM_GAP_SUMMARY_LENGTH
		) {
			return false;
		}
	}
	if (scheduledReattemptDueDate !== undefined && !isValidCalendarDate(scheduledReattemptDueDate)) {
		return false;
	}
	if (!isValidIsoTimestamp(recordedAt) || !isValidIsoTimestamp(updatedAt)) return false;
	return true;
}

export function cloneAttemptPostmortemRecord(
	record: AttemptPostmortemRecord,
): AttemptPostmortemRecord {
	return {
		errorTags: [...record.errorTags],
		reflection: record.reflection,
		...(record.keyGapSummary !== undefined ? { keyGapSummary: record.keyGapSummary } : {}),
		...(record.scheduledReattemptDueDate !== undefined
			? { scheduledReattemptDueDate: record.scheduledReattemptDueDate }
			: {}),
		recordedAt: record.recordedAt,
		updatedAt: record.updatedAt,
	};
}

export function isValidScheduledReattemptRecord(value: unknown): value is ScheduledReattemptRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!REATTEMPT_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of REATTEMPT_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}

	const {
		id,
		taskId,
		trackId,
		sourceAttemptId,
		dueDate,
		reason,
		errorTags,
		status,
		createdAt,
		updatedAt,
		resolvedAt,
		resolvedByAttemptId,
	} = value;

	if (!isValidNodeId(id) || !isValidNodeId(taskId) || !isTrackId(trackId)) return false;
	if (!isValidNodeId(sourceAttemptId)) return false;
	if (!isValidCalendarDate(dueDate)) return false;
	if (typeof reason !== "string" || reason.length > MAX_REATTEMPT_REASON_LENGTH) return false;
	if (!isValidStoredErrorTagArray(errorTags)) return false;
	if (!isReattemptStatus(status)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	if (status === "scheduled") {
		if (resolvedAt !== undefined || resolvedByAttemptId !== undefined) return false;
	} else if (status === "completed") {
		if (!isValidIsoTimestamp(resolvedAt)) return false;
		if (resolvedByAttemptId !== undefined && !isValidNodeId(resolvedByAttemptId)) return false;
	} else {
		if (!isValidIsoTimestamp(resolvedAt) || resolvedByAttemptId !== undefined) return false;
	}

	return true;
}

export function isValidScheduledReattemptList(value: unknown): value is ScheduledReattemptRecord[] {
	if (!Array.isArray(value)) return false;
	const seenIds = new Set<string>();
	const activeTaskIds = new Set<string>();
	for (const item of value) {
		if (!isValidScheduledReattemptRecord(item) || seenIds.has(item.id)) return false;
		seenIds.add(item.id);
		if (item.status === "scheduled") {
			if (activeTaskIds.has(item.taskId)) return false;
			activeTaskIds.add(item.taskId);
		}
	}
	return true;
}

export function cloneScheduledReattemptRecord(
	record: ScheduledReattemptRecord,
): ScheduledReattemptRecord {
	return {
		id: record.id,
		taskId: record.taskId,
		trackId: record.trackId,
		sourceAttemptId: record.sourceAttemptId,
		dueDate: record.dueDate,
		reason: record.reason,
		errorTags: [...record.errorTags],
		status: record.status,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		...(record.resolvedAt !== undefined ? { resolvedAt: record.resolvedAt } : {}),
		...(record.resolvedByAttemptId !== undefined
			? { resolvedByAttemptId: record.resolvedByAttemptId }
			: {}),
	};
}

export function upsertScheduledReattempt(
	list: readonly ScheduledReattemptRecord[],
	input: UpsertScheduledReattemptInput,
): { readonly records: ScheduledReattemptRecord[]; readonly record: ScheduledReattemptRecord } {
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid re-attempt schedule ID.");
	}
	if (!isValidNodeId(input.taskId)) {
		throw new Error("Invalid task ID for scheduled re-attempt.");
	}
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid trackId "${String(input.trackId)}" for scheduled re-attempt.`);
	}
	if (!isValidNodeId(input.sourceAttemptId)) {
		throw new Error("Invalid sourceAttemptId for scheduled re-attempt.");
	}
	if (!isValidCalendarDate(input.dueDate)) {
		throw new Error(`Invalid re-attempt dueDate "${String(input.dueDate)}". Expected valid YYYY-MM-DD.`);
	}
	if (!isValidIsoTimestamp(input.nowIso)) {
		throw new Error("Scheduled re-attempt nowIso must be a valid ISO-8601 timestamp.");
	}

	const rawReason = input.reason ?? "";
	if (typeof rawReason !== "string") {
		throw new Error("Re-attempt reason must be a string.");
	}
	const reason = rawReason.trim();
	if (reason.length > MAX_REATTEMPT_REASON_LENGTH) {
		throw new Error(
			`Re-attempt reason must be at most ${MAX_REATTEMPT_REASON_LENGTH} characters.`,
		);
	}
	const errorTags = normalizeErrorTaxonomyTags(input.errorTags ?? []);

	const next: ScheduledReattemptRecord[] = [];
	let updatedRecord: ScheduledReattemptRecord | undefined;

	for (const existing of list) {
		if (existing.taskId === input.taskId && existing.status === "scheduled") {
			if (!updatedRecord) {
				updatedRecord = {
					id: existing.id,
					taskId: input.taskId,
					trackId: input.trackId,
					sourceAttemptId: input.sourceAttemptId,
					dueDate: input.dueDate,
					reason,
					errorTags,
					status: "scheduled",
					createdAt: existing.createdAt,
					updatedAt: input.nowIso,
				};
				next.push(updatedRecord);
			}
			continue;
		}
		if (existing.id === input.id) {
			throw new Error(`Duplicate scheduled re-attempt ID "${input.id}".`);
		}
		next.push(cloneScheduledReattemptRecord(existing));
	}

	if (!updatedRecord) {
		updatedRecord = {
			id: input.id,
			taskId: input.taskId,
			trackId: input.trackId,
			sourceAttemptId: input.sourceAttemptId,
			dueDate: input.dueDate,
			reason,
			errorTags,
			status: "scheduled",
			createdAt: input.nowIso,
			updatedAt: input.nowIso,
		};
		next.push(updatedRecord);
	}

	return {
		records: next,
		record: cloneScheduledReattemptRecord(updatedRecord),
	};
}

export function resolveScheduledReattemptForTask(
	list: readonly ScheduledReattemptRecord[],
	params: ResolveScheduledReattemptParams,
): { readonly records: ScheduledReattemptRecord[]; readonly resolved: ScheduledReattemptRecord | null } {
	if (!isValidNodeId(params.taskId)) {
		throw new Error("Invalid taskId for resolving scheduled re-attempt.");
	}
	if (params.status !== "completed" && params.status !== "dismissed") {
		throw new Error(
			`Invalid resolution status "${String(params.status)}". Expected "completed" or "dismissed".`,
		);
	}
	if (!isValidIsoTimestamp(params.resolvedAt)) {
		throw new Error("resolvedAt must be a valid ISO-8601 timestamp.");
	}
	if (params.status === "dismissed" && params.resolvedByAttemptId !== undefined) {
		throw new Error('Dismissed re-attempts must not include "resolvedByAttemptId".');
	}
	if (params.resolvedByAttemptId !== undefined && !isValidNodeId(params.resolvedByAttemptId)) {
		throw new Error("Invalid resolvedByAttemptId.");
	}

	let resolved: ScheduledReattemptRecord | null = null;
	const next = list.map((existing) => {
		if (existing.taskId === params.taskId && existing.status === "scheduled" && resolved === null) {
			const updated: ScheduledReattemptRecord = {
				id: existing.id,
				taskId: existing.taskId,
				trackId: existing.trackId,
				sourceAttemptId: existing.sourceAttemptId,
				dueDate: existing.dueDate,
				reason: existing.reason,
				errorTags: [...existing.errorTags],
				status: params.status,
				createdAt: existing.createdAt,
				updatedAt: params.resolvedAt,
				resolvedAt: params.resolvedAt,
				...(params.status === "completed" && params.resolvedByAttemptId !== undefined
					? { resolvedByAttemptId: params.resolvedByAttemptId }
					: {}),
			};
			resolved = updated;
			return updated;
		}
		return cloneScheduledReattemptRecord(existing);
	});

	return {
		records: next,
		resolved: resolved ? cloneScheduledReattemptRecord(resolved) : null,
	};
}

export function dismissScheduledReattemptById(
	list: readonly ScheduledReattemptRecord[],
	reattemptId: string,
	dismissedAt: string,
): { readonly records: ScheduledReattemptRecord[]; readonly dismissed: ScheduledReattemptRecord } {
	if (typeof reattemptId !== "string" || reattemptId.trim().length === 0) {
		throw new Error("Re-attempt ID must be a non-empty string.");
	}
	if (!isValidIsoTimestamp(dismissedAt)) {
		throw new Error("dismissedAt must be a valid ISO-8601 timestamp.");
	}

	const targetIndex = list.findIndex((record) => record.id === reattemptId);
	if (targetIndex === -1) {
		throw new Error(`Scheduled re-attempt "${reattemptId}" not found.`);
	}
	const target = list[targetIndex]!;
	if (target.status !== "scheduled") {
		throw new Error(
			`Scheduled re-attempt "${reattemptId}" cannot be dismissed because it is already ${target.status}.`,
		);
	}

	const dismissed: ScheduledReattemptRecord = {
		id: target.id,
		taskId: target.taskId,
		trackId: target.trackId,
		sourceAttemptId: target.sourceAttemptId,
		dueDate: target.dueDate,
		reason: target.reason,
		errorTags: [...target.errorTags],
		status: "dismissed",
		createdAt: target.createdAt,
		updatedAt: dismissedAt,
		resolvedAt: dismissedAt,
	};

	const next = list.map((record, index) =>
		index === targetIndex ? dismissed : cloneScheduledReattemptRecord(record),
	);
	return {
		records: next,
		dismissed: cloneScheduledReattemptRecord(dismissed),
	};
}

export function removeReattemptsForTask(
	list: readonly ScheduledReattemptRecord[],
	taskId: string,
): ScheduledReattemptRecord[] {
	const next: ScheduledReattemptRecord[] = [];
	for (const record of list) {
		if (record.taskId !== taskId) {
			next.push(cloneScheduledReattemptRecord(record));
		}
	}
	return next;
}

export function toScheduledReattemptViews(
	records: readonly ScheduledReattemptRecord[],
	tasks: readonly Pick<StoredTaskRecord, "id" | "title" | "tier" | "solutionViewedAt">[],
	serverNowIso: string,
): ScheduledReattemptView[] {
	const todayDate = isoToCalendarDate(serverNowIso);
	const taskById = new Map<string, Pick<StoredTaskRecord, "id" | "title" | "tier" | "solutionViewedAt">>();
	for (const task of tasks) {
		taskById.set(task.id, task);
	}

	const views: ScheduledReattemptView[] = [];
	for (const record of records) {
		if (record.status !== "scheduled") continue;
		const task = taskById.get(record.taskId);
		if (!task) continue;

		const daysUntilDue = diffCalendarDays(todayDate, record.dueDate);
		const dueState: ReattemptDueState =
			daysUntilDue < 0 ? "overdue" : daysUntilDue === 0 ? "due_today" : "upcoming";

		views.push({
			id: record.id,
			taskId: record.taskId,
			trackId: record.trackId,
			taskTitle: task.title,
			taskTier: task.tier,
			sourceAttemptId: record.sourceAttemptId,
			dueDate: record.dueDate,
			dueState,
			isDue: daysUntilDue <= 0,
			daysUntilDue,
			reason: record.reason,
			errorTags: [...record.errorTags],
			nextAttemptProvenance:
				task.solutionViewedAt !== null ? "re_attempt_after_solution" : "blind_solo",
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		});
	}

	views.sort((a, b) => {
		const byDueDate = a.dueDate.localeCompare(b.dueDate);
		if (byDueDate !== 0) return byDueDate;
		const byUpdatedAt = a.updatedAt.localeCompare(b.updatedAt);
		if (byUpdatedAt !== 0) return byUpdatedAt;
		return a.id.localeCompare(b.id);
	});

	return views;
}

function truncateCleanly(text: string, maxLength: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= maxLength) return trimmed;
	return `${trimmed.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

function formatHandoffContextLines(context: HandoffDraftContext): string[] {
	const lines: string[] = [];
	const headerParts = [`Track ${context.trackId} (${context.tier})`];
	if (context.taskTitle && context.taskTitle.trim().length > 0) {
		headerParts.push(`Task: ${context.taskTitle.trim()}`);
	}
	lines.push(`Context: ${headerParts.join(" · ")}`);

	const syllabusTitles = context.syllabusTitles
		.map((title) => title.trim())
		.filter((title) => title.length > 0);
	if (syllabusTitles.length > 0) {
		lines.push(`Syllabus focus: ${syllabusTitles.join(", ")}`);
	}

	if (context.scoreSummary && context.scoreSummary.trim().length > 0) {
		lines.push(`Recent rubric score: ${context.scoreSummary.trim()}`);
	}

	if (context.readinessLabel && context.readinessLabel.trim().length > 0) {
		const rationale = context.readinessRationale?.trim();
		lines.push(
			rationale
				? `Readiness signal: ${context.readinessLabel.trim()} — ${truncateCleanly(rationale, 240)}`
				: `Readiness signal: ${context.readinessLabel.trim()}`,
		);
	}

	const tagLabels: string[] = [];
	const seenTags = new Set<ErrorTaxonomyTag>();
	for (const tag of context.errorTags) {
		if (!isErrorTaxonomyTag(tag) || seenTags.has(tag)) continue;
		seenTags.add(tag);
		tagLabels.push(ERROR_TAXONOMY_BY_TAG[tag].label);
	}
	if (tagLabels.length > 0) {
		lines.push(`Targeted error patterns: ${tagLabels.join(", ")}`);
	}

	if (context.keyGapSummary && context.keyGapSummary.trim().length > 0) {
		lines.push(`Key gap to address: ${truncateCleanly(context.keyGapSummary, 400)}`);
	}

	const gapHighlights = (context.gapHighlights ?? [])
		.map((item) => item.trim())
		.filter((item) => item.length > 0)
		.slice(0, 4);
	if (gapHighlights.length > 0) {
		lines.push("Specific critique gaps:");
		for (const item of gapHighlights) {
			lines.push(`- ${truncateCleanly(item, 240)}`);
		}
	}

	if (context.reflection && context.reflection.trim().length > 0) {
		lines.push(`My reflection: ${truncateCleanly(context.reflection, 400)}`);
	}

	return lines;
}

export function buildTeachHandoffDraft(context: HandoffDraftContext): HostOpenDraftPayload {
	const contextLines = formatHandoffContextLines(context);
	const focusTarget =
		context.syllabusTitles.length > 0
			? context.syllabusTitles.map((t) => t.trim()).filter(Boolean).join(", ")
			: `Track ${context.trackId} (${context.tier})`;

	const text = [
		`I want a Teach session to rebuild the underlying conceptual foundations for ${focusTarget}.`,
		"",
		...contextLines,
		"",
		"Please walk me through the core definitions, key lemmas or physical principles, and intuition behind these gaps step by step, checking my understanding with quick sanity checks along the way. Do not spoil or write out a full solution to the olympiad task itself.",
	].join("\n");

	return {
		mode: "teach",
		text,
	};
}

export function buildPracticeHandoffDraft(context: HandoffDraftContext): HostOpenDraftPayload {
	const contextLines = formatHandoffContextLines(context);
	const focusTarget =
		context.syllabusTitles.length > 0
			? context.syllabusTitles.map((t) => t.trim()).filter(Boolean).join(", ")
			: `Track ${context.trackId} (${context.tier})`;

	const text = [
		`I want a focused Practice drill targeting the gaps from my recent ${focusTarget} work before I re-attempt the olympiad task.`,
		"",
		...contextLines,
		"",
		"Please give me 2–3 short, targeted retrieval or technique drills focused specifically on these error patterns (checking rigor, edge cases, or dimensional consistency) without revealing the solution to the original olympiad problem.",
	].join("\n");

	return {
		mode: "practice",
		text,
	};
}

export function buildAttemptHandoffContext(params: {
	readonly task: Pick<PublicTaskView, "trackId" | "tier" | "title" | "syllabusNodeIds">;
	readonly attempt: AttemptRecord;
	readonly syllabi: SyllabiByTrack;
	readonly readinessSummary?: Pick<NodeReadinessSummary, "label" | "rationale">;
}): HandoffDraftContext {
	const { task, attempt, syllabi, readinessSummary } = params;
	const trackNodes = syllabi[task.trackId];
	const syllabusTitles: string[] = [];
	for (const nodeId of task.syllabusNodeIds) {
		const node = findSyllabusNode(trackNodes, nodeId);
		if (node) {
			syllabusTitles.push(node.title);
		}
	}

	const errorTags: readonly ErrorTaxonomyTag[] =
		attempt.postmortem && attempt.postmortem.errorTags.length > 0
			? [...attempt.postmortem.errorTags]
			: attempt.critique
				? [...attempt.critique.suggestedErrorTags]
				: [];

	let scoreSummary: string | undefined;
	const gapHighlights: string[] = [];

	if (attempt.critique) {
		if (attempt.critique.rubricKind === "imo_0_7") {
			scoreSummary = `${attempt.critique.score} / ${attempt.critique.maxScore}`;
			for (const gap of attempt.critique.logicalGaps.slice(0, 4)) {
				gapHighlights.push(`[${gap.severity}] ${gap.location}: ${gap.description}`);
			}
		} else {
			const ecfSuffix =
				attempt.critique.ecfCreditTotal > 0
					? ` (ECF +${attempt.critique.ecfCreditTotal})`
					: "";
			scoreSummary = `${attempt.critique.totalScore} / ${attempt.critique.maxScore}${ecfSuffix}`;
			for (const part of attempt.critique.subpartScores) {
				if (part.status === "full") continue;
				gapHighlights.push(
					`${part.label} (${part.awardedPoints}/${part.maxPoints}, ${part.status}): ${part.feedback}`,
				);
				if (gapHighlights.length >= 4) break;
			}
		}
	}

	const reflection = attempt.postmortem?.reflection.trim();
	return {
		trackId: task.trackId,
		tier: task.tier,
		taskTitle: task.title,
		syllabusTitles,
		errorTags,
		...(attempt.postmortem?.keyGapSummary !== undefined
			? { keyGapSummary: attempt.postmortem.keyGapSummary }
			: {}),
		...(reflection ? { reflection } : {}),
		...(scoreSummary !== undefined ? { scoreSummary } : {}),
		...(gapHighlights.length > 0 ? { gapHighlights } : {}),
		...(readinessSummary
			? {
					readinessLabel: readinessSummary.label,
					readinessRationale: readinessSummary.rationale,
				}
			: {}),
	};
}
