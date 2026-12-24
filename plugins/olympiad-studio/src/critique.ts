import { isPlainObject, isValidNodeId, TRACK_IDS } from "./domain.ts";
import { IAIO_LIMITS } from "./iaio.ts";
import {
	isHintGroundingSource,
	isHintVisionMode,
	isValidHintModelMeta,
	type AttemptHintModelMeta,
	type HintGroundingSource,
	type HintVisionMode,
} from "./hints.ts";
import { hasExactKeys, isValidIsoTimestamp } from "./media.ts";
import {
	MAX_POSTMORTEM_ERROR_TAGS,
	getErrorTaxonomyForTrack,
	isErrorTaxonomyTag,
	type ErrorTaxonomyTag,
} from "./postmortem.ts";
import type { StoredTaskRecord } from "./tasks.ts";

export const CRITIQUE_TRACK_IDS = TRACK_IDS;
export type CritiqueTrackId = (typeof CRITIQUE_TRACK_IDS)[number];

export const CRITIQUE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;

export const CRITIQUE_LOCAL_VERIFICATION_STATES = ["disabled", "ran"] as const;
export type CritiqueLocalVerificationState = (typeof CRITIQUE_LOCAL_VERIFICATION_STATES)[number];

export const CRITIQUE_UNCERTAINTY_CODES = [
	"ungrounded_presolve",
	"local_verifier_disabled",
	"local_evaluation_limits",
	"vision_fallback",
	"visual_uninspected",
	"model_uncertainty",
] as const;
export type CritiqueUncertaintyCode = (typeof CRITIQUE_UNCERTAINTY_CODES)[number];

export const IMO_GAP_KINDS = [
	"logical_gap",
	"hidden_assumption",
	"unjustified_claim",
	"case_omission",
	"calculation_error",
] as const;
export type ImoGapKind = (typeof IMO_GAP_KINDS)[number];

export const IMO_GAP_SEVERITIES = ["minor", "major", "fatal"] as const;
export type ImoGapSeverity = (typeof IMO_GAP_SEVERITIES)[number];

export const IMO_MILESTONE_STATUSES = ["earned", "partial", "missed"] as const;
export type ImoMilestoneStatus = (typeof IMO_MILESTONE_STATUSES)[number];

export const IPHO_SUBPART_STATUSES = ["full", "partial", "ecf_credited", "missed"] as const;
export type IphoSubpartStatus = (typeof IPHO_SUBPART_STATUSES)[number];

export const MAX_CRITIQUE_SUMMARY_LENGTH = 8_000;
export const MAX_CRITIQUE_MILESTONES = 16;
export const MAX_CRITIQUE_GAPS = 24;
export const MAX_CRITIQUE_UNCERTAINTY_NOTICES = 12;
export const MAX_CRITIQUE_TEXT_FIELD_LENGTH = 2_000;
export const MAX_CRITIQUE_WARNINGS = 8;
export const MAX_CRITIQUE_WARNING_LENGTH = 400;
export const MAX_CRITIQUE_INSPECTED_ATTACHMENTS = 32;
export const MAX_CRITIQUE_SUBPARTS = 32;
export const MAX_CRITIQUE_SUBPART_POINTS = 1_000;

export interface CritiqueUncertaintyNotice {
	readonly code: CritiqueUncertaintyCode;
	readonly message: string;
}

export interface ImoCritiqueMilestone {
	readonly id: string;
	readonly title: string;
	readonly awardedPoints: number;
	readonly maxPoints: number;
	readonly status: ImoMilestoneStatus;
	readonly evidence: string;
}

export interface ImoLogicalGap {
	readonly id: string;
	readonly location: string;
	readonly kind: ImoGapKind;
	readonly severity: ImoGapSeverity;
	readonly description: string;
	readonly suggestion: string;
}

export interface IphoEcfAnnotation {
	readonly applied: true;
	readonly sourceSubpartId: string;
	readonly sourceSubpartLabel: string;
	readonly earlierSlip: string;
	readonly downstreamCreditPoints: number;
	readonly rationale: string;
}

export interface IphoSubpartCritique {
	readonly subpartId: string;
	readonly label: string;
	readonly awardedPoints: number;
	readonly maxPoints: number;
	readonly status: IphoSubpartStatus;
	readonly feedback: string;
	readonly ecf?: IphoEcfAnnotation;
	readonly dimensionalCheckNote?: string;
}

export interface AttemptCritiqueRecordBase {
	readonly id: string;
	readonly requestId?: string;
	readonly submittedAt: string;
	readonly activeTimeMsAtSubmit: number;
	readonly groundingSource: HintGroundingSource;
	readonly presolveId?: string;
	readonly localVerification: CritiqueLocalVerificationState;
	readonly uncertaintyNotices: readonly CritiqueUncertaintyNotice[];
	readonly summary: string;
	readonly suggestedOutcome: "solved" | "partial";
	readonly suggestedErrorTags: readonly ErrorTaxonomyTag[];
	readonly visionMode: HintVisionMode;
	readonly inspectedAttachmentIds: readonly string[];
	readonly warnings?: readonly string[];
	readonly model: AttemptHintModelMeta;
}

export interface ImoAttemptCritiqueRecord extends AttemptCritiqueRecordBase {
	readonly trackId: "IMO";
	readonly rubricKind: "imo_0_7";
	readonly score: number;
	readonly maxScore: 7;
	readonly alternativeStrategyAccepted: boolean;
	readonly alternativeStrategyNote?: string;
	readonly milestones: readonly ImoCritiqueMilestone[];
	readonly logicalGaps: readonly ImoLogicalGap[];
}

export interface IphoAttemptCritiqueRecord extends AttemptCritiqueRecordBase {
	readonly trackId: "IPhO";
	readonly rubricKind: "ipho_subpart_ecf";
	readonly totalScore: number;
	readonly maxScore: number;
	readonly ecfCreditTotal: number;
	readonly subpartScores: readonly IphoSubpartCritique[];
}

const IOI_AUDIT_FIELDS = ["timeComplexity", "spaceComplexity", "edgeCases", "subtaskProgress"] as const;
const IOI_TAGS = new Set(getErrorTaxonomyForTrack("IOI").map(({ tag }) => tag));

interface IoiAudit extends Readonly<Record<(typeof IOI_AUDIT_FIELDS)[number], string>> {
	readonly trackId: "IOI";
	readonly rubricKind: "ioi_complexity";
}

const IAIO_AUDIT_FIELDS = ["modeling", "leakage", "validation", "experiments"] as const;
const IAIO_TAGS = new Set(getErrorTaxonomyForTrack("IAIO").map(({ tag }) => tag));

type TheoryCriterion = Pick<ImoCritiqueMilestone, "title" | "awardedPoints" | "maxPoints" | "evidence">;

interface IaioAudit extends Readonly<Record<(typeof IAIO_AUDIT_FIELDS)[number], string>> {
	readonly trackId: "IAIO";
	readonly rubricKind: "iaio_theory_experiment";
	readonly theory: readonly TheoryCriterion[];
}

export type AttemptCritiqueRecord =
	| ImoAttemptCritiqueRecord
	| IphoAttemptCritiqueRecord
	| (AttemptCritiqueRecordBase & IaioAudit)
	| (AttemptCritiqueRecordBase & IoiAudit);

export interface DeriveCritiqueUncertaintyNoticesInput {
	readonly trackId?: CritiqueTrackId;
	readonly hasLocalMetrics?: boolean;
	readonly hasCodeSummary?: boolean;
	readonly groundingSource: HintGroundingSource;
	readonly localVerification: CritiqueLocalVerificationState;
	readonly visionMode: HintVisionMode;
	readonly hadInlineVisuals: boolean;
	readonly inspectedAttachmentCount: number;
	readonly modelUncertaintyNotes?: readonly string[];
}

export interface ParsedImoCritiqueOutput {
	readonly trackId: "IMO";
	readonly rubricKind: "imo_0_7";
	readonly score: number;
	readonly maxScore: 7;
	readonly summary: string;
	readonly alternativeStrategyAccepted: boolean;
	readonly alternativeStrategyNote?: string;
	readonly milestones: readonly ImoCritiqueMilestone[];
	readonly logicalGaps: readonly ImoLogicalGap[];
	readonly suggestedOutcome: "solved" | "partial";
	readonly suggestedErrorTags: readonly ErrorTaxonomyTag[];
	readonly modelUncertaintyNotes: readonly string[];
}

export interface ParsedIphoCritiqueOutput {
	readonly trackId: "IPhO";
	readonly rubricKind: "ipho_subpart_ecf";
	readonly totalScore: number;
	readonly maxScore: number;
	readonly ecfCreditTotal: number;
	readonly summary: string;
	readonly subpartScores: readonly IphoSubpartCritique[];
	readonly suggestedOutcome: "solved" | "partial";
	readonly suggestedErrorTags: readonly ErrorTaxonomyTag[];
	readonly modelUncertaintyNotes: readonly string[];
}

interface ParsedAuditBase extends Pick<AttemptCritiqueRecordBase, "summary" | "suggestedOutcome" | "suggestedErrorTags"> {
	readonly modelUncertaintyNotes: readonly string[];
}

export type ParsedCritiqueOutput = ParsedImoCritiqueOutput | ParsedIphoCritiqueOutput |
	(ParsedAuditBase & (IoiAudit | IaioAudit));

export function scoreUnansweredContestTask(rubric: ParsedCritiqueOutput): ParsedCritiqueOutput {
	const missing = "Unanswered. No work was submitted for this task.";
	const result = {
		summary: missing,
		suggestedOutcome: "partial",
		suggestedErrorTags: ["time_management"],
		modelUncertaintyNotes: rubric.modelUncertaintyNotes,
	} as const;
	switch (rubric.trackId) {
		case "IMO":
			return {
				...result, trackId: "IMO", rubricKind: rubric.rubricKind,
				score: 0, maxScore: 7, alternativeStrategyAccepted: false, logicalGaps: [],
				milestones: rubric.milestones.map(({ id, title, maxPoints }) => ({
					id, title, maxPoints, awardedPoints: 0, status: "missed", evidence: missing,
				})),
			};
		case "IPhO":
			return {
				...result, trackId: "IPhO", rubricKind: rubric.rubricKind,
				totalScore: 0, maxScore: rubric.maxScore, ecfCreditTotal: 0,
				subpartScores: rubric.subpartScores.map(({ subpartId, label, maxPoints }) => ({
					subpartId, label, maxPoints, awardedPoints: 0, status: "missed", feedback: missing,
				})),
			};
		case "IOI":
			return {
				...result, trackId: "IOI", rubricKind: rubric.rubricKind,
				timeComplexity: missing, spaceComplexity: missing, edgeCases: missing, subtaskProgress: missing,
			};
		case "IAIO":
			return {
				...result, trackId: "IAIO", rubricKind: rubric.rubricKind,
				theory: rubric.theory.map(({ title, maxPoints }) => ({ title, maxPoints, awardedPoints: 0, evidence: missing })),
				modeling: missing, leakage: missing, validation: missing, experiments: missing,
			};
	}
}

const CRITIQUE_TRACK_SET: ReadonlySet<string> = new Set(CRITIQUE_TRACK_IDS);
const LOCAL_VERIFICATION_SET: ReadonlySet<string> = new Set(CRITIQUE_LOCAL_VERIFICATION_STATES);
const UNCERTAINTY_CODE_SET: ReadonlySet<string> = new Set(CRITIQUE_UNCERTAINTY_CODES);
const IMO_GAP_KIND_SET: ReadonlySet<string> = new Set(IMO_GAP_KINDS);
const IMO_GAP_SEVERITY_SET: ReadonlySet<string> = new Set(IMO_GAP_SEVERITIES);
const IMO_MILESTONE_STATUS_SET: ReadonlySet<string> = new Set(IMO_MILESTONE_STATUSES);
const IPHO_SUBPART_STATUS_SET: ReadonlySet<string> = new Set(IPHO_SUBPART_STATUSES);

const UNCERTAINTY_NOTICE_KEYS = ["code", "message"] as const;
const IMO_MILESTONE_KEYS = [
	"id",
	"title",
	"awardedPoints",
	"maxPoints",
	"status",
	"evidence",
] as const;
const IMO_GAP_KEYS = ["id", "location", "kind", "severity", "description", "suggestion"] as const;
const IPHO_ECF_KEYS = [
	"applied",
	"sourceSubpartId",
	"sourceSubpartLabel",
	"earlierSlip",
	"downstreamCreditPoints",
	"rationale",
] as const;
const IPHO_SUBPART_REQUIRED_KEYS = [
	"subpartId",
	"label",
	"awardedPoints",
	"maxPoints",
	"status",
	"feedback",
] as const;
const IPHO_SUBPART_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...IPHO_SUBPART_REQUIRED_KEYS,
	"ecf",
	"dimensionalCheckNote",
]);

const CRITIQUE_BASE_REQUIRED_KEYS = [
	"id",
	"submittedAt",
	"activeTimeMsAtSubmit",
	"groundingSource",
	"localVerification",
	"uncertaintyNotices",
	"summary",
	"suggestedOutcome",
	"suggestedErrorTags",
	"visionMode",
	"inspectedAttachmentIds",
	"model",
] as const;

const CRITIQUE_BASE_OPTIONAL_KEYS = ["requestId", "presolveId", "warnings"] as const;

const IAIO_CRITIQUE_ALLOWED_KEYS = new Set<string>([
	...CRITIQUE_BASE_REQUIRED_KEYS, ...CRITIQUE_BASE_OPTIONAL_KEYS, "trackId", "rubricKind", "theory", ...IAIO_AUDIT_FIELDS,
]);
const IOI_CRITIQUE_ALLOWED_KEYS = new Set<string>([
	...CRITIQUE_BASE_REQUIRED_KEYS, ...CRITIQUE_BASE_OPTIONAL_KEYS, "trackId", "rubricKind", ...IOI_AUDIT_FIELDS,
]);

const IMO_CRITIQUE_REQUIRED_KEYS = [
	...CRITIQUE_BASE_REQUIRED_KEYS,
	"trackId",
	"rubricKind",
	"score",
	"maxScore",
	"alternativeStrategyAccepted",
	"milestones",
	"logicalGaps",
] as const;
const IMO_CRITIQUE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...IMO_CRITIQUE_REQUIRED_KEYS,
	...CRITIQUE_BASE_OPTIONAL_KEYS,
	"alternativeStrategyNote",
]);

const IPHO_CRITIQUE_REQUIRED_KEYS = [
	...CRITIQUE_BASE_REQUIRED_KEYS,
	"trackId",
	"rubricKind",
	"totalScore",
	"maxScore",
	"ecfCreditTotal",
	"subpartScores",
] as const;
const IPHO_CRITIQUE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...IPHO_CRITIQUE_REQUIRED_KEYS,
	...CRITIQUE_BASE_OPTIONAL_KEYS,
]);

const HEX4_PATTERN = /^[0-9a-fA-F]{4}$/;

export function isCritiqueTrackId(value: unknown): value is CritiqueTrackId {
	return typeof value === "string" && CRITIQUE_TRACK_SET.has(value);
}

export function isValidCritiqueRequestId(value: unknown): value is string {
	return typeof value === "string" && CRITIQUE_REQUEST_ID_PATTERN.test(value);
}

export function isCritiqueLocalVerificationState(
	value: unknown,
): value is CritiqueLocalVerificationState {
	return typeof value === "string" && LOCAL_VERIFICATION_SET.has(value);
}

export function isCritiqueUncertaintyCode(value: unknown): value is CritiqueUncertaintyCode {
	return typeof value === "string" && UNCERTAINTY_CODE_SET.has(value);
}

export function isImoGapKind(value: unknown): value is ImoGapKind {
	return typeof value === "string" && IMO_GAP_KIND_SET.has(value);
}

export function isImoGapSeverity(value: unknown): value is ImoGapSeverity {
	return typeof value === "string" && IMO_GAP_SEVERITY_SET.has(value);
}

export function isImoMilestoneStatus(value: unknown): value is ImoMilestoneStatus {
	return typeof value === "string" && IMO_MILESTONE_STATUS_SET.has(value);
}

export function isIphoSubpartStatus(value: unknown): value is IphoSubpartStatus {
	return typeof value === "string" && IPHO_SUBPART_STATUS_SET.has(value);
}

function roundPoints(value: number): number {
	return Math.round(value * 100) / 100;
}

function isNonNegativeSafeInt(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNonBlankBoundedString(value: unknown, maxLength: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function requireTrimmedBoundedString(value: unknown, fieldName: string, maxLength: number): string {
	if (typeof value !== "string") {
		throw new Error(`${fieldName} must be a string.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > maxLength) {
		throw new Error(`${fieldName} must be 1-${maxLength} characters.`);
	}
	return trimmed;
}

function optionalTrimmedBoundedString(
	value: unknown,
	fieldName: string,
	maxLength: number,
): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "string") {
		throw new Error(`${fieldName} must be a string when provided.`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) return undefined;
	if (trimmed.length > maxLength) {
		throw new Error(`${fieldName} must be at most ${maxLength} characters.`);
	}
	return trimmed;
}

export function deriveCritiqueUncertaintyNotices(
	params: DeriveCritiqueUncertaintyNoticesInput,
): CritiqueUncertaintyNotice[] {
	const notices: CritiqueUncertaintyNotice[] = [];

	if (params.groundingSource === "ai_presolve") {
		notices.push({
			code: "ungrounded_presolve",
			message:
				"Grounded against an AI-generated pre-solve because no official reference solution or marking scheme is stored for this task; verify the rubric score independently.",
		});
	}

	if (params.trackId === "IAIO") {
		const limitations = [IAIO_LIMITS];
		if (!params.hasLocalMetrics) limitations.push("No valid local metrics for this workspace snapshot.");
		if (!params.hasCodeSummary) limitations.push("No workspace code excerpts available.");
		notices.push({ code: "local_evaluation_limits", message: limitations.join(" ") });
	} else if (params.localVerification === "disabled" && params.trackId !== "IOI") {
		notices.push({
			code: "local_verifier_disabled",
			message:
				"Local symbolic, numeric, and dimensional verification did not run; independently verify algebraic manipulations, units, and boundary cases.",
		});
	}

	if (params.hadInlineVisuals && params.visionMode === "unavailable_fallback") {
		notices.push({
			code: "vision_fallback",
			message:
				"Attempt photos or diagrams could not be visually inspected under the active model routing; critique reflects text scratchpad and captions only.",
		});
	} else if (params.hadInlineVisuals && params.inspectedAttachmentCount === 0) {
		notices.push({
			code: "visual_uninspected",
			message:
				"Inline photos or diagrams were attached to this attempt, but none were visually inspected during critique.",
		});
	}

	if (params.modelUncertaintyNotes) {
		const seenMessages = new Set<string>(notices.map((notice) => notice.message));
		for (const raw of params.modelUncertaintyNotes) {
			if (notices.length >= MAX_CRITIQUE_UNCERTAINTY_NOTICES) break;
			if (typeof raw !== "string") continue;
			const trimmed = raw.trim();
			if (trimmed.length === 0) continue;
			const bounded =
				trimmed.length > MAX_CRITIQUE_TEXT_FIELD_LENGTH
					? `${trimmed.slice(0, MAX_CRITIQUE_TEXT_FIELD_LENGTH - 3).trimEnd()}...`
					: trimmed;
			if (seenMessages.has(bounded)) continue;
			seenMessages.add(bounded);
			notices.push({
				code: "model_uncertainty",
				message: bounded,
			});
		}
	}

	return notices;
}

// Only invoked after strict JSON.parse fails; escapes lone LaTeX backslashes inside strings without altering valid escapes.
function escapeInvalidBackslashesInJsonStrings(input: string): string {
	let output = "";
	let inString = false;
	let i = 0;

	while (i < input.length) {
		const ch = input[i]!;
		if (!inString) {
			output += ch;
			if (ch === '"') {
				inString = true;
			}
			i++;
			continue;
		}

		if (ch === '"') {
			output += ch;
			inString = false;
			i++;
			continue;
		}

		if (ch === "\\") {
			const next = input[i + 1];
			if (next === undefined) {
				output += "\\\\";
				i++;
				continue;
			}
			if (
				next === '"' ||
				next === "\\" ||
				next === "/" ||
				next === "b" ||
				next === "f" ||
				next === "n" ||
				next === "r" ||
				next === "t"
			) {
				output += ch + next;
				i += 2;
				continue;
			}
			if (next === "u" && HEX4_PATTERN.test(input.slice(i + 2, i + 6))) {
				output += input.slice(i, i + 6);
				i += 6;
				continue;
			}
			output += `\\\\${next}`;
			i += 2;
			continue;
		}

		output += ch;
		i++;
	}

	return output;
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
	const trimmed = candidate.trim();
	if (trimmed.length === 0) return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch (error) {
		if (!(error instanceof SyntaxError)) return null;
		try {
			parsed = JSON.parse(escapeInvalidBackslashesInJsonStrings(trimmed));
		} catch {
			return null;
		}
	}

	return isPlainObject(parsed) ? parsed : null;
}

function extractCritiqueJsonObject(rawText: string): Record<string, unknown> {
	if (typeof rawText !== "string" || rawText.trim().length === 0) {
		throw new Error("Critique agent returned empty output.");
	}

	const candidates: string[] = [];
	const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
	for (const match of rawText.matchAll(fenceRegex)) {
		const block = match[1]?.trim();
		if (block) candidates.push(block);
	}

	const trimmed = rawText.trim();
	candidates.push(trimmed);

	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace !== -1 && lastBrace > firstBrace) {
		candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
	}

	for (const candidate of candidates) {
		const parsed = tryParseJsonObject(candidate);
		if (parsed !== null) {
			return parsed;
		}
	}

	throw new Error("Critique agent output did not contain a valid JSON object.");
}

function parseOptionalSuggestedErrorTags(raw: unknown): ErrorTaxonomyTag[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) {
		throw new Error("Critique suggestedErrorTags must be an array of strings.");
	}
	const seen = new Set<ErrorTaxonomyTag>();
	const result: ErrorTaxonomyTag[] = [];
	for (const entry of raw) {
		if (typeof entry !== "string") {
			throw new Error("Each entry in critique suggestedErrorTags must be a string.");
		}
		const trimmed = entry.trim();
		if (isErrorTaxonomyTag(trimmed) && !seen.has(trimmed)) {
			seen.add(trimmed);
			result.push(trimmed);
		}
	}
	return result;
}

function parseOptionalModelUncertaintyNotes(raw: unknown): string[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw)) {
		throw new Error("Critique uncertaintyNotes must be an array of strings.");
	}
	const seen = new Set<string>();
	const notes: string[] = [];
	for (const entry of raw) {
		if (typeof entry !== "string") {
			throw new Error("Each entry in critique uncertaintyNotes must be a string.");
		}
		const trimmed = entry.trim();
		if (trimmed.length === 0) continue;
		const bounded =
			trimmed.length > MAX_CRITIQUE_TEXT_FIELD_LENGTH
				? `${trimmed.slice(0, MAX_CRITIQUE_TEXT_FIELD_LENGTH - 3).trimEnd()}...`
				: trimmed;
		if (!seen.has(bounded)) {
			seen.add(bounded);
			notes.push(bounded);
			if (notes.length >= MAX_CRITIQUE_UNCERTAINTY_NOTICES) break;
		}
	}
	return notes;
}

function matchesImoScore(milestones: readonly ImoCritiqueMilestone[], score: number): boolean {
	return milestones.reduce((sum, m) => sum + m.awardedPoints, 0) === score &&
		milestones.reduce((sum, m) => sum + m.maxPoints, 0) === 7;
}

function parseImoCritiquePayload(parsed: Record<string, unknown>): ParsedImoCritiqueOutput {
	const { score } = parsed;
	if (typeof score !== "number" || !Number.isSafeInteger(score) || score < 0 || score > 7) {
		throw new Error("IMO critique score must be an integer between 0 and 7.");
	}

	const summary = requireTrimmedBoundedString(parsed.summary, "summary", MAX_CRITIQUE_SUMMARY_LENGTH);

	if (typeof parsed.alternativeStrategyAccepted !== "boolean") {
		throw new Error("IMO critique alternativeStrategyAccepted must be a boolean.");
	}
	const alternativeStrategyNote = optionalTrimmedBoundedString(
		parsed.alternativeStrategyNote,
		"alternativeStrategyNote",
		MAX_CRITIQUE_TEXT_FIELD_LENGTH,
	);

	if (
		!Array.isArray(parsed.milestones) ||
		parsed.milestones.length === 0 ||
		parsed.milestones.length > MAX_CRITIQUE_MILESTONES
	) {
		throw new Error(
			`IMO critique milestones must be a non-empty array of at most ${MAX_CRITIQUE_MILESTONES} items.`,
		);
	}
	const seenMilestoneIds = new Set<string>();
	const milestones: ImoCritiqueMilestone[] = [];
	for (const rawItem of parsed.milestones) {
		if (!isPlainObject(rawItem)) {
			throw new Error("Each IMO critique milestone must be an object.");
		}
		if (!isValidNodeId(rawItem.id)) {
			throw new Error(`Invalid IMO milestone id "${String(rawItem.id)}".`);
		}
		if (seenMilestoneIds.has(rawItem.id)) {
			throw new Error(`Duplicate IMO milestone id "${rawItem.id}".`);
		}
		const title = requireTrimmedBoundedString(
			rawItem.title,
			`milestone "${rawItem.id}" title`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		const awardedPoints = rawItem.awardedPoints;
		const maxPoints = rawItem.maxPoints;
		if (
			typeof maxPoints !== "number" ||
			!Number.isSafeInteger(maxPoints) ||
			maxPoints < 1 ||
			maxPoints > 7
		) {
			throw new Error(
				`IMO milestone "${rawItem.id}" maxPoints must be an integer between 1 and 7.`,
			);
		}
		if (
			typeof awardedPoints !== "number" ||
			!Number.isSafeInteger(awardedPoints) ||
			awardedPoints < 0 ||
			awardedPoints > maxPoints
		) {
			throw new Error(
				`IMO milestone "${rawItem.id}" awardedPoints must be an integer between 0 and ${maxPoints}.`,
			);
		}
		if (!isImoMilestoneStatus(rawItem.status)) {
			throw new Error(
				`Invalid IMO milestone status "${String(rawItem.status)}". Expected one of: ${IMO_MILESTONE_STATUSES.join(", ")}.`,
			);
		}
		const evidence = requireTrimmedBoundedString(
			rawItem.evidence,
			`milestone "${rawItem.id}" evidence`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		seenMilestoneIds.add(rawItem.id);
		milestones.push({
			id: rawItem.id,
			title,
			awardedPoints,
			maxPoints,
			status: rawItem.status,
			evidence,
		});
	}

	if (!matchesImoScore(milestones, score)) {
		throw new Error("IMO milestone points must total the reported score out of 7.");
	}
	if (!Array.isArray(parsed.logicalGaps) || parsed.logicalGaps.length > MAX_CRITIQUE_GAPS) {
		throw new Error(
			`IMO critique logicalGaps must be an array of at most ${MAX_CRITIQUE_GAPS} items.`,
		);
	}
	const seenGapIds = new Set<string>();
	const logicalGaps: ImoLogicalGap[] = [];
	for (const rawGap of parsed.logicalGaps) {
		if (!isPlainObject(rawGap)) {
			throw new Error("Each IMO critique logicalGap must be an object.");
		}
		if (!isValidNodeId(rawGap.id)) {
			throw new Error(`Invalid IMO logicalGap id "${String(rawGap.id)}".`);
		}
		if (seenGapIds.has(rawGap.id)) {
			throw new Error(`Duplicate IMO logicalGap id "${rawGap.id}".`);
		}
		const location = requireTrimmedBoundedString(
			rawGap.location,
			`logicalGap "${rawGap.id}" location`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		if (!isImoGapKind(rawGap.kind)) {
			throw new Error(
				`Invalid IMO logicalGap kind "${String(rawGap.kind)}". Expected one of: ${IMO_GAP_KINDS.join(", ")}.`,
			);
		}
		if (!isImoGapSeverity(rawGap.severity)) {
			throw new Error(
				`Invalid IMO logicalGap severity "${String(rawGap.severity)}". Expected one of: ${IMO_GAP_SEVERITIES.join(", ")}.`,
			);
		}
		const description = requireTrimmedBoundedString(
			rawGap.description,
			`logicalGap "${rawGap.id}" description`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		const suggestion = requireTrimmedBoundedString(
			rawGap.suggestion,
			`logicalGap "${rawGap.id}" suggestion`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		seenGapIds.add(rawGap.id);
		logicalGaps.push({
			id: rawGap.id,
			location,
			kind: rawGap.kind,
			severity: rawGap.severity,
			description,
			suggestion,
		});
	}

	const suggestedErrorTags = parseOptionalSuggestedErrorTags(parsed.suggestedErrorTags);
	const modelUncertaintyNotes = parseOptionalModelUncertaintyNotes(parsed.uncertaintyNotes);

	return {
		trackId: "IMO",
		rubricKind: "imo_0_7",
		score,
		maxScore: 7,
		summary,
		alternativeStrategyAccepted: parsed.alternativeStrategyAccepted,
		...(alternativeStrategyNote !== undefined ? { alternativeStrategyNote } : {}),
		milestones,
		logicalGaps,
		suggestedOutcome: score >= 6 ? "solved" : "partial",
		suggestedErrorTags,
		modelUncertaintyNotes,
	};
}

function parseIphoCritiquePayload(
	parsed: Record<string, unknown>,
	task: Pick<StoredTaskRecord, "id" | "subparts">,
): ParsedIphoCritiqueOutput {
	const summary = requireTrimmedBoundedString(parsed.summary, "summary", MAX_CRITIQUE_SUMMARY_LENGTH);

	if (
		!Array.isArray(parsed.subpartScores) ||
		parsed.subpartScores.length === 0 ||
		parsed.subpartScores.length > MAX_CRITIQUE_SUBPARTS
	) {
		throw new Error(
			`IPhO critique subpartScores must be a non-empty array of at most ${MAX_CRITIQUE_SUBPARTS} items.`,
		);
	}

	const hasTaskSubparts = task.subparts.length > 0;
	const subpartById = new Map(task.subparts.map((part) => [part.id, part]));
	const subpartByLabel = new Map<string, (typeof task.subparts)[number]>();
	for (const part of task.subparts) {
		if (!subpartByLabel.has(part.label)) {
			subpartByLabel.set(part.label, part);
		}
	}

	const matchedById = new Map<string, IphoSubpartCritique>();

	if (!hasTaskSubparts && parsed.subpartScores.length !== 1) {
		throw new Error(
			'IPhO task with no defined subparts must return exactly 1 subpartScores entry with subpartId "whole".',
		);
	}

	for (const rawEntry of parsed.subpartScores) {
		if (!isPlainObject(rawEntry)) {
			throw new Error("Each IPhO subpartScore entry must be an object.");
		}

		let canonicalId: string;
		let canonicalLabel: string;
		let maxPoints: number;

		if (hasTaskSubparts) {
			const rawSubpartId = typeof rawEntry.subpartId === "string" ? rawEntry.subpartId.trim() : "";
			const rawLabel = typeof rawEntry.label === "string" ? rawEntry.label.trim() : "";
			const matched =
				subpartById.get(rawSubpartId) ??
				subpartByLabel.get(rawSubpartId) ??
				subpartByLabel.get(rawLabel);

			if (!matched) {
				throw new Error(
					`Unknown IPhO subpart "${rawSubpartId || rawLabel || "(missing)"}" for task "${task.id}".`,
				);
			}
			if (matchedById.has(matched.id)) {
				throw new Error(`Duplicate IPhO subpart score for "${matched.id}".`);
			}
			canonicalId = matched.id;
			canonicalLabel = matched.label;
			if (matched.maxPoints !== undefined) {
				maxPoints = roundPoints(matched.maxPoints);
			} else {
				const rawMax = rawEntry.maxPoints;
				if (
					typeof rawMax !== "number" ||
					!Number.isFinite(rawMax) ||
					rawMax <= 0 ||
					rawMax > MAX_CRITIQUE_SUBPART_POINTS
				) {
					throw new Error(
						`IPhO subpart "${matched.id}" maxPoints must be a positive number up to ${MAX_CRITIQUE_SUBPART_POINTS}.`,
					);
				}
				maxPoints = roundPoints(rawMax);
			}
		} else {
			if (typeof rawEntry.subpartId !== "string" || rawEntry.subpartId.trim() !== "whole") {
				throw new Error(
					'IPhO task with no defined subparts requires subpartId "whole".',
				);
			}
			canonicalId = "whole";
			canonicalLabel =
				optionalTrimmedBoundedString(rawEntry.label, 'subpart "whole" label', 120) ?? "Whole task";
			const rawMax = rawEntry.maxPoints;
			if (
				typeof rawMax !== "number" ||
				!Number.isFinite(rawMax) ||
				rawMax <= 0 ||
				rawMax > MAX_CRITIQUE_SUBPART_POINTS
			) {
				throw new Error(
					`IPhO subpart "whole" maxPoints must be a positive number up to ${MAX_CRITIQUE_SUBPART_POINTS}.`,
				);
			}
			maxPoints = roundPoints(rawMax);
		}

		const rawAwarded = rawEntry.awardedPoints;
		if (typeof rawAwarded !== "number" || !Number.isFinite(rawAwarded) || rawAwarded < 0) {
			throw new Error(`IPhO subpart "${canonicalId}" awardedPoints must be a non-negative number.`);
		}
		const awardedPoints = roundPoints(rawAwarded);
		if (awardedPoints > maxPoints) {
			throw new Error(
				`IPhO subpart "${canonicalId}" awardedPoints (${awardedPoints}) cannot exceed maxPoints (${maxPoints}).`,
			);
		}

		if (!isIphoSubpartStatus(rawEntry.status)) {
			throw new Error(
				`Invalid IPhO subpart status "${String(rawEntry.status)}" for "${canonicalId}". Expected one of: ${IPHO_SUBPART_STATUSES.join(", ")}.`,
			);
		}

		const feedback = requireTrimmedBoundedString(
			rawEntry.feedback,
			`subpart "${canonicalId}" feedback`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);
		const dimensionalCheckNote = optionalTrimmedBoundedString(
			rawEntry.dimensionalCheckNote,
			`subpart "${canonicalId}" dimensionalCheckNote`,
			MAX_CRITIQUE_TEXT_FIELD_LENGTH,
		);

		let ecf: IphoEcfAnnotation | undefined;
		if (rawEntry.ecf !== undefined && rawEntry.ecf !== null) {
			if (!isPlainObject(rawEntry.ecf)) {
				throw new Error(`IPhO subpart "${canonicalId}" ecf must be an object when provided.`);
			}
			if (rawEntry.ecf.applied === false) {
				ecf = undefined;
			} else if (rawEntry.ecf.applied !== true) {
				throw new Error(`IPhO subpart "${canonicalId}" ecf.applied must be true or false.`);
			} else {
				if (!hasTaskSubparts) {
					throw new Error('ECF annotation cannot be applied on a single "whole" task without subparts.');
				}
				const rawSourceId =
					typeof rawEntry.ecf.sourceSubpartId === "string"
						? rawEntry.ecf.sourceSubpartId.trim()
						: "";
				const rawSourceLabel =
					typeof rawEntry.ecf.sourceSubpartLabel === "string"
						? rawEntry.ecf.sourceSubpartLabel.trim()
						: "";
				const sourcePart =
					subpartById.get(rawSourceId) ??
					subpartByLabel.get(rawSourceId) ??
					subpartByLabel.get(rawSourceLabel);
				if (!sourcePart) {
					throw new Error(
						`IPhO subpart "${canonicalId}" ECF references unknown sourceSubpartId "${rawSourceId || rawSourceLabel || "(missing)"}".`,
					);
				}
				if (sourcePart.id === canonicalId) {
					throw new Error(
						`IPhO subpart "${canonicalId}" ECF sourceSubpartId cannot reference itself.`,
					);
				}
				const earlierSlip = requireTrimmedBoundedString(
					rawEntry.ecf.earlierSlip,
					`subpart "${canonicalId}" ecf.earlierSlip`,
					MAX_CRITIQUE_TEXT_FIELD_LENGTH,
				);
				const rationale = requireTrimmedBoundedString(
					rawEntry.ecf.rationale,
					`subpart "${canonicalId}" ecf.rationale`,
					MAX_CRITIQUE_TEXT_FIELD_LENGTH,
				);
				const rawCredit = rawEntry.ecf.downstreamCreditPoints;
				if (typeof rawCredit !== "number" || !Number.isFinite(rawCredit)) {
					throw new Error(
						`IPhO subpart "${canonicalId}" ecf.downstreamCreditPoints must be a finite number.`,
					);
				}
				const downstreamCreditPoints = roundPoints(rawCredit);
				if (downstreamCreditPoints <= 0 || downstreamCreditPoints > awardedPoints) {
					throw new Error(
						`IPhO subpart "${canonicalId}" ecf.downstreamCreditPoints (${downstreamCreditPoints}) must be > 0 and <= awardedPoints (${awardedPoints}).`,
					);
				}
				ecf = {
					applied: true,
					sourceSubpartId: sourcePart.id,
					sourceSubpartLabel: sourcePart.label,
					earlierSlip,
					downstreamCreditPoints,
					rationale,
				};
			}
		}

		if (rawEntry.status === "ecf_credited" && ecf === undefined) {
			throw new Error(
				`IPhO subpart "${canonicalId}" has status "ecf_credited" without an applied ECF annotation.`,
			);
		}

		matchedById.set(canonicalId, {
			subpartId: canonicalId,
			label: canonicalLabel,
			awardedPoints,
			maxPoints,
			status: rawEntry.status,
			feedback,
			...(ecf !== undefined ? { ecf } : {}),
			...(dimensionalCheckNote !== undefined ? { dimensionalCheckNote } : {}),
		});
	}

	const subpartScores: IphoSubpartCritique[] = [];
	if (hasTaskSubparts) {
		const missing: string[] = [];
		for (const part of task.subparts) {
			const scored = matchedById.get(part.id);
			if (!scored) {
				missing.push(part.id);
			} else {
				if (scored.ecf && !subpartScores.some(previous => previous.subpartId === scored.ecf?.sourceSubpartId)) {
					throw new Error(`IPhO subpart "${part.id}" ECF must reference an earlier subpart.`);
				}
				subpartScores.push(scored);
			}
		}
		if (missing.length > 0) {
			throw new Error(
				`IPhO critique is missing score entries for task subparts: ${missing.join(", ")}.`,
			);
		}
	} else {
		const whole = matchedById.get("whole");
		if (!whole) {
			throw new Error('IPhO critique is missing the "whole" subpart score entry.');
		}
		subpartScores.push(whole);
	}

	const totalScore = roundPoints(
		subpartScores.reduce((acc, part) => acc + part.awardedPoints, 0),
	);
	const maxScore = roundPoints(subpartScores.reduce((acc, part) => acc + part.maxPoints, 0));
	const ecfCreditTotal = roundPoints(
		subpartScores.reduce((acc, part) => acc + (part.ecf?.downstreamCreditPoints ?? 0), 0),
	);

	const suggestedErrorTags = parseOptionalSuggestedErrorTags(parsed.suggestedErrorTags);
	const modelUncertaintyNotes = parseOptionalModelUncertaintyNotes(parsed.uncertaintyNotes);

	return {
		trackId: "IPhO",
		rubricKind: "ipho_subpart_ecf",
		totalScore,
		maxScore,
		ecfCreditTotal,
		summary,
		subpartScores,
		suggestedOutcome: maxScore > 0 && totalScore / maxScore >= 0.85 ? "solved" : "partial",
		suggestedErrorTags,
		modelUncertaintyNotes,
	};
}

function isTheoryBreakdown(value: unknown): value is TheoryCriterion[] {
	return Array.isArray(value) && value.length > 0 && value.length <= MAX_CRITIQUE_MILESTONES &&
		value.every(item => isPlainObject(item) && hasExactKeys(item, ["title", "awardedPoints", "maxPoints", "evidence"]) &&
			isNonBlankBoundedString(item.title, MAX_CRITIQUE_TEXT_FIELD_LENGTH) &&
			isNonBlankBoundedString(item.evidence, MAX_CRITIQUE_TEXT_FIELD_LENGTH) &&
			typeof item.maxPoints === "number" && item.maxPoints > 0 && item.maxPoints <= MAX_CRITIQUE_SUBPART_POINTS &&
			typeof item.awardedPoints === "number" && item.awardedPoints >= 0 && item.awardedPoints <= item.maxPoints);
}

function parseAuditPayload(raw: Record<string, unknown>, trackId: "IOI" | "IAIO"): ParsedAuditBase & (IoiAudit | IaioAudit) {
	if (raw.suggestedOutcome !== "partial" && raw.suggestedOutcome !== "solved") {
		throw new Error(`${trackId} suggestedOutcome must be partial or solved.`);
	}
	const audit = (field: string) =>
		requireTrimmedBoundedString(raw[field], field, MAX_CRITIQUE_TEXT_FIELD_LENGTH);
	const tags = trackId === "IOI" ? IOI_TAGS : IAIO_TAGS;
	const base: ParsedAuditBase = {
		summary: requireTrimmedBoundedString(raw.summary, "summary", MAX_CRITIQUE_SUMMARY_LENGTH),
		suggestedOutcome: raw.suggestedOutcome,
		suggestedErrorTags: parseOptionalSuggestedErrorTags(raw.suggestedErrorTags).filter(tag => tags.has(tag)),
		modelUncertaintyNotes: parseOptionalModelUncertaintyNotes(raw.uncertaintyNotes),
	};
	if (trackId === "IAIO") {
		if (!isTheoryBreakdown(raw.theory)) {
			throw new Error("IAIO theory requires a rubric breakdown with valid points and evidence.");
		}
		return {
			...base, trackId, rubricKind: "iaio_theory_experiment", theory: raw.theory,
			modeling: audit("modeling"), leakage: audit("leakage"),
			validation: audit("validation"), experiments: audit("experiments"),
		};
	}
	return {
		...base, trackId,
		rubricKind: "ioi_complexity",
		timeComplexity: audit("timeComplexity"),
		spaceComplexity: audit("spaceComplexity"),
		edgeCases: audit("edgeCases"),
		subtaskProgress: audit("subtaskProgress"),
	};
}

export function parseCritiqueAgentOutput(
	rawText: string,
	task: Pick<StoredTaskRecord, "id" | "trackId" | "subparts">,
): ParsedCritiqueOutput {
	if (!isCritiqueTrackId(task.trackId)) {
		throw new Error(
			`Unknown rubric critique Track ${String(task.trackId)}.`,
		);
	}
	const parsed = extractCritiqueJsonObject(rawText);
	if (task.trackId === "IOI" || task.trackId === "IAIO") return parseAuditPayload(parsed, task.trackId);
	return task.trackId === "IMO"
		? parseImoCritiquePayload(parsed)
		: parseIphoCritiquePayload(parsed, task);
}

function isValidUncertaintyNotice(value: unknown): value is CritiqueUncertaintyNotice {
	if (!isPlainObject(value) || !hasExactKeys(value, UNCERTAINTY_NOTICE_KEYS)) return false;
	return (
		isCritiqueUncertaintyCode(value.code) &&
		isNonBlankBoundedString(value.message, MAX_CRITIQUE_TEXT_FIELD_LENGTH)
	);
}

function isValidImoMilestone(value: unknown): value is ImoCritiqueMilestone {
	if (!isPlainObject(value) || !hasExactKeys(value, IMO_MILESTONE_KEYS)) return false;
	const { id, title, awardedPoints, maxPoints, status, evidence } = value;
	if (!isValidNodeId(id)) return false;
	if (!isNonBlankBoundedString(title, MAX_CRITIQUE_TEXT_FIELD_LENGTH)) return false;
	if (typeof maxPoints !== "number" || !Number.isSafeInteger(maxPoints) || maxPoints < 1 || maxPoints > 7) {
		return false;
	}
	if (
		typeof awardedPoints !== "number" ||
		!Number.isSafeInteger(awardedPoints) ||
		awardedPoints < 0 ||
		awardedPoints > maxPoints
	) {
		return false;
	}
	if (!isImoMilestoneStatus(status)) return false;
	if (!isNonBlankBoundedString(evidence, MAX_CRITIQUE_TEXT_FIELD_LENGTH)) return false;
	return true;
}

function isValidImoLogicalGap(value: unknown): value is ImoLogicalGap {
	if (!isPlainObject(value) || !hasExactKeys(value, IMO_GAP_KEYS)) return false;
	const { id, location, kind, severity, description, suggestion } = value;
	return (
		isValidNodeId(id) &&
		isNonBlankBoundedString(location, MAX_CRITIQUE_TEXT_FIELD_LENGTH) &&
		isImoGapKind(kind) &&
		isImoGapSeverity(severity) &&
		isNonBlankBoundedString(description, MAX_CRITIQUE_TEXT_FIELD_LENGTH) &&
		isNonBlankBoundedString(suggestion, MAX_CRITIQUE_TEXT_FIELD_LENGTH)
	);
}

function isValidIphoEcfAnnotation(value: unknown): value is IphoEcfAnnotation {
	if (!isPlainObject(value) || !hasExactKeys(value, IPHO_ECF_KEYS)) return false;
	const {
		applied,
		sourceSubpartId,
		sourceSubpartLabel,
		earlierSlip,
		downstreamCreditPoints,
		rationale,
	} = value;
	return (
		applied === true &&
		isValidNodeId(sourceSubpartId) &&
		isNonBlankBoundedString(sourceSubpartLabel, 120) &&
		isNonBlankBoundedString(earlierSlip, MAX_CRITIQUE_TEXT_FIELD_LENGTH) &&
		typeof downstreamCreditPoints === "number" &&
		Number.isFinite(downstreamCreditPoints) &&
		downstreamCreditPoints > 0 &&
		isNonBlankBoundedString(rationale, MAX_CRITIQUE_TEXT_FIELD_LENGTH)
	);
}

function isValidIphoSubpartCritique(value: unknown): value is IphoSubpartCritique {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!IPHO_SUBPART_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of IPHO_SUBPART_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const { subpartId, label, awardedPoints, maxPoints, status, feedback, ecf, dimensionalCheckNote } =
		value;
	if (!isValidNodeId(subpartId)) return false;
	if (!isNonBlankBoundedString(label, 120)) return false;
	if (
		typeof maxPoints !== "number" ||
		!Number.isFinite(maxPoints) ||
		maxPoints <= 0 ||
		maxPoints > MAX_CRITIQUE_SUBPART_POINTS
	) {
		return false;
	}
	if (
		typeof awardedPoints !== "number" ||
		!Number.isFinite(awardedPoints) ||
		awardedPoints < 0 ||
		awardedPoints > maxPoints
	) {
		return false;
	}
	if (!isIphoSubpartStatus(status)) return false;
	if (!isNonBlankBoundedString(feedback, MAX_CRITIQUE_TEXT_FIELD_LENGTH)) return false;
	if (ecf !== undefined) {
		if (!isValidIphoEcfAnnotation(ecf)) return false;
		if (ecf.sourceSubpartId === subpartId || ecf.downstreamCreditPoints > awardedPoints) {
			return false;
		}
	} else if (status === "ecf_credited") {
		return false;
	}
	if (
		dimensionalCheckNote !== undefined &&
		!isNonBlankBoundedString(dimensionalCheckNote, MAX_CRITIQUE_TEXT_FIELD_LENGTH)
	) {
		return false;
	}
	return true;
}

function hasValidCritiqueBaseFields(value: Record<string, unknown>): boolean {
	const {
		id,
		requestId,
		submittedAt,
		activeTimeMsAtSubmit,
		groundingSource,
		presolveId,
		localVerification,
		uncertaintyNotices,
		summary,
		suggestedOutcome,
		suggestedErrorTags,
		visionMode,
		inspectedAttachmentIds,
		warnings,
		model,
	} = value;

	if (!isValidNodeId(id)) return false;
	if (requestId !== undefined && !isValidCritiqueRequestId(requestId)) return false;
	if (!isValidIsoTimestamp(submittedAt) || !isNonNegativeSafeInt(activeTimeMsAtSubmit)) {
		return false;
	}
	if (!isHintGroundingSource(groundingSource)) return false;
	if (groundingSource === "ai_presolve") {
		if (!isValidNodeId(presolveId)) return false;
	} else if (presolveId !== undefined) {
		return false;
	}
	if (!isCritiqueLocalVerificationState(localVerification)) return false;

	if (
		!Array.isArray(uncertaintyNotices) ||
		uncertaintyNotices.length > MAX_CRITIQUE_UNCERTAINTY_NOTICES
	) {
		return false;
	}
	for (const notice of uncertaintyNotices) {
		if (!isValidUncertaintyNotice(notice)) return false;
	}

	if (!isNonBlankBoundedString(summary, MAX_CRITIQUE_SUMMARY_LENGTH)) return false;
	if (suggestedOutcome !== "solved" && suggestedOutcome !== "partial") return false;

	if (!Array.isArray(suggestedErrorTags) || suggestedErrorTags.length > MAX_POSTMORTEM_ERROR_TAGS) {
		return false;
	}
	const seenTags = new Set<string>();
	for (const tag of suggestedErrorTags) {
		if (!isErrorTaxonomyTag(tag) || seenTags.has(tag)) return false;
		seenTags.add(tag);
	}

	if (!isHintVisionMode(visionMode)) return false;
	if (
		!Array.isArray(inspectedAttachmentIds) ||
		inspectedAttachmentIds.length > MAX_CRITIQUE_INSPECTED_ATTACHMENTS
	) {
		return false;
	}
	const seenAttachmentIds = new Set<string>();
	for (const attachmentId of inspectedAttachmentIds) {
		if (!isValidNodeId(attachmentId) || seenAttachmentIds.has(attachmentId)) return false;
		seenAttachmentIds.add(attachmentId);
	}

	if (warnings !== undefined) {
		if (!Array.isArray(warnings) || warnings.length > MAX_CRITIQUE_WARNINGS) return false;
		for (const warning of warnings) {
			if (!isNonBlankBoundedString(warning, MAX_CRITIQUE_WARNING_LENGTH)) return false;
		}
	}

	if (!isValidHintModelMeta(model)) return false;
	return true;
}

export function isValidAttemptCritiqueRecord(value: unknown): value is AttemptCritiqueRecord {
	if (!isPlainObject(value)) return false;
	const { trackId } = value;

	if (trackId === "IAIO") {
		return value.rubricKind === "iaio_theory_experiment" && isTheoryBreakdown(value.theory) &&
			Object.keys(value).every(key => IAIO_CRITIQUE_ALLOWED_KEYS.has(key)) &&
			hasValidCritiqueBaseFields(value) && Array.isArray(value.suggestedErrorTags) &&
			value.suggestedErrorTags.every(tag => IAIO_TAGS.has(tag)) &&
			IAIO_AUDIT_FIELDS.every(key => isNonBlankBoundedString(value[key], MAX_CRITIQUE_TEXT_FIELD_LENGTH));
	}

	if (trackId === "IOI") {
		return value.rubricKind === "ioi_complexity" &&
			Object.keys(value).every((key) => IOI_CRITIQUE_ALLOWED_KEYS.has(key)) &&
			hasValidCritiqueBaseFields(value) &&
			Array.isArray(value.suggestedErrorTags) &&
			value.suggestedErrorTags.every((tag) => IOI_TAGS.has(tag)) &&
			IOI_AUDIT_FIELDS.every((key) => isNonBlankBoundedString(value[key], MAX_CRITIQUE_TEXT_FIELD_LENGTH));
	}

	if (trackId === "IMO") {
		for (const key of Object.keys(value)) {
			if (!IMO_CRITIQUE_ALLOWED_KEYS.has(key)) return false;
		}
		for (const required of IMO_CRITIQUE_REQUIRED_KEYS) {
			if (!Object.hasOwn(value, required)) return false;
		}
		if (!hasValidCritiqueBaseFields(value)) return false;
		if (value.rubricKind !== "imo_0_7") return false;
		if (
			typeof value.score !== "number" ||
			!Number.isSafeInteger(value.score) ||
			value.score < 0 ||
			value.score > 7
		) {
			return false;
		}
		if (value.maxScore !== 7) return false;
		if (typeof value.alternativeStrategyAccepted !== "boolean") return false;
		if (
			value.alternativeStrategyNote !== undefined &&
			!isNonBlankBoundedString(value.alternativeStrategyNote, MAX_CRITIQUE_TEXT_FIELD_LENGTH)
		) {
			return false;
		}
		if (
			!Array.isArray(value.milestones) ||
			value.milestones.length === 0 ||
			value.milestones.length > MAX_CRITIQUE_MILESTONES
		) {
			return false;
		}
		const seenMilestoneIds = new Set<string>();
		for (const milestone of value.milestones) {
			if (!isValidImoMilestone(milestone) || seenMilestoneIds.has(milestone.id)) return false;
			seenMilestoneIds.add(milestone.id);
		}
		if (!matchesImoScore(value.milestones, value.score)) return false;
		if (!Array.isArray(value.logicalGaps) || value.logicalGaps.length > MAX_CRITIQUE_GAPS) {
			return false;
		}
		const seenGapIds = new Set<string>();
		for (const gap of value.logicalGaps) {
			if (!isValidImoLogicalGap(gap) || seenGapIds.has(gap.id)) return false;
			seenGapIds.add(gap.id);
		}
		return true;
	}

	if (trackId === "IPhO") {
		for (const key of Object.keys(value)) {
			if (!IPHO_CRITIQUE_ALLOWED_KEYS.has(key)) return false;
		}
		for (const required of IPHO_CRITIQUE_REQUIRED_KEYS) {
			if (!Object.hasOwn(value, required)) return false;
		}
		if (!hasValidCritiqueBaseFields(value)) return false;
		if (value.rubricKind !== "ipho_subpart_ecf") return false;
		if (
			!Array.isArray(value.subpartScores) ||
			value.subpartScores.length === 0 ||
			value.subpartScores.length > MAX_CRITIQUE_SUBPARTS
		) {
			return false;
		}
		const seenSubpartIds = new Set<string>();
		for (const part of value.subpartScores) {
			if (!isValidIphoSubpartCritique(part) || seenSubpartIds.has(part.subpartId)) return false;
			if (part.ecf && !seenSubpartIds.has(part.ecf.sourceSubpartId)) return false;
			seenSubpartIds.add(part.subpartId);
		}
		const expectedTotal = roundPoints(
			(value.subpartScores as IphoSubpartCritique[]).reduce(
				(acc, part) => acc + part.awardedPoints,
				0,
			),
		);
		const expectedMax = roundPoints(
			(value.subpartScores as IphoSubpartCritique[]).reduce((acc, part) => acc + part.maxPoints, 0),
		);
		const expectedEcf = roundPoints(
			(value.subpartScores as IphoSubpartCritique[]).reduce(
				(acc, part) => acc + (part.ecf?.downstreamCreditPoints ?? 0),
				0,
			),
		);
		if (
			typeof value.totalScore !== "number" ||
			!Number.isFinite(value.totalScore) ||
			typeof value.maxScore !== "number" ||
			!Number.isFinite(value.maxScore) ||
			typeof value.ecfCreditTotal !== "number" ||
			!Number.isFinite(value.ecfCreditTotal)
		) {
			return false;
		}
		if (
			Math.abs(value.totalScore - expectedTotal) > 1e-6 ||
			Math.abs(value.maxScore - expectedMax) > 1e-6 ||
			Math.abs(value.ecfCreditTotal - expectedEcf) > 1e-6
		) {
			return false;
		}
		return true;
	}

	return false;
}

export function cloneAttemptCritiqueRecord(critique: AttemptCritiqueRecord): AttemptCritiqueRecord {
	return structuredClone(critique);
}

export function formatCritiqueScoreLabel(critique: AttemptCritiqueRecord): string {
	if (critique.trackId === "IAIO") {
		const score = critique.theory.reduce((sum, item) => sum + item.awardedPoints, 0);
		const max = critique.theory.reduce((sum, item) => sum + item.maxPoints, 0);
		return `ML theory · ${roundPoints(score)} / ${roundPoints(max)}`;
	}
	if (critique.trackId === "IOI") {
		return critique.suggestedOutcome === "solved" ? "Solved" : "Partial progress";
	}
	if (critique.trackId === "IMO") {
		return `${critique.score} / ${critique.maxScore}`;
	}
	const base = `${roundPoints(critique.totalScore)} / ${roundPoints(critique.maxScore)}`;
	return critique.ecfCreditTotal > 0 ? `${base} (ECF +${roundPoints(critique.ecfCreditTotal)})` : base;
}
