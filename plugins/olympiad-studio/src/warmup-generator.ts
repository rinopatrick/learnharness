import { isPlainObject, isTierId, isTrackId, isValidNodeId, type TierId, type TrackId } from "./domain.ts";
import {
	MAX_MARKING_SCHEME_LENGTH,
	MAX_REFERENCE_SOLUTION_LENGTH,
	MAX_SUBPART_LABEL_LENGTH,
	MAX_SUBPART_PROMPT_LENGTH,
	MAX_TASK_STATEMENT_LENGTH,
	MAX_TASK_SUBPARTS,
	MAX_TASK_TITLE_LENGTH,
	type TaskSubpart,
} from "./tasks.ts";
import { isVerificationRuntime, type VerificationRuntime } from "./verification-records.ts";
import { MAX_LOCAL_VERIFIER_SCRIPT_LENGTH } from "./local-verifier.ts";

export const WARMUP_TIERS = ["T1", "T2"] as const;
export type WarmupTier = (typeof WARMUP_TIERS)[number];

const WARMUP_TIER_SET: ReadonlySet<string> = new Set(WARMUP_TIERS);

export interface GenerateWarmupTaskInput {
	readonly trackId: TrackId;
	readonly tier: TierId;
	readonly syllabusNodeId: string;
	readonly focus?: string;
	readonly expectedRevision: number;
}

export interface GeneratedWarmupDraft {
	readonly title: string;
	readonly statement: string;
	readonly subparts: readonly TaskSubpart[];
	readonly referenceSolution: string;
	readonly markingScheme?: string;
	readonly checkScript?: string;
	readonly checkRuntime?: VerificationRuntime;
}

export function isWarmupTier(value: unknown): value is WarmupTier {
	return typeof value === "string" && WARMUP_TIER_SET.has(value);
}

export function assertWarmupGenerationAllowed(input: {
	readonly trackId: unknown;
	readonly tier: unknown;
	readonly syllabusNodeId: unknown;
}): { readonly trackId: TrackId; readonly tier: WarmupTier; readonly syllabusNodeId: string } {
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID "${String(input.trackId)}".`);
	}
	if (!isTierId(input.tier)) {
		throw new Error(`Invalid Tier ID "${String(input.tier)}".`);
	}
	if (!isWarmupTier(input.tier)) {
		throw new Error("Warm-up generation is only allowed for Tiers T1 and T2.");
	}
	if (!isValidNodeId(input.syllabusNodeId)) {
		throw new Error("Warm-up generation requires a valid syllabus node ID.");
	}
	return {
		trackId: input.trackId,
		tier: input.tier,
		syllabusNodeId: input.syllabusNodeId,
	};
}

function requireBounded(value: unknown, field: string, max: number): string {
	if (typeof value !== "string") throw new Error(`Generated warm-up ${field} must be a string.`);
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > max) {
		throw new Error(`Generated warm-up ${field} must be 1-${max} characters.`);
	}
	return trimmed;
}

export function parseGeneratedWarmupDraft(raw: unknown): GeneratedWarmupDraft {
	const value = typeof raw === "string" ? parseJsonObject(raw) : raw;
	if (!isPlainObject(value)) {
		throw new Error("Warm-up generator must return a JSON object.");
	}
	const title = requireBounded(value.title, "title", MAX_TASK_TITLE_LENGTH);
	const statement = requireBounded(value.statement, "statement", MAX_TASK_STATEMENT_LENGTH);
	const referenceSolution = requireBounded(
		value.referenceSolution,
		"referenceSolution",
		MAX_REFERENCE_SOLUTION_LENGTH,
	);
	const subparts: TaskSubpart[] = [];
	if (value.subparts !== undefined) {
		if (!Array.isArray(value.subparts) || value.subparts.length > MAX_TASK_SUBPARTS) {
			throw new Error("Generated warm-up subparts must be an array.");
		}
		const seen = new Set<string>();
		for (const part of value.subparts) {
			if (!isPlainObject(part) || !isValidNodeId(part.id)) {
				throw new Error("Generated warm-up subpart IDs must be valid.");
			}
			if (seen.has(part.id)) throw new Error(`Duplicate generated subpart ID "${part.id}".`);
			seen.add(part.id);
			subparts.push({
				id: part.id,
				label: requireBounded(part.label, "subpart label", MAX_SUBPART_LABEL_LENGTH),
				prompt: requireBounded(part.prompt, "subpart prompt", MAX_SUBPART_PROMPT_LENGTH),
			});
		}
	}
	let markingScheme: string | undefined;
	if (value.markingScheme !== undefined && value.markingScheme !== null && value.markingScheme !== "") {
		markingScheme = requireBounded(value.markingScheme, "markingScheme", MAX_MARKING_SCHEME_LENGTH);
	}
	let checkScript: string | undefined;
	let checkRuntime: VerificationRuntime | undefined;
	if (typeof value.checkScript === "string" && value.checkScript.trim().length > 0) {
		checkScript = value.checkScript.trim();
		if (checkScript.length > MAX_LOCAL_VERIFIER_SCRIPT_LENGTH) {
			throw new Error("Generated warm-up checkScript is too long.");
		}
		checkRuntime = isVerificationRuntime(value.checkRuntime) ? value.checkRuntime : "python";
	}
	return {
		title,
		statement,
		subparts,
		referenceSolution,
		...(markingScheme !== undefined ? { markingScheme } : {}),
		...(checkScript !== undefined ? { checkScript, checkRuntime } : {}),
	};
}

function parseJsonObject(raw: string): unknown {
	const trimmed = raw.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
	const body = fenced?.[1] ?? trimmed;
	try {
		return JSON.parse(body);
	} catch {
		const start = body.indexOf("{");
		const end = body.lastIndexOf("}");
		if (start >= 0 && end > start) {
			return JSON.parse(body.slice(start, end + 1));
		}
		throw new Error("Warm-up generator returned invalid JSON.");
	}
}

export function buildWarmupGeneratorPrompt(input: {
	readonly trackId: TrackId;
	readonly tier: WarmupTier;
	readonly syllabusNodeId: string;
	readonly syllabusTitle: string;
	readonly focus?: string;
}): string {
	return [
		`Generate one original ${input.tier} warm-up Task for Track ${input.trackId}.`,
		`Syllabus node: ${input.syllabusNodeId} (${input.syllabusTitle}).`,
		input.focus ? `Learner focus: ${input.focus}` : "Keep the task focused and self-contained.",
		"Return only a JSON object with keys:",
		"title, statement, subparts (array of {id,label,prompt}, may be empty), referenceSolution, optional markingScheme, optional checkScript, optional checkRuntime (python or g++).",
		"The statement must be complete. The referenceSolution belongs in the spoiler vault and must not appear in the statement.",
		"If a local check is useful, include a short Python or C++ checkScript that prints a verdict. Do not require network access.",
	].join("\n");
}
