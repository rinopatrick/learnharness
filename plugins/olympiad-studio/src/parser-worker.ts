import { createHash } from "node:crypto";
import type { PluginWorkerContext, PluginWorkerDefinition } from "learnharness-plugin-api";
import {
	TIER_IDS,
	TRACK_IDS,
	flattenSyllabusNodes,
	isPlainObject,
	isTierId,
	isTrackId,
	isValidNodeId,
	type OlympiadThinkingLevel,
	type SyllabiByTrack,
	type TierId,
	type TrackId,
} from "./domain.ts";
import {
	MAX_IMPORTED_FILE_NAME_LENGTH,
	MAX_SUBPART_LABEL_LENGTH,
	MAX_SUBPART_POINTS,
	MAX_SUBPART_PROMPT_LENGTH,
	MAX_TASK_CITATION_LENGTH,
	MAX_TASK_DIAGRAMS,
	MAX_TASK_STATEMENT_LENGTH,
	MAX_TASK_SUBPARTS,
	MAX_TASK_SYLLABUS_LINKS,
	MAX_TASK_TITLE_LENGTH,
	deriveTaskProvenance,
	isSourceKindAllowedForTier,
	isTaskOriginFormat,
	isTaskSourceKind,
	isValidDiagramAttachment,
	isValidIsoTimestamp,
	isValidSpoilerVault,
	isValidSubpart,
	isValidWorkspaceLinks,
	normalizeTaskSubparts,
	type TaskDiagramAttachment,
	type TaskOriginFormat,
	type TaskProvenance,
	type TaskSourceKind,
	type TaskSpoilerVault,
	type TaskSubpart,
	type TaskWorkspaceLinks,
} from "./tasks.ts";

export const PARSER_WORKER_ID = "olympiad-task-parser-v1";

export const PARSER_DRAFT_STATUSES = [
	"queued",
	"running",
	"ready",
	"failed",
	"cancelled",
	"interrupted",
	"committed",
	"discarded",
] as const;
export type ParserDraftStatus = (typeof PARSER_DRAFT_STATUSES)[number];

export const MAX_PARSER_RAW_MARKDOWN_LENGTH = 120_000;
export const MAX_PARSER_WARNINGS = 16;
export const MAX_PARSER_WARNING_LENGTH = 300;
export const MAX_PARSER_ERROR_LENGTH = 2000;

export interface SyllabusCatalogEntry {
	readonly id: string;
	readonly title: string;
	readonly tier: TierId;
}

export interface ParserWorkerInput {
	readonly draftId: string;
	readonly preferredTrackId: TrackId;
	readonly sourceKind: TaskSourceKind;
	readonly originFormat: TaskOriginFormat;
	readonly importedFileName?: string;
	readonly preferredTier?: TierId;
	readonly syllabusCatalog: Readonly<Record<TrackId, readonly SyllabusCatalogEntry[]>>;
	readonly rawStatementMarkdown: string;
}

export interface ParsedTaskProposal {
	readonly title: string;
	readonly statement: string;
	readonly suggestedTrackId: TrackId;
	readonly suggestedTier: TierId;
	readonly syllabusNodeIds: readonly string[];
	readonly subparts: readonly TaskSubpart[];
	readonly suggestedSourceCitation?: string;
	readonly warnings: readonly string[];
}

export interface StoredParserDraftRecord {
	id: string;
	targetTaskId: string;
	requestId: string;
	requestHash: string;
	workerTaskId?: string;
	status: ParserDraftStatus;
	preferredTrackId: TrackId;
	sourceKind: TaskSourceKind;
	originFormat: TaskOriginFormat;
	importedFileName?: string;
	preferredTier?: TierId;
	rawStatementMarkdown: string;
	diagrams: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks;
	sourceCitation?: string;
	spoilerVault?: TaskSpoilerVault;
	proposal?: ParsedTaskProposal;
	error?: string;
	committedTaskId?: string;
	createdAt: string;
	updatedAt: string;
}

export interface PublicParserDraftView {
	readonly id: string;
	readonly targetTaskId: string;
	readonly requestId: string;
	readonly workerTaskId?: string;
	readonly status: ParserDraftStatus;
	readonly preferredTrackId: TrackId;
	readonly sourceKind: TaskSourceKind;
	readonly originFormat: TaskOriginFormat;
	readonly importedFileName?: string;
	readonly preferredTier?: TierId;
	readonly rawStatementMarkdown: string;
	readonly diagrams: readonly TaskDiagramAttachment[];
	readonly workspaceLinks?: TaskWorkspaceLinks;
	readonly sourceCitation?: string;
	readonly hasReferenceSolution: boolean;
	readonly hasMarkingScheme: boolean;
	readonly provenancePreview: TaskProvenance;
	readonly proposal?: ParsedTaskProposal;
	readonly error?: string;
	readonly committedTaskId?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface ParserRequestHashInput {
	readonly preferredTrackId: TrackId;
	readonly sourceKind: TaskSourceKind;
	readonly originFormat: TaskOriginFormat;
	readonly importedFileName?: string;
	readonly preferredTier?: TierId;
	readonly rawStatementMarkdown: string;
	readonly diagrams?: readonly TaskDiagramAttachment[];
	readonly workspaceLinks?: TaskWorkspaceLinks;
	readonly sourceCitation?: string;
	readonly spoilerVault?: TaskSpoilerVault;
	readonly model: {
		readonly provider: string;
		readonly id: string;
		readonly thinkingLevel?: OlympiadThinkingLevel;
	};
}

// Plain JSON Schema object without runtime typebox imports so esbuild bundles only src/ files.
export const PARSER_RESULT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: [
		"title",
		"statement",
		"suggestedTrackId",
		"suggestedTier",
		"syllabusNodeIds",
		"subparts",
		"warnings",
	],
	properties: {
		title: {
			type: "string",
			minLength: 1,
			maxLength: MAX_TASK_TITLE_LENGTH,
		},
		statement: {
			type: "string",
			minLength: 1,
			maxLength: MAX_TASK_STATEMENT_LENGTH,
		},
		suggestedTrackId: {
			type: "string",
			enum: [...TRACK_IDS],
		},
		suggestedTier: {
			type: "string",
			enum: [...TIER_IDS],
		},
		syllabusNodeIds: {
			type: "array",
			maxItems: MAX_TASK_SYLLABUS_LINKS,
			items: {
				type: "string",
				minLength: 1,
				maxLength: 80,
			},
		},
		subparts: {
			type: "array",
			maxItems: MAX_TASK_SUBPARTS,
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "label", "prompt"],
				properties: {
					id: {
						type: "string",
						minLength: 1,
						maxLength: 80,
					},
					label: {
						type: "string",
						minLength: 1,
						maxLength: MAX_SUBPART_LABEL_LENGTH,
					},
					prompt: {
						type: "string",
						minLength: 1,
						maxLength: MAX_SUBPART_PROMPT_LENGTH,
					},
					maxPoints: {
						type: "number",
						exclusiveMinimum: 0,
						maximum: MAX_SUBPART_POINTS,
					},
				},
			},
		},
		suggestedSourceCitation: {
			type: "string",
			minLength: 1,
			maxLength: MAX_TASK_CITATION_LENGTH,
		},
		warnings: {
			type: "array",
			maxItems: MAX_PARSER_WARNINGS,
			items: {
				type: "string",
				minLength: 1,
				maxLength: MAX_PARSER_WARNING_LENGTH,
			},
		},
	},
} as const;

export const PARSER_WORKER_INSTRUCTIONS = [
	"You are Olympiad Studio's task parser worker.",
	"Convert raw imported competition or textbook Markdown into a clean structured task proposal and finish by calling submit_result.",
	"Preserve mathematical notation, physical quantities, and algorithmic constraints accurately.",
	"Extract multi-part tasks (such as IPhO A.1, A.2 or numbered sub-parts) into structured subparts with clean stable IDs, labels, prompts, and optional maxPoints.",
	"Select suggestedTrackId, suggestedTier, and syllabusNodeIds strictly from the supplied syllabus catalog.",
	"Never invent, solve, hint at, or include reference solutions or marking schemes.",
].join("\n");

const DRAFT_STATUS_SET: ReadonlySet<string> = new Set(PARSER_DRAFT_STATUSES);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const PROPOSAL_REQUIRED_KEYS = [
	"title",
	"statement",
	"suggestedTrackId",
	"suggestedTier",
	"syllabusNodeIds",
	"subparts",
	"warnings",
] as const;
const PROPOSAL_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...PROPOSAL_REQUIRED_KEYS,
	"suggestedSourceCitation",
]);

const STORED_DRAFT_REQUIRED_KEYS = [
	"id",
	"targetTaskId",
	"requestId",
	"requestHash",
	"status",
	"preferredTrackId",
	"sourceKind",
	"originFormat",
	"rawStatementMarkdown",
	"diagrams",
	"createdAt",
	"updatedAt",
] as const;
const STORED_DRAFT_ALLOWED_KEYS: ReadonlySet<string> = new Set([
	...STORED_DRAFT_REQUIRED_KEYS,
	"workerTaskId",
	"importedFileName",
	"preferredTier",
	"workspaceLinks",
	"sourceCitation",
	"spoilerVault",
	"proposal",
	"error",
	"committedTaskId",
]);

export function isParserDraftStatus(value: unknown): value is ParserDraftStatus {
	return typeof value === "string" && DRAFT_STATUS_SET.has(value);
}

export function buildSyllabusCatalog(
	syllabi: SyllabiByTrack,
): Readonly<Record<TrackId, readonly SyllabusCatalogEntry[]>> {
	return {
		IMO: flattenSyllabusNodes(syllabi.IMO),
		IPhO: flattenSyllabusNodes(syllabi.IPhO),
		IOI: flattenSyllabusNodes(syllabi.IOI),
		IAIO: flattenSyllabusNodes(syllabi.IAIO),
	};
}

export function buildParserWorkerInput(input: {
	draftId: string;
	preferredTrackId: TrackId;
	sourceKind: TaskSourceKind;
	originFormat: TaskOriginFormat;
	importedFileName?: string;
	preferredTier?: TierId;
	syllabi: SyllabiByTrack;
	rawStatementMarkdown: string;
}): ParserWorkerInput {
	return {
		draftId: input.draftId,
		preferredTrackId: input.preferredTrackId,
		sourceKind: input.sourceKind,
		originFormat: input.originFormat,
		...(input.importedFileName !== undefined ? { importedFileName: input.importedFileName } : {}),
		...(input.preferredTier !== undefined ? { preferredTier: input.preferredTier } : {}),
		syllabusCatalog: buildSyllabusCatalog(input.syllabi),
		rawStatementMarkdown: input.rawStatementMarkdown,
	};
}

export function buildParserWorkerPrompt(input: ParserWorkerInput): string {
	const allowedTiers = TIER_IDS.filter((tier) => isSourceKindAllowedForTier(tier, input.sourceKind));
	const catalogLines: string[] = [];
	for (const trackId of TRACK_IDS) {
		const entries = input.syllabusCatalog[trackId] ?? [];
		catalogLines.push(`### ${trackId}`);
		for (const entry of entries) {
			catalogLines.push(`- ${entry.id} [${entry.tier}]: ${entry.title}`);
		}
	}

	const metaLines: string[] = [
		`Preferred Track: ${input.preferredTrackId}`,
		`Source kind: ${input.sourceKind}`,
		`Allowed Tiers for this source kind: ${allowedTiers.join(", ")}`,
		`Origin format: ${input.originFormat}`,
	];
	if (input.preferredTier !== undefined) {
		metaLines.push(`Preferred Tier: ${input.preferredTier}`);
	}
	if (input.importedFileName !== undefined) {
		metaLines.push(`Imported file name: ${input.importedFileName}`);
	}

	return [
		"Parse the imported task statement below into a structured Olympiad Studio task proposal.",
		"",
		"## Import Metadata",
		...metaLines,
		"",
		"## Extraction Rules",
		"- Produce a concise title and clean Markdown statement with original math/LaTeX preserved.",
		"- If the statement contains structured sub-parts (for example IPhO A.1, A.2 or lettered/numbered parts), extract each into subparts with unique slug IDs (e.g. part-a1), label, prompt, and maxPoints if explicitly stated.",
		"- Choose suggestedTrackId from IMO, IPhO, IOI, IAIO and suggestedTier strictly from the allowed Tiers listed above.",
		"- Choose syllabusNodeIds ONLY from the catalog IDs belonging to your chosen suggestedTrackId.",
		"- Include suggestedSourceCitation if a contest/year/book citation appears in the text.",
		"- Record any OCR/PDF formatting ambiguities or missing diagram references in warnings.",
		"- Do NOT write solutions, hints, or marking schemes.",
		"",
		"## Syllabus Catalog (valid IDs per Track)",
		...catalogLines,
		"",
		"## Raw Imported Statement",
		"```markdown",
		input.rawStatementMarkdown,
		"```",
	].join("\n");
}

function isParserWorkerInputLike(value: unknown): value is ParserWorkerInput {
	if (!isPlainObject(value)) return false;
	if (!isValidNodeId(value.draftId)) return false;
	if (!isTrackId(value.preferredTrackId)) return false;
	if (!isTaskSourceKind(value.sourceKind)) return false;
	if (!isTaskOriginFormat(value.originFormat)) return false;
	if (typeof value.rawStatementMarkdown !== "string") return false;
	if (!isPlainObject(value.syllabusCatalog)) return false;
	for (const trackId of TRACK_IDS) {
		if (!Array.isArray(value.syllabusCatalog[trackId])) return false;
	}
	return true;
}

export function normalizeParsedProposal(
	result: unknown,
	input: ParserWorkerInput,
): ParsedTaskProposal {
	if (!isPlainObject(result)) {
		throw new Error("Parser result must be a JSON object.");
	}
	for (const key of Object.keys(result)) {
		if (!PROPOSAL_ALLOWED_KEYS.has(key)) {
			throw new Error(`Parser result contains unexpected property "${key}".`);
		}
	}
	for (const required of PROPOSAL_REQUIRED_KEYS) {
		if (!Object.hasOwn(result, required)) {
			throw new Error(`Parser result is missing required property "${required}".`);
		}
	}

	if (typeof result.title !== "string") {
		throw new Error("Parser result title must be a non-empty string.");
	}
	const title = result.title.trim();
	if (title.length === 0 || title.length > MAX_TASK_TITLE_LENGTH) {
		throw new Error(`Parser result title must be 1-${MAX_TASK_TITLE_LENGTH} characters.`);
	}

	if (typeof result.statement !== "string") {
		throw new Error("Parser result statement must be a non-empty string.");
	}
	const statement = result.statement.trim();
	if (statement.length === 0 || statement.length > MAX_TASK_STATEMENT_LENGTH) {
		throw new Error(`Parser result statement must be 1-${MAX_TASK_STATEMENT_LENGTH} characters.`);
	}

	if (!isTrackId(result.suggestedTrackId)) {
		throw new Error(
			`Parser result suggestedTrackId "${String(result.suggestedTrackId)}" must be one of: ${TRACK_IDS.join(", ")}.`,
		);
	}
	const suggestedTrackId = result.suggestedTrackId;

	if (!isTierId(result.suggestedTier)) {
		throw new Error(
			`Parser result suggestedTier "${String(result.suggestedTier)}" must be one of: ${TIER_IDS.join(", ")}.`,
		);
	}
	const suggestedTier = result.suggestedTier;
	if (!isSourceKindAllowedForTier(suggestedTier, input.sourceKind)) {
		throw new Error(
			`suggestedTier "${suggestedTier}" is not allowed for sourceKind "${input.sourceKind}". Tiers T3-T5 require sourceKind "curated_external"; pick T1 or T2 for "${input.sourceKind}".`,
		);
	}

	if (!Array.isArray(result.syllabusNodeIds) || result.syllabusNodeIds.length > MAX_TASK_SYLLABUS_LINKS) {
		throw new Error(
			`Parser result syllabusNodeIds must be an array of at most ${MAX_TASK_SYLLABUS_LINKS} IDs.`,
		);
	}
	const validIdsForTrack = new Set(
		(input.syllabusCatalog[suggestedTrackId] ?? []).map((entry) => entry.id),
	);
	const seenNodeIds = new Set<string>();
	const syllabusNodeIds: string[] = [];
	const invalidNodeIds: string[] = [];
	for (const rawId of result.syllabusNodeIds) {
		if (typeof rawId !== "string" || !isValidNodeId(rawId)) {
			throw new Error(`Parser result contains invalid syllabus node ID "${String(rawId)}".`);
		}
		if (seenNodeIds.has(rawId)) {
			throw new Error(`Parser result contains duplicate syllabus node ID "${rawId}".`);
		}
		seenNodeIds.add(rawId);
		if (!validIdsForTrack.has(rawId)) {
			invalidNodeIds.push(rawId);
		} else {
			syllabusNodeIds.push(rawId);
		}
	}
	if (invalidNodeIds.length > 0) {
		throw new Error(
			`Unknown syllabusNodeIds for Track ${suggestedTrackId}: ${invalidNodeIds.join(", ")}. Choose only IDs present in the supplied ${suggestedTrackId} syllabus catalog.`,
		);
	}

	const subparts = normalizeTaskSubparts(result.subparts as readonly TaskSubpart[]);

	let suggestedSourceCitation: string | undefined;
	if (result.suggestedSourceCitation !== undefined) {
		if (typeof result.suggestedSourceCitation !== "string") {
			throw new Error("Parser result suggestedSourceCitation must be a string when provided.");
		}
		const trimmed = result.suggestedSourceCitation.trim();
		if (trimmed.length === 0 || trimmed.length > MAX_TASK_CITATION_LENGTH) {
			throw new Error(
				`Parser result suggestedSourceCitation must be 1-${MAX_TASK_CITATION_LENGTH} characters.`,
			);
		}
		suggestedSourceCitation = trimmed;
	}

	if (!Array.isArray(result.warnings) || result.warnings.length > MAX_PARSER_WARNINGS) {
		throw new Error(`Parser result warnings must be an array of at most ${MAX_PARSER_WARNINGS} strings.`);
	}
	const warnings: string[] = [];
	for (const rawWarning of result.warnings) {
		if (typeof rawWarning !== "string") {
			throw new Error("Each parser warning must be a non-empty string.");
		}
		const trimmed = rawWarning.trim();
		if (trimmed.length === 0 || trimmed.length > MAX_PARSER_WARNING_LENGTH) {
			throw new Error(`Each parser warning must be 1-${MAX_PARSER_WARNING_LENGTH} characters.`);
		}
		warnings.push(trimmed);
	}

	return {
		title,
		statement,
		suggestedTrackId,
		suggestedTier,
		syllabusNodeIds,
		subparts,
		...(suggestedSourceCitation !== undefined ? { suggestedSourceCitation } : {}),
		warnings,
	};
}

export function validateParserResult(
	result: unknown,
	context: Pick<PluginWorkerContext, "input">,
): void {
	if (!isParserWorkerInputLike(context.input)) {
		throw new Error("Parser worker context is missing a valid ParserWorkerInput payload.");
	}
	normalizeParsedProposal(result, context.input);
}

export function createParserWorkerDefinition(): PluginWorkerDefinition {
	return {
		id: PARSER_WORKER_ID,
		instructions: PARSER_WORKER_INSTRUCTIONS,
		resultSchema: PARSER_RESULT_SCHEMA,
		validateResult: (result, context) => {
			validateParserResult(result, context);
		},
	};
}

export function computeParserRequestHash(input: ParserRequestHashInput): string {
	const diagramsDigest = (input.diagrams ?? []).map((diagram) => ({
		id: diagram.id,
		mimeType: diagram.mimeType,
		caption: diagram.caption,
		srcSha256: createHash("sha256").update(diagram.src, "utf8").digest("hex"),
	}));
	const hasSpoiler =
		input.spoilerVault !== undefined &&
		(input.spoilerVault.referenceSolution !== undefined ||
			input.spoilerVault.markingScheme !== undefined);
	const spoilerVaultSha256 = hasSpoiler
		? createHash("sha256")
				.update(
					JSON.stringify({
						referenceSolution: input.spoilerVault?.referenceSolution ?? null,
						markingScheme: input.spoilerVault?.markingScheme ?? null,
					}),
					"utf8",
				)
				.digest("hex")
		: null;
	const canonical = JSON.stringify({
		preferredTrackId: input.preferredTrackId,
		sourceKind: input.sourceKind,
		originFormat: input.originFormat,
		importedFileName: input.importedFileName ?? null,
		preferredTier: input.preferredTier ?? null,
		rawStatementMarkdown: input.rawStatementMarkdown,
		diagrams: diagramsDigest,
		workspaceLinks: {
			ioiTestdataPath: input.workspaceLinks?.ioiTestdataPath ?? null,
			iaioWorkspacePath: input.workspaceLinks?.iaioWorkspacePath ?? null,
		},
		sourceCitation: input.sourceCitation ?? null,
		spoilerVaultSha256,
		model: {
			provider: input.model.provider,
			id: input.model.id,
			thinkingLevel: input.model.thinkingLevel ?? null,
		},
	});
	return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function cloneProposal(proposal: ParsedTaskProposal | undefined): ParsedTaskProposal | undefined {
	if (!proposal) return undefined;
	return {
		title: proposal.title,
		statement: proposal.statement,
		suggestedTrackId: proposal.suggestedTrackId,
		suggestedTier: proposal.suggestedTier,
		syllabusNodeIds: [...proposal.syllabusNodeIds],
		subparts: proposal.subparts.map((part) => ({
			id: part.id,
			label: part.label,
			prompt: part.prompt,
			...(part.maxPoints !== undefined ? { maxPoints: part.maxPoints } : {}),
		})),
		...(proposal.suggestedSourceCitation !== undefined
			? { suggestedSourceCitation: proposal.suggestedSourceCitation }
			: {}),
		warnings: [...proposal.warnings],
	};
}

export function toPublicParserDraftView(draft: StoredParserDraftRecord): PublicParserDraftView {
	const workspaceLinks = draft.workspaceLinks
		? {
				...(draft.workspaceLinks.ioiTestdataPath !== undefined
					? { ioiTestdataPath: draft.workspaceLinks.ioiTestdataPath }
					: {}),
				...(draft.workspaceLinks.iaioWorkspacePath !== undefined
					? { iaioWorkspacePath: draft.workspaceLinks.iaioWorkspacePath }
					: {}),
		  }
		: undefined;
	const proposal = cloneProposal(draft.proposal);
	return {
		id: draft.id,
		targetTaskId: draft.targetTaskId,
		requestId: draft.requestId,
		...(draft.workerTaskId !== undefined ? { workerTaskId: draft.workerTaskId } : {}),
		status: draft.status,
		preferredTrackId: draft.preferredTrackId,
		sourceKind: draft.sourceKind,
		originFormat: draft.originFormat,
		...(draft.importedFileName !== undefined ? { importedFileName: draft.importedFileName } : {}),
		...(draft.preferredTier !== undefined ? { preferredTier: draft.preferredTier } : {}),
		rawStatementMarkdown: draft.rawStatementMarkdown,
		diagrams: draft.diagrams.map((diagram) => ({
			id: diagram.id,
			src: diagram.src,
			mimeType: diagram.mimeType,
			caption: diagram.caption,
		})),
		...(workspaceLinks !== undefined ? { workspaceLinks } : {}),
		...(draft.sourceCitation !== undefined ? { sourceCitation: draft.sourceCitation } : {}),
		hasReferenceSolution: Boolean(draft.spoilerVault?.referenceSolution),
		hasMarkingScheme: Boolean(draft.spoilerVault?.markingScheme),
		provenancePreview: deriveTaskProvenance(draft.sourceKind, draft.spoilerVault !== undefined),
		...(proposal !== undefined ? { proposal } : {}),
		...(draft.error !== undefined ? { error: draft.error } : {}),
		...(draft.committedTaskId !== undefined ? { committedTaskId: draft.committedTaskId } : {}),
		createdAt: draft.createdAt,
		updatedAt: draft.updatedAt,
	};
}

export function isValidParsedTaskProposal(
	value: unknown,
	sourceKind?: TaskSourceKind,
): value is ParsedTaskProposal {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!PROPOSAL_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of PROPOSAL_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}
	const {
		title,
		statement,
		suggestedTrackId,
		suggestedTier,
		syllabusNodeIds,
		subparts,
		suggestedSourceCitation,
		warnings,
	} = value;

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
	if (!isTrackId(suggestedTrackId) || !isTierId(suggestedTier)) return false;
	if (sourceKind !== undefined && !isSourceKindAllowedForTier(suggestedTier, sourceKind)) {
		return false;
	}
	if (!Array.isArray(syllabusNodeIds) || syllabusNodeIds.length > MAX_TASK_SYLLABUS_LINKS) return false;
	const seenNodeIds = new Set<string>();
	for (const nodeId of syllabusNodeIds) {
		if (!isValidNodeId(nodeId) || seenNodeIds.has(nodeId)) return false;
		seenNodeIds.add(nodeId);
	}
	if (!Array.isArray(subparts) || subparts.length > MAX_TASK_SUBPARTS) return false;
	const seenSubpartIds = new Set<string>();
	for (const part of subparts) {
		if (!isValidSubpart(part) || seenSubpartIds.has(part.id)) return false;
		seenSubpartIds.add(part.id);
	}
	if (
		suggestedSourceCitation !== undefined &&
		(typeof suggestedSourceCitation !== "string" ||
			suggestedSourceCitation.trim().length === 0 ||
			suggestedSourceCitation.length > MAX_TASK_CITATION_LENGTH)
	) {
		return false;
	}
	if (!Array.isArray(warnings) || warnings.length > MAX_PARSER_WARNINGS) return false;
	for (const warning of warnings) {
		if (
			typeof warning !== "string" ||
			warning.trim().length === 0 ||
			warning.length > MAX_PARSER_WARNING_LENGTH
		) {
			return false;
		}
	}
	return true;
}

export function isValidStoredParserDraftRecord(value: unknown): value is StoredParserDraftRecord {
	if (!isPlainObject(value)) return false;
	for (const key of Object.keys(value)) {
		if (!STORED_DRAFT_ALLOWED_KEYS.has(key)) return false;
	}
	for (const required of STORED_DRAFT_REQUIRED_KEYS) {
		if (!Object.hasOwn(value, required)) return false;
	}

	const {
		id,
		targetTaskId,
		requestId,
		requestHash,
		workerTaskId,
		status,
		preferredTrackId,
		sourceKind,
		originFormat,
		importedFileName,
		preferredTier,
		rawStatementMarkdown,
		diagrams,
		workspaceLinks,
		sourceCitation,
		spoilerVault,
		proposal,
		error,
		committedTaskId,
		createdAt,
		updatedAt,
	} = value;

	if (!isValidNodeId(id) || !isValidNodeId(targetTaskId)) return false;
	if (
		typeof requestId !== "string" ||
		requestId.trim().length === 0 ||
		requestId.length > 120 ||
		CONTROL_CHAR_PATTERN.test(requestId)
	) {
		return false;
	}
	if (typeof requestHash !== "string" || !SHA256_HEX_PATTERN.test(requestHash)) return false;
	if (
		workerTaskId !== undefined &&
		(typeof workerTaskId !== "string" ||
			workerTaskId.trim().length === 0 ||
			workerTaskId.length > 120 ||
			CONTROL_CHAR_PATTERN.test(workerTaskId))
	) {
		return false;
	}
	if (!isParserDraftStatus(status)) return false;
	if (!isTrackId(preferredTrackId) || !isTaskSourceKind(sourceKind) || !isTaskOriginFormat(originFormat)) {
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
	if (preferredTier !== undefined) {
		if (!isTierId(preferredTier) || !isSourceKindAllowedForTier(preferredTier, sourceKind)) {
			return false;
		}
	}
	if (
		typeof rawStatementMarkdown !== "string" ||
		rawStatementMarkdown.trim().length === 0 ||
		rawStatementMarkdown.length > MAX_PARSER_RAW_MARKDOWN_LENGTH
	) {
		return false;
	}
	if (!Array.isArray(diagrams) || diagrams.length > MAX_TASK_DIAGRAMS) return false;
	const seenDiagramIds = new Set<string>();
	for (const diagram of diagrams) {
		if (!isValidDiagramAttachment(diagram) || seenDiagramIds.has(diagram.id)) return false;
		seenDiagramIds.add(diagram.id);
	}
	if (workspaceLinks !== undefined && !isValidWorkspaceLinks(workspaceLinks, preferredTrackId)) {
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
	if (spoilerVault !== undefined && !isValidSpoilerVault(spoilerVault)) return false;
	if (proposal !== undefined && !isValidParsedTaskProposal(proposal, sourceKind)) return false;
	if (
		error !== undefined &&
		(typeof error !== "string" || error.trim().length === 0 || error.length > MAX_PARSER_ERROR_LENGTH)
	) {
		return false;
	}
	if (committedTaskId !== undefined && !isValidNodeId(committedTaskId)) return false;
	if (!isValidIsoTimestamp(createdAt) || !isValidIsoTimestamp(updatedAt)) return false;

	return true;
}

export function isValidStoredParserDraftList(value: unknown): value is StoredParserDraftRecord[] {
	if (!Array.isArray(value)) return false;
	const seenIds = new Set<string>();
	const seenTargetTaskIds = new Set<string>();
	for (const item of value) {
		if (
			!isValidStoredParserDraftRecord(item) ||
			seenIds.has(item.id) ||
			seenTargetTaskIds.has(item.targetTaskId)
		) {
			return false;
		}
		seenIds.add(item.id);
		seenTargetTaskIds.add(item.targetTaskId);
	}
	return true;
}
