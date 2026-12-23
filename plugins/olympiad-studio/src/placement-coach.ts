import type { PluginInference, PluginInferenceRequest, PluginModelSpec } from "learnharness-plugin-api";
import type { SyllabusNode, TierId, TrackId } from "./domain.ts";
import {
	isValidAuthoredPlacementCheck,
	isValidScoredPlacementAnswer,
	type AuthoredPlacementCheck,
	type PlacementGraphContext,
	type PublicScoredPlacementCheck,
	type ScoredPlacementAnswer,
	type StoredPlacementCheck,
} from "./placement.ts";

export interface PlacementCoach {
	authorCheck(input: {
		readonly trackId: TrackId;
		readonly branch: SyllabusNode;
		readonly probeTier: TierId;
		readonly checkIndex: 1 | 2 | 3 | 4 | 5;
		readonly prior: readonly PublicScoredPlacementCheck[];
		readonly graph: PlacementGraphContext;
		readonly signal?: AbortSignal;
	}): Promise<AuthoredPlacementCheck>;

	scoreAnswer(input: {
		readonly trackId: TrackId;
		readonly branch: SyllabusNode;
		readonly check: StoredPlacementCheck;
		readonly answer: string;
		readonly graph: PlacementGraphContext;
		readonly signal?: AbortSignal;
	}): Promise<ScoredPlacementAnswer>;
}

const AUTHOR_SYSTEM_PROMPT = [
	"You author one short Diagnostic Placement check for Olympiad Studio.",
	"The check is a textual probe, including for IOI and IAIO.",
	"Return only JSON with keys skillFocus, prompt, scoringKey, and graphPropositionIds.",
	"scoringKey must contain expectedPoints (string array) and passRule (string).",
	"Do not include the scoring key inside prompt.",
	"Keep the prompt solvable in a few minutes at the requested Tier.",
].join(" ");

const SCORE_SYSTEM_PROMPT = [
	"You score one Diagnostic Placement answer for Olympiad Studio.",
	"Scoring is binary pass or fail.",
	"Return only JSON with keys outcome and feedback.",
	"outcome must be \"pass\" or \"fail\".",
	"Do not reveal hidden scoring keys in feedback.",
].join(" ");

function extractReplyText(reply: Awaited<ReturnType<PluginInference["complete"]>>): string {
	if (!Array.isArray(reply.content)) return "";
	const chunks: string[] = [];
	for (const block of reply.content) {
		if (block && block.type === "text" && typeof block.text === "string") {
			const trimmed = block.text.trim();
			if (trimmed.length > 0) chunks.push(trimmed);
		}
	}
	return chunks.join("\n\n").trim();
}

function parseJsonObject(text: string): unknown {
	const trimmed = text.trim();
	const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
	const payload = fenced?.[1]?.trim() ?? trimmed;
	return JSON.parse(payload);
}

function graphExcerpt(graph: PlacementGraphContext): string {
	if (graph.matched.length === 0) {
		return "No matching Knowledge graph propositions were found for this branch.";
	}
	return graph.matched
		.map((proposition) => `- ${proposition.id}: ${proposition.name} — ${proposition.statement}`)
		.join("\n");
}

async function completeJson(
	complete: PluginInference["complete"],
	model: PluginModelSpec,
	systemPrompt: string,
	userPrompt: string,
	signal?: AbortSignal,
): Promise<unknown> {
	const request: PluginInferenceRequest = {
		model,
		purpose: "user",
		...(signal !== undefined ? { signal } : {}),
		options: { maxRetries: 0 },
		context: {
			systemPrompt,
			messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
		},
	};
	const reply = await complete(request);
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		throw new Error(reply.errorMessage?.trim() || "Diagnostic Placement coach request failed.");
	}
	const text = extractReplyText(reply);
	if (text.length === 0) {
		throw new Error("Diagnostic Placement coach returned an empty reply.");
	}
	try {
		return parseJsonObject(text);
	} catch {
		throw new Error("Diagnostic Placement coach returned invalid JSON.");
	}
}

export function createPlacementCoach(deps: {
	readonly resolveCoachModel: () => Promise<{ readonly spec: PluginModelSpec }>;
	readonly complete: PluginInference["complete"];
}): PlacementCoach {
	return {
		async authorCheck(input) {
			const model = await deps.resolveCoachModel();
			const prior =
				input.prior.length === 0
					? "None."
					: input.prior
							.map(
								(check) =>
									`- Check ${check.index} (${check.probeTier}) ${check.outcome}: ${check.feedback}`,
							)
							.join("\n");
			const userPrompt = [
				"Author a Diagnostic Placement check.",
				`Track: ${input.trackId}`,
				`Branch: ${input.branch.id} · ${input.branch.title}`,
				`Probe Tier: ${input.probeTier}`,
				`Check index: ${input.checkIndex} of 3-5`,
				`Branch notes: ${input.branch.notes}`,
				`Branch keywords: ${input.branch.keywords.join(", ") || "(none)"}`,
				"Prior scored checks:",
				prior,
				"Read-only Knowledge graph context:",
				graphExcerpt(input.graph),
			].join("\n");
			const parsed = await completeJson(
				deps.complete,
				model.spec,
				AUTHOR_SYSTEM_PROMPT,
				userPrompt,
				input.signal,
			);
			if (!isValidAuthoredPlacementCheck(parsed)) {
				throw new Error("Diagnostic Placement coach authored an invalid check.");
			}
			return parsed;
		},

		async scoreAnswer(input) {
			const model = await deps.resolveCoachModel();
			const userPrompt = [
				"Score a Diagnostic Placement answer.",
				`Track: ${input.trackId}`,
				`Branch: ${input.branch.id} · ${input.branch.title}`,
				`Probe Tier: ${input.check.probeTier}`,
				`Skill focus: ${input.check.skillFocus}`,
				`Prompt: ${input.check.prompt}`,
				`Learner answer: ${input.answer}`,
				`Expected points: ${input.check.scoringKey.expectedPoints.join(" | ")}`,
				`Pass rule: ${input.check.scoringKey.passRule}`,
				"Read-only Knowledge graph context:",
				graphExcerpt(input.graph),
			].join("\n");
			const parsed = await completeJson(
				deps.complete,
				model.spec,
				SCORE_SYSTEM_PROMPT,
				userPrompt,
				input.signal,
			);
			if (!isValidScoredPlacementAnswer(parsed)) {
				throw new Error("Diagnostic Placement coach returned an invalid score.");
			}
			return parsed;
		},
	};
}
