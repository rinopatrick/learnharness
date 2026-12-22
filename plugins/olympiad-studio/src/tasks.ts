import {
	TIER_IDS,
	TRACK_IDS,
	collectSyllabusNodeIds,
	findSyllabusNode,
	flattenSyllabusNodes,
	formatNodeSoloMinutesError,
	isPlainObject,
	isTierId,
	isTrackId,
	isValidNodeId,
	isValidNodeSoloMinutes,
	type SyllabiByTrack,
	type TierId,
	type TrackId,
} from "./domain.ts";

export const TASK_SOURCE_KINDS = ["curated_external", "general_textbook", "ai_generated"] as const;
export type TaskSourceKind = (typeof TASK_SOURCE_KINDS)[number];

export const TASK_PROVENANCES = ["official", "ungrounded", "ai_generated"] as const;
export type TaskProvenance = (typeof TASK_PROVENANCES)[number];

export const TASK_PROVENANCE_LABELS: Readonly<Record<TaskProvenance, string>> = Object.freeze({
	official: "Official",
	ungrounded: "Ungrounded (AI-derived)",
	ai_generated: "AI-generated",
});

export const TASK_ORIGIN_FORMATS = ["manual", "markdown", "pdf", "ai_generated"] as const;
export type TaskOriginFormat = (typeof TASK_ORIGIN_FORMATS)[number];

export const TASK_STATUSES = [
	"untried",
	"in_progress",
	"blind_solo_solved",
	"solved_with_hints",
	"needs_re_attempt",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_STATUS_LABELS: Readonly<Record<TaskStatus, string>> = Object.freeze({
	untried: "Untried",
	in_progress: "In Progress",
	blind_solo_solved: "Blind Solo Solved",
	solved_with_hints: "Solved with Hints",
	needs_re_attempt: "Needs Re-attempt",
});

export const ATTEMPT_PROVENANCES = ["blind_solo", "re_attempt_after_solution"] as const;
export type AttemptProvenance = (typeof ATTEMPT_PROVENANCES)[number];

export const ATTEMPT_STATUSES = ["in_progress", "completed", "abandoned"] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const ATTEMPT_OUTCOMES = ["in_progress", "solved", "partial", "abandoned"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];

export const ALLOWED_DIAGRAM_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type DiagramMimeType = (typeof ALLOWED_DIAGRAM_MIME_TYPES)[number];

export const CURATED_ONLY_TIERS: ReadonlySet<TierId> = new Set(["T3", "T4", "T5"]);

export const MAX_TASK_TITLE_LENGTH = 240;
export const MAX_TASK_STATEMENT_LENGTH = 60_000;
export const MAX_TASK_CITATION_LENGTH = 300;
export const MAX_IMPORTED_FILE_NAME_LENGTH = 255;
export const MAX_TASK_SUBPARTS = 32;
export const MAX_SUBPART_LABEL_LENGTH = 40;
export const MAX_SUBPART_PROMPT_LENGTH = 16_000;
export const MAX_SUBPART_POINTS = 1000;
export const MAX_TASK_DIAGRAMS = 8;
export const MAX_DIAGRAM_CAPTION_LENGTH = 300;
export const MAX_DIAGRAM_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSPACE_PATH_LENGTH = 1024;
export const MAX_REFERENCE_SOLUTION_LENGTH = 60_000;
export const MAX_MARKING_SCHEME_LENGTH = 40_000;
export const MAX_ATTEMPT_NOTES_LENGTH = 20_000;
export const MAX_ATTEMPT_HINTS = 1000;
export const MAX_TASK_SYLLABUS_LINKS = 32;

export interface TaskSubpart {
	id: string;
	label: string;
	prompt: string;
	maxPoints?: number;
}

export interface TaskDiagramAttachment {
	id: string;
	src: string;
	mimeType: DiagramMimeType;
	caption: string;
}

export interface TaskWorkspaceLinks {
	ioiTestdataPath?: string;
	iaioWorkspacePath?: string;
}

export interface TaskSpoilerVault {
	referenceSolution?: string;
	markingScheme?: string;
}

export type SpoilerLockView =
	| { readonly state: "none" }
	| {
			readonly state: "locked";
			readonly hasReferenceSolution: boolean;
			readonly hasMarkingScheme: boolean;
	  }
	| {
			readonly state: "unlocked";
			readonly solutionViewedAt: string;
			readonly hasReferenceSolution: boolean;
			readonly hasMarkingScheme: boolean;
	  };

export interface RevealedSpoilerPayload {
	readonly taskId: string;
	readonly solutionViewedAt: string;
	readonly referenceSolution?: string;
	readonly markingScheme?: string;
}

export interface StoredTaskRecord {
	id: string;
	trackId: TrackId;
	tier: TierId;
	title: string;
	statement: string;
	subparts: TaskSubpart[];
	syllabusNodeIds: string[];
	diagrams: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks;
	sourceKind: TaskSourceKind;
	provenance: TaskProvenance;
	originFormat: TaskOriginFormat;
	sourceCitation?: string;
	importedFileName?: string;
	soloMinutes: number;
	spoilerVault?: TaskSpoilerVault;
	solutionViewedAt: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface PublicTaskView {
	readonly id: string;
	readonly trackId: TrackId;
	readonly tier: TierId;
	readonly title: string;
	readonly statement: string;
	readonly subparts: readonly TaskSubpart[];
	readonly syllabusNodeIds: readonly string[];
	readonly diagrams: readonly TaskDiagramAttachment[];
	readonly workspaceLinks?: TaskWorkspaceLinks;
	readonly sourceKind: TaskSourceKind;
	readonly provenance: TaskProvenance;
	readonly originFormat: TaskOriginFormat;
	readonly sourceCitation?: string;
	readonly importedFileName?: string;
	readonly soloMinutes: number;
	readonly spoilerLock: SpoilerLockView;
	readonly solutionViewedAt: string | null;
	readonly nextAttemptProvenance: AttemptProvenance;
	readonly status: TaskStatus;
	readonly attemptCount: number;
	readonly blindSoloAttemptCount: number;
	readonly reAttemptCount: number;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface AttemptRecord {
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

export interface TaskFilterCriteria {
	query?: string;
	trackId?: TrackId;
	tier?: TierId;
	syllabusNodeId?: string;
	provenance?: TaskProvenance;
	status?: TaskStatus;
}

export interface CreateTaskRecordInput {
	id: string;
	trackId: TrackId;
	tier: TierId;
	title: string;
	statement: string;
	subparts?: readonly TaskSubpart[];
	syllabusNodeIds?: readonly string[];
	diagrams?: readonly TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks;
	sourceKind: TaskSourceKind;
	originFormat: TaskOriginFormat;
	sourceCitation?: string;
	importedFileName?: string;
	soloMinutes: number;
	spoilerVault?: TaskSpoilerVault;
	createdAt: string;
	syllabi?: SyllabiByTrack;
}

export interface UpdateTaskRecordInput {
	trackId?: TrackId;
	tier?: TierId;
	title?: string;
	statement?: string;
	subparts?: readonly TaskSubpart[];
	syllabusNodeIds?: readonly string[];
	diagrams?: readonly TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks | null;
	sourceKind?: TaskSourceKind;
	originFormat?: TaskOriginFormat;
	sourceCitation?: string | null;
	importedFileName?: string | null;
	soloMinutes?: number;
	spoilerVault?: TaskSpoilerVault | null;
	updatedAt: string;
	syllabi?: SyllabiByTrack;
}

export interface CreateAttemptRecordInput {
	id: string;
	notes?: string;
	createdAt: string;
}

export interface CompleteAttemptRecordInput {
	outcome: "solved" | "partial" | "abandoned";
	hintsUsed?: number;
	notes?: string;
	completedAt: string;
}

const SOURCE_KIND_SET: ReadonlySet<string> = new Set(TASK_SOURCE_KINDS);
const PROVENANCE_SET: ReadonlySet<string> = new Set(TASK_PROVENANCES);
const ORIGIN_FORMAT_SET: ReadonlySet<string> = new Set(TASK_ORIGIN_FORMATS);
const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUSES);
const ATTEMPT_PROVENANCE_SET: ReadonlySet<string> = new Set(ATTEMPT_PROVENANCES);
const ATTEMPT_STATUS_SET: ReadonlySet<string> = new Set(ATTEMPT_STATUSES);
const ATTEMPT_OUTCOME_SET: ReadonlySet<string> = new Set(ATTEMPT_OUTCOMES);
const DIAGRAM_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_DIAGRAM_MIME_TYPES);

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const WHITESPACE_PATTERN = /\s/;
const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const FORBIDDEN_URI_SCHEME_PATTERN = /^(?:javascript|data|blob|file|vbscript):/i;
const ISO_TIMESTAMP_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const DATA_IMAGE_URI_PATTERN =
	/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const SELF_IMAGE_PATH_PATTERN =
	/^\/(?!\/)(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(png|jpe?g|webp|gif)$/i;

const SUBPART_ALLOWED_KEYS: ReadonlySet<string> = new Set(["id", "label", "prompt", "maxPoints"]);
const DIAGRAM_KEYS = ["id", "src", "mimeType", "caption"] as const;
const WORKSPACE_LINK_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	"ioiTestdataPath",
	"iaioWorkspacePath",
]);
const SPOILER_VAULT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	"referenceSolution",
	"markingScheme",
]);
const STORED_TASK_REQUIRED_KEYS = [
	"id",
	"trackId",
	"tier",
	"title",
	"statement",
	"subparts",
	"syllabusNodeIds",
	"diagrams",
	"sourceKind",
	"provenance",
	"originFormat",
	"soloMinutes",
	"solutionViewedAt",
	"createdAt",
	"updatedAt",
] as const;
const STORED_TASK_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...STORED_TASK_REQUIRED_KEYS,
	"workspaceLinks",
	"sourceCitation",
	"importedFileName",
	"spoilerVault",
]);
const ATTEMPT_KEYS = [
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

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
	const actual = Object.keys(record);
	if (actual.length !== keys.length) return false;
	for (const key of keys) {
		if (!Object.hasOwn(record, key)) return false;
	}
	return true;
}

export function isValidIsoTimestamp(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= 64 &&
		ISO_TIMESTAMP_PATTERN.test(value) &&
		Number.isFinite(Date.parse(value))
	);
}

export function isTaskSourceKind(value: unknown): value is TaskSourceKind {
	return typeof value === "string" && SOURCE_KIND_SET.has(value);
}

export function isTaskProvenance(value: unknown): value is TaskProvenance {
	return typeof value === "string" && PROVENANCE_SET.has(value);
}

export function isTaskOriginFormat(value: unknown): value is TaskOriginFormat {
	return typeof value === "string" && ORIGIN_FORMAT_SET.has(value);
}

export function isTaskStatus(value: unknown): value is TaskStatus {
	return typeof value === "string" && TASK_STATUS_SET.has(value);
}

export function isAttemptProvenance(value: unknown): value is AttemptProvenance {
	return typeof value === "string" && ATTEMPT_PROVENANCE_SET.has(value);
}

export function isAttemptStatus(value: unknown): value is AttemptStatus {
	return typeof value === "string" && ATTEMPT_STATUS_SET.has(value);
}

export function isAttemptOutcome(value: unknown): value is AttemptOutcome {
	return typeof value === "string" && ATTEMPT_OUTCOME_SET.has(value);
}

export function isDiagramMimeType(value: unknown): value is DiagramMimeType {
	return typeof value === "string" && DIAGRAM_MIME_SET.has(value);
}

export function isSourceKindAllowedForTier(tier: TierId, sourceKind: TaskSourceKind): boolean {
	if (!isTierId(tier) || !isTaskSourceKind(sourceKind)) return false;
	if (CURATED_ONLY_TIERS.has(tier)) {
		return sourceKind === "curated_external";
	}
	return true;
}

export function deriveTaskProvenance(
	sourceKind: TaskSourceKind,
	hasSpoilerVault: boolean,
): TaskProvenance {
	if (sourceKind === "ai_generated") return "ai_generated";
	return hasSpoilerVault ? "official" : "ungrounded";
}

export function validateTaskProvenance(input: {
	tier: TierId;
	sourceKind: TaskSourceKind;
	hasSpoilerVault: boolean;
	provenance?: TaskProvenance;
}): { readonly ok: true; readonly provenance: TaskProvenance } | { readonly ok: false; readonly error: string } {
	if (!isTierId(input.tier)) {
		return {
			ok: false,
			error: `Invalid Tier "${String(input.tier)}". Expected one of: ${TIER_IDS.join(", ")}.`,
		};
	}
	if (!isTaskSourceKind(input.sourceKind)) {
		return {
			ok: false,
			error: `Invalid task sourceKind "${String(input.sourceKind)}". Expected one of: ${TASK_SOURCE_KINDS.join(", ")}.`,
		};
	}
	if (!isSourceKindAllowedForTier(input.tier, input.sourceKind)) {
		return {
			ok: false,
			error: `Tier ${input.tier} requires a curated external olympiad task ("curated_external"); "${input.sourceKind}" is only permitted for Tiers T1-T2.`,
		};
	}
	const expected = deriveTaskProvenance(input.sourceKind, input.hasSpoilerVault);
	if (input.provenance !== undefined && input.provenance !== expected) {
		return {
			ok: false,
			error: `Task provenance "${input.provenance}" is inconsistent with sourceKind "${input.sourceKind}" (expected "${expected}").`,
		};
	}
	return { ok: true, provenance: expected };
}

export function assertTaskProvenanceAllowed(input: {
	tier: TierId;
	sourceKind: TaskSourceKind;
	hasSpoilerVault: boolean;
	provenance?: TaskProvenance;
}): TaskProvenance {
	const result = validateTaskProvenance(input);
	if (!result.ok) {
		throw new Error(result.error);
	}
	return result.provenance;
}

function extensionToMimeType(ext: string): DiagramMimeType | undefined {
	switch (ext.toLowerCase()) {
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "webp":
			return "image/webp";
		case "gif":
			return "image/gif";
		default:
			return undefined;
	}
}

export function isValidCspImageSrc(src: unknown, mimeType?: DiagramMimeType): src is string {
	if (typeof src !== "string" || src.length === 0) return false;
	if (CONTROL_CHAR_PATTERN.test(src) || WHITESPACE_PATTERN.test(src) || src.includes("\\")) {
		return false;
	}

	const dataMatch = DATA_IMAGE_URI_PATTERN.exec(src);
	if (dataMatch) {
		const detectedMime = dataMatch[1] as DiagramMimeType;
		const payload = dataMatch[2];
		if (!payload || payload.length % 4 !== 0) return false;
		const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
		const decodedBytes = (payload.length / 4) * 3 - padding;
		if (decodedBytes <= 0 || decodedBytes > MAX_DIAGRAM_BYTES) return false;
		if (mimeType !== undefined && detectedMime !== mimeType) return false;
		return true;
	}

	if (src.length > MAX_WORKSPACE_PATH_LENGTH) return false;
	const pathMatch = SELF_IMAGE_PATH_PATTERN.exec(src);
	if (!pathMatch) return false;

	const segments = src.slice(1).split("/");
	if (segments.some((segment) => segment === "." || segment === "..")) {
		return false;
	}

	const ext = pathMatch[1];
	const detectedMime = ext ? extensionToMimeType(ext) : undefined;
	if (!detectedMime) return false;
	if (mimeType !== undefined && detectedMime !== mimeType) return false;
	return true;
}

export function isValidDiagramAttachment(value: unknown): value is TaskDiagramAttachment {
	if (!isPlainObject(value) || !hasExactKeys(value, DIAGRAM_KEYS)) return false;
	const { id, src, mimeType, caption } = value;
	return (
		isValidNodeId(id) &&
		isDiagramMimeType(mimeType) &&
		isValidCspImageSrc(src, mimeType) &&
		typeof caption === "string" &&
		caption.length <= MAX_DIAGRAM_CAPTION_LENGTH
	);
}

export function assertValidDiagramAttachment(diagram: unknown): TaskDiagramAttachment {
	if (!isPlainObject(diagram)) {
		throw new Error("Diagram attachment must be an object.");
	}
	for (const key of Object.keys(diagram)) {
		if (!(DIAGRAM_KEYS as readonly string[]).includes(key)) {
			throw new Error(`Unexpected field "${key}" in diagram attachment.`);
		}
	}
	const { id, src, mimeType, caption } = diagram;
	if (!isValidNodeId(id)) {
		throw new Error("Diagram attachment id must be a valid identifier.");
	}
	if (!isDiagramMimeType(mimeType)) {
		throw new Error(
			`Unsupported diagram MIME type "${String(mimeType)}". Allowed types: ${ALLOWED_DIAGRAM_MIME_TYPES.join(", ")}.`,
		);
	}
	if (!isValidCspImageSrc(src, mimeType)) {
		throw new Error(
			`Diagram "${id}" has a disallowed or invalid image src for ${mimeType}. Only base64 data:image/(png|jpeg|webp|gif) URLs up to 2 MiB or same-origin relative raster paths are permitted under img-src 'self' data:.`,
		);
	}
	if (typeof caption !== "string" || caption.length > MAX_DIAGRAM_CAPTION_LENGTH) {
		throw new Error(`Diagram "${id}" caption must be a string of at most ${MAX_DIAGRAM_CAPTION_LENGTH} characters.`);
	}
	return {
		id,
		src,
		mimeType,
		caption: caption.trim(),
	};
}

export function normalizeDiagramAttachments(
	diagrams: readonly TaskDiagramAttachment[] | undefined,
): TaskDiagramAttachment[] {
	if (diagrams === undefined) return [];
	if (!Array.isArray(diagrams) || diagrams.length > MAX_TASK_DIAGRAMS) {
		throw new Error(`A task may include at most ${MAX_TASK_DIAGRAMS} diagrams.`);
	}
	const seen = new Set<string>();
	const result: TaskDiagramAttachment[] = [];
	for (const item of diagrams) {
		const normalized = assertValidDiagramAttachment(item);
		if (seen.has(normalized.id)) {
			throw new Error(`Duplicate diagram id "${normalized.id}".`);
		}
		seen.add(normalized.id);
		result.push(normalized);
	}
	return result;
}

function isValidLocalWorkspacePath(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_WORKSPACE_PATH_LENGTH) return false;
	if (trimmed !== value) return false;
	if (CONTROL_CHAR_PATTERN.test(trimmed)) return false;
	if (URL_SCHEME_PATTERN.test(trimmed) || FORBIDDEN_URI_SCHEME_PATTERN.test(trimmed)) return false;
	return true;
}

export function normalizeWorkspaceLinks(
	links: TaskWorkspaceLinks | undefined,
	trackId: TrackId,
): TaskWorkspaceLinks | undefined {
	if (links === undefined) return undefined;
	if (!isPlainObject(links)) {
		throw new Error("workspaceLinks must be an object.");
	}
	for (const key of Object.keys(links)) {
		if (!WORKSPACE_LINK_ALLOWED_KEYS.has(key)) {
			throw new Error(`Unexpected workspaceLinks field "${key}".`);
		}
	}
	const normalized: TaskWorkspaceLinks = {};
	if (links.ioiTestdataPath !== undefined) {
		if (trackId !== "IOI") {
			throw new Error(`ioiTestdataPath is only permitted on Track IOI (received Track ${trackId}).`);
		}
		if (typeof links.ioiTestdataPath !== "string") {
			throw new Error("ioiTestdataPath must be a non-empty local path string.");
		}
		const trimmed = links.ioiTestdataPath.trim();
		if (!isValidLocalWorkspacePath(trimmed)) {
			throw new Error(
				`ioiTestdataPath must be a local path of 1-${MAX_WORKSPACE_PATH_LENGTH} characters without URL schemes or control characters.`,
			);
		}
		normalized.ioiTestdataPath = trimmed;
	}
	if (links.iaioWorkspacePath !== undefined) {
		if (trackId !== "IAIO") {
			throw new Error(`iaioWorkspacePath is only permitted on Track IAIO (received Track ${trackId}).`);
		}
		if (typeof links.iaioWorkspacePath !== "string") {
			throw new Error("iaioWorkspacePath must be a non-empty local path string.");
		}
		const trimmed = links.iaioWorkspacePath.trim();
		if (!isValidLocalWorkspacePath(trimmed)) {
			throw new Error(
				`iaioWorkspacePath must be a local path of 1-${MAX_WORKSPACE_PATH_LENGTH} characters without URL schemes or control characters.`,
			);
		}
		normalized.iaioWorkspacePath = trimmed;
	}
	return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function isValidWorkspaceLinks(value: unknown, trackId: TrackId): value is TaskWorkspaceLinks {
	if (!isPlainObject(value)) return false;
	const keys = Object.keys(value);
	if (keys.length === 0) return false;
	for (const key of keys) {
		if (!WORKSPACE_LINK_ALLOWED_KEYS.has(key)) return false;
	}
	if (value.ioiTestdataPath !== undefined) {
		if (trackId !== "IOI" || !isValidLocalWorkspacePath(value.ioiTestdataPath)) return false;
	}
	if (value.iaioWorkspacePath !== undefined) {
		if (trackId !== "IAIO" || !isValidLocalWorkspacePath(value.iaioWorkspacePath)) return false;
	}
	return true;
}

export function isValidSubpart(value: unknown): value is TaskSubpart {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!SUBPART_ALLOWED_KEYS.has(key)) return false;
	}
	const { id, label, prompt, maxPoints } = value;
	if (!isValidNodeId(id)) return false;
	if (typeof label !== "string" || label.trim().length === 0 || label.length > MAX_SUBPART_LABEL_LENGTH) {
		return false;
	}
	if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > MAX_SUBPART_PROMPT_LENGTH) {
		return false;
	}
	if (maxPoints !== undefined) {
		if (typeof maxPoints !== "number" || !Number.isFinite(maxPoints) || maxPoints <= 0 || maxPoints > MAX_SUBPART_POINTS) {
			return false;
		}
	}
	return true;
}

export function normalizeTaskSubparts(subparts: readonly TaskSubpart[] | undefined): TaskSubpart[] {
	if (subparts === undefined) return [];
	if (!Array.isArray(subparts) || subparts.length > MAX_TASK_SUBPARTS) {
		throw new Error(`A task may include at most ${MAX_TASK_SUBPARTS} sub-parts.`);
	}
	const seen = new Set<string>();
	const result: TaskSubpart[] = [];
	for (const raw of subparts) {
		if (!isPlainObject(raw)) {
			throw new Error("Each task sub-part must be an object.");
		}
		for (const key of Object.keys(raw)) {
			if (!SUBPART_ALLOWED_KEYS.has(key)) {
				throw new Error(`Unexpected field "${key}" in task sub-part.`);
			}
		}
		if (!isValidNodeId(raw.id)) {
			throw new Error("Each task sub-part must have a valid identifier.");
		}
		if (seen.has(raw.id)) {
			throw new Error(`Duplicate task sub-part id "${raw.id}".`);
		}
		if (typeof raw.label !== "string") {
			throw new Error(`Sub-part "${raw.id}" label must be a string.`);
		}
		const label = raw.label.trim();
		if (label.length === 0 || label.length > MAX_SUBPART_LABEL_LENGTH) {
			throw new Error(`Sub-part "${raw.id}" label must be 1-${MAX_SUBPART_LABEL_LENGTH} characters.`);
		}
		if (typeof raw.prompt !== "string") {
			throw new Error(`Sub-part "${raw.id}" prompt must be a string.`);
		}
		const prompt = raw.prompt.trim();
		if (prompt.length === 0 || prompt.length > MAX_SUBPART_PROMPT_LENGTH) {
			throw new Error(`Sub-part "${raw.id}" prompt must be 1-${MAX_SUBPART_PROMPT_LENGTH} characters.`);
		}
		let maxPoints: number | undefined;
		if (raw.maxPoints !== undefined) {
			if (
				typeof raw.maxPoints !== "number" ||
				!Number.isFinite(raw.maxPoints) ||
				raw.maxPoints <= 0 ||
				raw.maxPoints > MAX_SUBPART_POINTS
			) {
				throw new Error(
					`Sub-part "${raw.id}" maxPoints must be a finite number greater than 0 and at most ${MAX_SUBPART_POINTS}.`,
				);
			}
			maxPoints = raw.maxPoints;
		}
		seen.add(raw.id);
		result.push({
			id: raw.id,
			label,
			prompt,
			...(maxPoints !== undefined ? { maxPoints } : {}),
		});
	}
	return result;
}

export function isValidSpoilerVault(value: unknown): value is TaskSpoilerVault {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!SPOILER_VAULT_ALLOWED_KEYS.has(key)) return false;
	}
	const { referenceSolution, markingScheme } = value;
	let hasAny = false;
	if (referenceSolution !== undefined) {
		if (
			typeof referenceSolution !== "string" ||
			referenceSolution.trim().length === 0 ||
			referenceSolution.length > MAX_REFERENCE_SOLUTION_LENGTH
		) {
			return false;
		}
		hasAny = true;
	}
	if (markingScheme !== undefined) {
		if (
			typeof markingScheme !== "string" ||
			markingScheme.trim().length === 0 ||
			markingScheme.length > MAX_MARKING_SCHEME_LENGTH
		) {
			return false;
		}
		hasAny = true;
	}
	return hasAny;
}

// Validation errors intentionally omit vault content to avoid leaking spoilers into logs or UI alerts.
export function normalizeSpoilerVault(vault: TaskSpoilerVault | undefined): TaskSpoilerVault | undefined {
	if (vault === undefined) return undefined;
	if (!isPlainObject(vault)) {
		throw new Error("Spoiler vault must be an object containing referenceSolution and/or markingScheme.");
	}
	for (const key of Object.keys(vault)) {
		if (!SPOILER_VAULT_ALLOWED_KEYS.has(key)) {
			throw new Error(`Unexpected field "${key}" in spoiler vault.`);
		}
	}
	const normalized: TaskSpoilerVault = {};
	if (vault.referenceSolution !== undefined) {
		if (typeof vault.referenceSolution !== "string") {
			throw new Error("Reference solution must be a string.");
		}
		const trimmed = vault.referenceSolution.trim();
		if (trimmed.length === 0 || trimmed.length > MAX_REFERENCE_SOLUTION_LENGTH) {
			throw new Error(`Reference solution must be 1-${MAX_REFERENCE_SOLUTION_LENGTH} characters.`);
		}
		normalized.referenceSolution = trimmed;
	}
	if (vault.markingScheme !== undefined) {
		if (typeof vault.markingScheme !== "string") {
			throw new Error("Marking scheme must be a string.");
		}
		const trimmed = vault.markingScheme.trim();
		if (trimmed.length === 0 || trimmed.length > MAX_MARKING_SCHEME_LENGTH) {
			throw new Error(`Marking scheme must be 1-${MAX_MARKING_SCHEME_LENGTH} characters.`);
		}
		normalized.markingScheme = trimmed;
	}
	if (normalized.referenceSolution === undefined && normalized.markingScheme === undefined) {
		throw new Error("Spoiler vault must contain a non-empty referenceSolution or markingScheme.");
	}
	return normalized;
}

function normalizeSyllabusNodeIds(
	nodeIds: readonly string[] | undefined,
	trackId: TrackId,
	syllabi?: SyllabiByTrack,
): string[] {
	if (nodeIds === undefined) return [];
	if (!Array.isArray(nodeIds) || nodeIds.length > MAX_TASK_SYLLABUS_LINKS) {
		throw new Error(`A task may link to at most ${MAX_TASK_SYLLABUS_LINKS} syllabus nodes.`);
	}
	const validForTrack = syllabi ? collectSyllabusNodeIds(syllabi[trackId]) : undefined;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const id of nodeIds) {
		if (!isValidNodeId(id)) {
			throw new Error(`Invalid syllabus node ID "${String(id)}".`);
		}
		if (seen.has(id)) {
			throw new Error(`Duplicate syllabus node ID "${id}".`);
		}
		if (validForTrack && !validForTrack.has(id)) {
			throw new Error(`Syllabus node "${id}" does not exist in Track ${trackId}.`);
		}
		seen.add(id);
		result.push(id);
	}
	return result;
}

function normalizeOptionalBoundedText(
	value: unknown,
	fieldName: string,
	maxLength: number,
	rejectControlChars = false,
): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		throw new Error(`${fieldName} must be a string.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > maxLength) {
		throw new Error(`${fieldName} must be 1-${maxLength} characters.`);
	}
	if (rejectControlChars && CONTROL_CHAR_PATTERN.test(trimmed)) {
		throw new Error(`${fieldName} must not contain control characters.`);
	}
	return trimmed;
}

function cloneSubparts(subparts: readonly TaskSubpart[]): TaskSubpart[] {
	return subparts.map((part) => ({
		id: part.id,
		label: part.label,
		prompt: part.prompt,
		...(part.maxPoints !== undefined ? { maxPoints: part.maxPoints } : {}),
	}));
}

function cloneDiagrams(diagrams: readonly TaskDiagramAttachment[]): TaskDiagramAttachment[] {
	return diagrams.map((diagram) => ({
		id: diagram.id,
		src: diagram.src,
		mimeType: diagram.mimeType,
		caption: diagram.caption,
	}));
}

function cloneWorkspaceLinks(links: TaskWorkspaceLinks | undefined): TaskWorkspaceLinks | undefined {
	if (!links) return undefined;
	return {
		...(links.ioiTestdataPath !== undefined ? { ioiTestdataPath: links.ioiTestdataPath } : {}),
		...(links.iaioWorkspacePath !== undefined ? { iaioWorkspacePath: links.iaioWorkspacePath } : {}),
	};
}

function cloneSpoilerVault(vault: TaskSpoilerVault | undefined): TaskSpoilerVault | undefined {
	if (!vault) return undefined;
	return {
		...(vault.referenceSolution !== undefined ? { referenceSolution: vault.referenceSolution } : {}),
		...(vault.markingScheme !== undefined ? { markingScheme: vault.markingScheme } : {}),
	};
}

function cloneStoredTask(task: StoredTaskRecord): StoredTaskRecord {
	const workspaceLinks = cloneWorkspaceLinks(task.workspaceLinks);
	const spoilerVault = cloneSpoilerVault(task.spoilerVault);
	return {
		id: task.id,
		trackId: task.trackId,
		tier: task.tier,
		title: task.title,
		statement: task.statement,
		subparts: cloneSubparts(task.subparts),
		syllabusNodeIds: [...task.syllabusNodeIds],
		diagrams: cloneDiagrams(task.diagrams),
		...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
		sourceKind: task.sourceKind,
		provenance: task.provenance,
		originFormat: task.originFormat,
		...(task.sourceCitation !== undefined ? { sourceCitation: task.sourceCitation } : {}),
		...(task.importedFileName !== undefined ? { importedFileName: task.importedFileName } : {}),
		soloMinutes: task.soloMinutes,
		...(spoilerVault !== undefined ? { spoilerVault } : {}),
		solutionViewedAt: task.solutionViewedAt,
		createdAt: task.createdAt,
		updatedAt: task.updatedAt,
	};
}

export function deriveTaskStatus(
	task: Pick<StoredTaskRecord, "id" | "solutionViewedAt">,
	taskAttempts: readonly AttemptRecord[],
): TaskStatus {
	const relevant = taskAttempts.filter((attempt) => attempt.taskId === task.id);
	if (relevant.length === 0) return "untried";
	if (relevant.some((attempt) => attempt.status === "in_progress")) {
		return "in_progress";
	}
	const viewedMs = task.solutionViewedAt !== null ? Date.parse(task.solutionViewedAt) : null;
	const completedBeforeOrAtUnlock = (attempt: AttemptRecord): boolean => {
		if (viewedMs === null) return true;
		if (attempt.completedAt === null) return false;
		const completedMs = Date.parse(attempt.completedAt);
		return Number.isFinite(completedMs) && Number.isFinite(viewedMs)
			? completedMs <= viewedMs
			: attempt.completedAt <= task.solutionViewedAt!;
	};
	const hasBlindSoloSolved = relevant.some(
		(attempt) =>
			attempt.status === "completed" &&
			attempt.outcome === "solved" &&
			attempt.provenance === "blind_solo" &&
			attempt.hintsUsed === 0 &&
			completedBeforeOrAtUnlock(attempt),
	);
	if (hasBlindSoloSolved) return "blind_solo_solved";
	const hasSolvedWithHints = relevant.some(
		(attempt) =>
			attempt.status === "completed" &&
			attempt.outcome === "solved" &&
			attempt.provenance === "blind_solo" &&
			attempt.hintsUsed > 0 &&
			completedBeforeOrAtUnlock(attempt),
	);
	if (hasSolvedWithHints) return "solved_with_hints";
	return "needs_re_attempt";
}

export function toPublicTaskView(
	task: StoredTaskRecord,
	attemptsForTask: readonly AttemptRecord[] = [],
): PublicTaskView {
	const relevantAttempts = attemptsForTask.filter((attempt) => attempt.taskId === task.id);
	let blindSoloAttemptCount = 0;
	let reAttemptCount = 0;
	for (const attempt of relevantAttempts) {
		if (attempt.provenance === "blind_solo") blindSoloAttemptCount++;
		else reAttemptCount++;
	}

	let spoilerLock: SpoilerLockView;
	if (!task.spoilerVault) {
		spoilerLock = { state: "none" };
	} else {
		const hasReferenceSolution = Boolean(task.spoilerVault.referenceSolution);
		const hasMarkingScheme = Boolean(task.spoilerVault.markingScheme);
		spoilerLock =
			task.solutionViewedAt === null
				? { state: "locked", hasReferenceSolution, hasMarkingScheme }
				: {
						state: "unlocked",
						solutionViewedAt: task.solutionViewedAt,
						hasReferenceSolution,
						hasMarkingScheme,
				  };
	}

	const workspaceLinks = cloneWorkspaceLinks(task.workspaceLinks);
	return {
		id: task.id,
		trackId: task.trackId,
		tier: task.tier,
		title: task.title,
		statement: task.statement,
		subparts: cloneSubparts(task.subparts),
		syllabusNodeIds: [...task.syllabusNodeIds],
		diagrams: cloneDiagrams(task.diagrams),
		...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
		sourceKind: task.sourceKind,
		provenance: task.provenance,
		originFormat: task.originFormat,
		...(task.sourceCitation !== undefined ? { sourceCitation: task.sourceCitation } : {}),
		...(task.importedFileName !== undefined ? { importedFileName: task.importedFileName } : {}),
		soloMinutes: task.soloMinutes,
		spoilerLock,
		solutionViewedAt: task.solutionViewedAt,
		nextAttemptProvenance: task.solutionViewedAt !== null ? "re_attempt_after_solution" : "blind_solo",
		status: deriveTaskStatus(task, relevantAttempts),
		attemptCount: relevantAttempts.length,
		blindSoloAttemptCount,
		reAttemptCount,
		createdAt: task.createdAt,
		updatedAt: task.updatedAt,
	};
}

export function getRevealedSpoiler(task: StoredTaskRecord): RevealedSpoilerPayload {
	if (!task.spoilerVault) {
		throw new Error(`Task "${task.id}" has no stored reference solution or marking scheme.`);
	}
	if (task.solutionViewedAt === null) {
		throw new Error(`Task "${task.id}" spoiler vault is locked. Confirm unlock before viewing.`);
	}
	return {
		taskId: task.id,
		solutionViewedAt: task.solutionViewedAt,
		...(task.spoilerVault.referenceSolution !== undefined
			? { referenceSolution: task.spoilerVault.referenceSolution }
			: {}),
		...(task.spoilerVault.markingScheme !== undefined
			? { markingScheme: task.spoilerVault.markingScheme }
			: {}),
	};
}

export function createTaskRecord(input: CreateTaskRecordInput): StoredTaskRecord {
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid task ID.");
	}
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID "${String(input.trackId)}". Expected one of: ${TRACK_IDS.join(", ")}.`);
	}
	if (!isTierId(input.tier)) {
		throw new Error(`Invalid Tier ID "${String(input.tier)}". Expected one of: ${TIER_IDS.join(", ")}.`);
	}
	if (typeof input.title !== "string") {
		throw new Error("Task title must be a string.");
	}
	const title = input.title.trim();
	if (title.length === 0 || title.length > MAX_TASK_TITLE_LENGTH) {
		throw new Error(`Task title must be 1-${MAX_TASK_TITLE_LENGTH} characters.`);
	}
	if (typeof input.statement !== "string") {
		throw new Error("Task statement must be a string.");
	}
	const statement = input.statement.trim();
	if (statement.length === 0 || statement.length > MAX_TASK_STATEMENT_LENGTH) {
		throw new Error(`Task statement must be 1-${MAX_TASK_STATEMENT_LENGTH} characters.`);
	}
	if (!isTaskOriginFormat(input.originFormat)) {
		throw new Error(
			`Invalid originFormat "${String(input.originFormat)}". Expected one of: ${TASK_ORIGIN_FORMATS.join(", ")}.`,
		);
	}
	if (!isValidNodeSoloMinutes(input.soloMinutes)) {
		throw new Error(formatNodeSoloMinutesError());
	}
	if (!isValidIsoTimestamp(input.createdAt)) {
		throw new Error("Task createdAt must be a valid ISO-8601 timestamp.");
	}

	const subparts = normalizeTaskSubparts(input.subparts);
	const syllabusNodeIds = normalizeSyllabusNodeIds(input.syllabusNodeIds, input.trackId, input.syllabi);
	const diagrams = normalizeDiagramAttachments(input.diagrams);
	const workspaceLinks = normalizeWorkspaceLinks(input.workspaceLinks, input.trackId);
	const sourceCitation = normalizeOptionalBoundedText(
		input.sourceCitation,
		"sourceCitation",
		MAX_TASK_CITATION_LENGTH,
	);
	const importedFileName = normalizeOptionalBoundedText(
		input.importedFileName,
		"importedFileName",
		MAX_IMPORTED_FILE_NAME_LENGTH,
		true,
	);
	const spoilerVault = normalizeSpoilerVault(input.spoilerVault);
	const provenance = assertTaskProvenanceAllowed({
		tier: input.tier,
		sourceKind: input.sourceKind,
		hasSpoilerVault: spoilerVault !== undefined,
	});

	return {
		id: input.id,
		trackId: input.trackId,
		tier: input.tier,
		title,
		statement,
		subparts,
		syllabusNodeIds,
		diagrams,
		...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
		sourceKind: input.sourceKind,
		provenance,
		originFormat: input.originFormat,
		...(sourceCitation !== undefined ? { sourceCitation } : {}),
		...(importedFileName !== undefined ? { importedFileName } : {}),
		soloMinutes: input.soloMinutes,
		...(spoilerVault !== undefined ? { spoilerVault } : {}),
		solutionViewedAt: null,
		createdAt: input.createdAt,
		updatedAt: input.createdAt,
	};
}

export function updateTaskRecord(
	existing: StoredTaskRecord,
	patch: UpdateTaskRecordInput,
): StoredTaskRecord {
	if (!isValidIsoTimestamp(patch.updatedAt)) {
		throw new Error("Task updatedAt must be a valid ISO-8601 timestamp.");
	}

	const trackId = patch.trackId ?? existing.trackId;
	if (!isTrackId(trackId)) {
		throw new Error(`Invalid Track ID "${String(trackId)}". Expected one of: ${TRACK_IDS.join(", ")}.`);
	}
	const tier = patch.tier ?? existing.tier;
	if (!isTierId(tier)) {
		throw new Error(`Invalid Tier ID "${String(tier)}". Expected one of: ${TIER_IDS.join(", ")}.`);
	}
	const rawTitle = patch.title !== undefined ? patch.title : existing.title;
	if (typeof rawTitle !== "string") {
		throw new Error("Task title must be a string.");
	}
	const title = rawTitle.trim();
	if (title.length === 0 || title.length > MAX_TASK_TITLE_LENGTH) {
		throw new Error(`Task title must be 1-${MAX_TASK_TITLE_LENGTH} characters.`);
	}
	const rawStatement = patch.statement !== undefined ? patch.statement : existing.statement;
	if (typeof rawStatement !== "string") {
		throw new Error("Task statement must be a string.");
	}
	const statement = rawStatement.trim();
	if (statement.length === 0 || statement.length > MAX_TASK_STATEMENT_LENGTH) {
		throw new Error(`Task statement must be 1-${MAX_TASK_STATEMENT_LENGTH} characters.`);
	}
	const originFormat = patch.originFormat ?? existing.originFormat;
	if (!isTaskOriginFormat(originFormat)) {
		throw new Error(
			`Invalid originFormat "${String(originFormat)}". Expected one of: ${TASK_ORIGIN_FORMATS.join(", ")}.`,
		);
	}
	const soloMinutes = patch.soloMinutes ?? existing.soloMinutes;
	if (!isValidNodeSoloMinutes(soloMinutes)) {
		throw new Error(formatNodeSoloMinutesError());
	}

	const subparts =
		patch.subparts !== undefined ? normalizeTaskSubparts(patch.subparts) : cloneSubparts(existing.subparts);
	const syllabusNodeIds = normalizeSyllabusNodeIds(
		patch.syllabusNodeIds !== undefined ? patch.syllabusNodeIds : existing.syllabusNodeIds,
		trackId,
		patch.syllabi,
	);
	const diagrams =
		patch.diagrams !== undefined
			? normalizeDiagramAttachments(patch.diagrams)
			: cloneDiagrams(existing.diagrams);
	const rawWorkspaceLinks =
		patch.workspaceLinks === null
			? undefined
			: patch.workspaceLinks !== undefined
				? patch.workspaceLinks
				: existing.workspaceLinks;
	const workspaceLinks = normalizeWorkspaceLinks(rawWorkspaceLinks, trackId);
	const sourceCitation =
		patch.sourceCitation === null
			? undefined
			: patch.sourceCitation !== undefined
				? normalizeOptionalBoundedText(patch.sourceCitation, "sourceCitation", MAX_TASK_CITATION_LENGTH)
				: existing.sourceCitation;
	const importedFileName =
		patch.importedFileName === null
			? undefined
			: patch.importedFileName !== undefined
				? normalizeOptionalBoundedText(
						patch.importedFileName,
						"importedFileName",
						MAX_IMPORTED_FILE_NAME_LENGTH,
						true,
				  )
				: existing.importedFileName;
	const rawVault =
		patch.spoilerVault === null
			? undefined
			: patch.spoilerVault !== undefined
				? patch.spoilerVault
				: existing.spoilerVault;
	const spoilerVault = normalizeSpoilerVault(rawVault);
	const sourceKind = patch.sourceKind ?? existing.sourceKind;
	const provenance = assertTaskProvenanceAllowed({
		tier,
		sourceKind,
		hasSpoilerVault: spoilerVault !== undefined,
	});

	return {
		id: existing.id,
		trackId,
		tier,
		title,
		statement,
		subparts,
		syllabusNodeIds,
		diagrams,
		...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
		sourceKind,
		provenance,
		originFormat,
		...(sourceCitation !== undefined ? { sourceCitation } : {}),
		...(importedFileName !== undefined ? { importedFileName } : {}),
		soloMinutes,
		...(spoilerVault !== undefined ? { spoilerVault } : {}),
		solutionViewedAt: existing.solutionViewedAt,
		createdAt: existing.createdAt,
		updatedAt: patch.updatedAt,
	};
}

export function unlockTaskSpoiler(task: StoredTaskRecord, viewedAt: string): StoredTaskRecord {
	if (!isValidIsoTimestamp(viewedAt)) {
		throw new Error("Unlock timestamp must be a valid ISO-8601 timestamp.");
	}
	if (!task.spoilerVault) {
		throw new Error(`Task "${task.id}" has no stored reference solution or marking scheme to unlock.`);
	}
	const next = cloneStoredTask(task);
	if (next.solutionViewedAt !== null) {
		return next;
	}
	next.solutionViewedAt = viewedAt;
	next.updatedAt = viewedAt;
	return next;
}

export function createAttemptRecord(
	task: StoredTaskRecord,
	input: CreateAttemptRecordInput,
): AttemptRecord {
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
	return {
		id: input.id,
		taskId: task.id,
		trackId: task.trackId,
		provenance: task.solutionViewedAt !== null ? "re_attempt_after_solution" : "blind_solo",
		status: "in_progress",
		outcome: "in_progress",
		hintsUsed: 0,
		notes,
		createdAt: input.createdAt,
		updatedAt: input.createdAt,
		completedAt: null,
	};
}

export function completeAttemptRecord(
	task: StoredTaskRecord,
	attempt: AttemptRecord,
	input: CompleteAttemptRecordInput,
): AttemptRecord {
	if (attempt.taskId !== task.id) {
		throw new Error(`Attempt "${attempt.id}" does not belong to task "${task.id}".`);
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
	const hintsUsed = input.hintsUsed ?? attempt.hintsUsed;
	if (
		typeof hintsUsed !== "number" ||
		!Number.isSafeInteger(hintsUsed) ||
		hintsUsed < 0 ||
		hintsUsed > MAX_ATTEMPT_HINTS
	) {
		throw new Error(`hintsUsed must be a whole number between 0 and ${MAX_ATTEMPT_HINTS}.`);
	}
	const notes = input.notes !== undefined ? input.notes : attempt.notes;
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) {
		throw new Error(`Attempt notes must be a string of at most ${MAX_ATTEMPT_NOTES_LENGTH} characters.`);
	}

	return {
		id: attempt.id,
		taskId: attempt.taskId,
		trackId: attempt.trackId,
		provenance: task.solutionViewedAt !== null ? "re_attempt_after_solution" : attempt.provenance,
		status: input.outcome === "abandoned" ? "abandoned" : "completed",
		outcome: input.outcome,
		hintsUsed,
		notes,
		createdAt: attempt.createdAt,
		updatedAt: input.completedAt,
		completedAt: input.completedAt,
	};
}

export function filterPublicTasks(
	tasks: readonly PublicTaskView[],
	filter: TaskFilterCriteria,
	syllabi: SyllabiByTrack,
): PublicTaskView[] {
	const needle = filter.query?.trim().toLowerCase() ?? "";
	const syllabusFilterId = filter.syllabusNodeId?.trim() ?? "";

	const subtreeCache = new Map<TrackId, Set<string>>();
	const titleMapCache = new Map<TrackId, Map<string, string>>();

	function getSubtreeIds(trackId: TrackId): Set<string> {
		let cached = subtreeCache.get(trackId);
		if (!cached) {
			const target = findSyllabusNode(syllabi[trackId], syllabusFilterId);
			cached = target ? collectSyllabusNodeIds([target]) : new Set<string>();
			subtreeCache.set(trackId, cached);
		}
		return cached;
	}

	function getTitleMap(trackId: TrackId): Map<string, string> {
		let cached = titleMapCache.get(trackId);
		if (!cached) {
			cached = new Map<string, string>();
			for (const entry of flattenSyllabusNodes(syllabi[trackId])) {
				cached.set(entry.id, entry.title.toLowerCase());
			}
			titleMapCache.set(trackId, cached);
		}
		return cached;
	}

	return tasks.filter((task) => {
		if (filter.trackId !== undefined && task.trackId !== filter.trackId) return false;
		if (filter.tier !== undefined && task.tier !== filter.tier) return false;
		if (filter.provenance !== undefined && task.provenance !== filter.provenance) return false;
		if (filter.status !== undefined && task.status !== filter.status) return false;

		if (syllabusFilterId.length > 0) {
			const allowedIds = getSubtreeIds(task.trackId);
			if (!task.syllabusNodeIds.some((id) => allowedIds.has(id))) {
				return false;
			}
		}

		if (needle.length > 0) {
			if (task.title.toLowerCase().includes(needle)) return true;
			if (task.statement.toLowerCase().includes(needle)) return true;
			if (task.sourceCitation && task.sourceCitation.toLowerCase().includes(needle)) return true;
			for (const part of task.subparts) {
				if (part.label.toLowerCase().includes(needle) || part.prompt.toLowerCase().includes(needle)) {
					return true;
				}
			}
			const titleMap = getTitleMap(task.trackId);
			for (const nodeId of task.syllabusNodeIds) {
				const nodeTitle = titleMap.get(nodeId);
				if (nodeTitle && nodeTitle.includes(needle)) return true;
			}
			return false;
		}

		return true;
	});
}

export function isValidStoredTaskRecord(value: unknown): value is StoredTaskRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!STORED_TASK_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of STORED_TASK_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}

	const {
		id,
		trackId,
		tier,
		title,
		statement,
		subparts,
		syllabusNodeIds,
		diagrams,
		workspaceLinks,
		sourceKind,
		provenance,
		originFormat,
		sourceCitation,
		importedFileName,
		soloMinutes,
		spoilerVault,
		solutionViewedAt,
		createdAt,
		updatedAt,
	} = value;

	if (!isValidNodeId(id) || !isTrackId(trackId) || !isTierId(tier)) return false;
	if (typeof title !== "string" || title.trim().length === 0 || title.length > MAX_TASK_TITLE_LENGTH) {
		return false;
	}
	if (
		typeof statement !== "string" ||
		statement.trim().length === 0 ||
		statement.length > MAX_TASK_STATEMENT_LENGTH
	) {
		return false;
	}
	if (!Array.isArray(subparts) || subparts.length > MAX_TASK_SUBPARTS) return false;
	const seenSubpartIds = new Set<string>();
	for (const part of subparts) {
		if (!isValidSubpart(part) || seenSubpartIds.has(part.id)) return false;
		seenSubpartIds.add(part.id);
	}
	if (!Array.isArray(syllabusNodeIds) || syllabusNodeIds.length > MAX_TASK_SYLLABUS_LINKS) return false;
	const seenSyllabusIds = new Set<string>();
	for (const nodeId of syllabusNodeIds) {
		if (!isValidNodeId(nodeId) || seenSyllabusIds.has(nodeId)) return false;
		seenSyllabusIds.add(nodeId);
	}
	if (!Array.isArray(diagrams) || diagrams.length > MAX_TASK_DIAGRAMS) return false;
	const seenDiagramIds = new Set<string>();
	for (const diagram of diagrams) {
		if (!isValidDiagramAttachment(diagram) || seenDiagramIds.has(diagram.id)) return false;
		seenDiagramIds.add(diagram.id);
	}
	if (workspaceLinks !== undefined && !isValidWorkspaceLinks(workspaceLinks, trackId)) {
		return false;
	}
	if (!isTaskSourceKind(sourceKind) || !isTaskProvenance(provenance) || !isTaskOriginFormat(originFormat)) {
		return false;
	}
	if (
		sourceCitation !== undefined &&
		(typeof sourceCitation !== "string" ||
			sourceCitation.trim().length === 0 ||
			sourceCitation.length > MAX_TASK_CITATION_LENGTH)
	) {
		return false;
	}
	if (
		importedFileName !== undefined &&
		(typeof importedFileName !== "string" ||
			importedFileName.trim().length === 0 ||
			importedFileName.length > MAX_IMPORTED_FILE_NAME_LENGTH ||
			CONTROL_CHAR_PATTERN.test(importedFileName))
	) {
		return false;
	}
	if (!isValidNodeSoloMinutes(soloMinutes)) return false;
	if (spoilerVault !== undefined && !isValidSpoilerVault(spoilerVault)) return false;

	const provenanceCheck = validateTaskProvenance({
		tier,
		sourceKind,
		hasSpoilerVault: spoilerVault !== undefined,
		provenance,
	});
	if (!provenanceCheck.ok) return false;

	if (solutionViewedAt !== null && !isValidIsoTimestamp(solutionViewedAt)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	return true;
}

export function isValidStoredTaskList(value: unknown): value is StoredTaskRecord[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isValidStoredTaskRecord(item) || seen.has(item.id)) return false;
		seen.add(item.id);
	}
	return true;
}

export function isValidAttemptRecord(value: unknown): value is AttemptRecord {
	if (!isPlainObject(value) || !hasExactKeys(value, ATTEMPT_KEYS)) return false;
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
	if (
		typeof hintsUsed !== "number" ||
		!Number.isSafeInteger(hintsUsed) ||
		hintsUsed < 0 ||
		hintsUsed > MAX_ATTEMPT_HINTS
	) {
		return false;
	}
	if (typeof notes !== "string" || notes.length > MAX_ATTEMPT_NOTES_LENGTH) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	if (status === "in_progress") {
		if (outcome !== "in_progress" || completedAt !== null) return false;
	} else if (status === "completed") {
		if ((outcome !== "solved" && outcome !== "partial") || !isValidIsoTimestamp(completedAt)) {
			return false;
		}
	} else {
		if (outcome !== "abandoned" || !isValidIsoTimestamp(completedAt)) {
			return false;
		}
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
	return true;
}
