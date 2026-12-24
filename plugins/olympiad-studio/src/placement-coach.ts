import type {
	PluginAgentService,
	PluginAgentSnapshot,
	PluginInference,
	PluginInferenceRequest,
	PluginModelSpec,
} from "learnharness-plugin-api";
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

export const PLACEMENT_COACH_TIMEOUT_MS = 120_000;
const ANTIGRAVITY_PROVIDER = "antigravity";
const HEX4_PATTERN = /^[0-9a-fA-F]{4}$/;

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
	'outcome must be "pass" or "fail".',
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

function extractMessageText(message: PluginAgentSnapshot["messages"][number]): string {
	if (typeof message.content === "string") return message.content.trim();
	if (!Array.isArray(message.content)) return "";
	return message.content
		.map((block) => (block && block.type === "text" && typeof block.text === "string" ? block.text : ""))
		.join("\n")
		.trim();
}

function escapeInvalidBackslashesInJsonStrings(input: string): string {
	let output = "";
	let inString = false;
	let i = 0;
	while (i < input.length) {
		const ch = input[i]!;
		if (!inString) {
			output += ch;
			if (ch === '"') inString = true;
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
			if (next === '"' || next === "\\" || next === "/" || next === "b" || next === "f" || next === "n" || next === "r" || next === "t") {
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

function tryParseJsonObject(candidate: string): unknown | null {
	const trimmed = candidate.trim();
	if (trimmed.length === 0) return null;
	try {
		return JSON.parse(trimmed);
	} catch (error) {
		if (!(error instanceof SyntaxError)) return null;
		try {
			return JSON.parse(escapeInvalidBackslashesInJsonStrings(trimmed));
		} catch {
			return null;
		}
	}
}

export function parsePlacementCoachJson(rawText: string): unknown {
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
		if (parsed !== null) return parsed;
	}
	throw new Error("Diagnostic Placement coach returned invalid JSON.");
}

function graphExcerpt(graph: PlacementGraphContext): string {
	if (graph.matched.length === 0) {
		return "No matching Knowledge graph propositions were found for this branch.";
	}
	return graph.matched
		.map((proposition) => `- ${proposition.id}: ${proposition.name} — ${proposition.statement}`)
		.join("\n");
}

function definitionIdFor(model: PluginModelSpec): string {
	const raw = `placement_${model.provider}_${model.id}`.replace(/[^A-Za-z0-9_-]/g, "_");
	return raw.slice(0, 128);
}

async function withTimeout<T>(
	work: (signal: AbortSignal) => Promise<T>,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<T> {
	const controller = new AbortController();
	const onAbort = (): void => controller.abort(signal?.reason);
	if (signal?.aborted) {
		throw new Error("Diagnostic Placement coach request was aborted.");
	}
	signal?.addEventListener("abort", onAbort, { once: true });
	const timer = setTimeout(() => {
		controller.abort(new Error(`Diagnostic Placement coach request timed out after ${timeoutMs}ms.`));
	}, timeoutMs);
	try {
		return await work(controller.signal);
	} catch (cause) {
		if (controller.signal.aborted && !signal?.aborted) {
			const reason = controller.signal.reason;
			throw reason instanceof Error
				? reason
				: new Error(`Diagnostic Placement coach request timed out after ${timeoutMs}ms.`);
		}
		throw cause;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

async function completeJson(
	complete: PluginInference["complete"],
	model: PluginModelSpec,
	systemPrompt: string,
	userPrompt: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<unknown> {
	return withTimeout(async (combined) => {
		const request: PluginInferenceRequest = {
			model,
			purpose: "user",
			signal: combined,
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
		return parsePlacementCoachJson(text);
	}, timeoutMs, signal);
}

async function awaitAgentText(
	agents: PluginAgentService,
	sessionId: string,
	prompt: string,
	requestId: string,
	signal: AbortSignal,
): Promise<string> {
	const before = agents.get(sessionId);
	const sentPromptIndex = before.messages.length;
	await agents.send(sessionId, prompt, { requestId, purpose: "user" });
	const settled = await new Promise<PluginAgentSnapshot>((resolve, reject) => {
		let settledOnce = false;
		let unsubscribe: (() => void) | undefined;
		const finish = (snapshot: PluginAgentSnapshot): void => {
			if (settledOnce) return;
			settledOnce = true;
			unsubscribe?.();
			signal.removeEventListener("abort", onAbort);
			resolve(snapshot);
		};
		const onAbort = (): void => {
			if (settledOnce) return;
			settledOnce = true;
			unsubscribe?.();
			try {
				agents.abort(sessionId);
			} catch {
			}
			reject(new Error("Diagnostic Placement coach request was aborted."));
		};
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener("abort", onAbort, { once: true });
		unsubscribe = agents.subscribe(sessionId, (snapshot) => {
			if (snapshot.status !== "running") finish(snapshot);
		});
		const current = agents.get(sessionId);
		if (current.status !== "running") finish(current);
	});
	if (settled.status === "error") {
		throw new Error(settled.error ?? "Diagnostic Placement coach request failed.");
	}
	if (settled.status !== "idle") {
		throw new Error("Diagnostic Placement coach request did not complete.");
	}
	const last = settled.messages[settled.messages.length - 1];
	if (!last || last.role !== "assistant" || settled.messages.length <= sentPromptIndex + 1) {
		throw new Error("Diagnostic Placement coach returned an empty reply.");
	}
	const text = extractMessageText(last);
	if (text.length === 0) {
		throw new Error("Diagnostic Placement coach returned an empty reply.");
	}
	return text;
}

export function createPlacementCoach(deps: {
	readonly resolveCoachModel: () => Promise<{ readonly spec: PluginModelSpec }>;
	readonly complete: PluginInference["complete"];
	readonly agents?: PluginAgentService;
	readonly timeoutMs?: number;
}): PlacementCoach {
	const timeoutMs = Math.max(100, Math.trunc(deps.timeoutMs ?? PLACEMENT_COACH_TIMEOUT_MS));
	const registered = new Set<string>();

	async function runCoachJson(
		systemPrompt: string,
		userPrompt: string,
		signal?: AbortSignal,
	): Promise<unknown> {
		const model = await deps.resolveCoachModel();
		if (model.spec.provider !== ANTIGRAVITY_PROVIDER) {
			return completeJson(deps.complete, model.spec, systemPrompt, userPrompt, timeoutMs, signal);
		}
		if (!deps.agents) {
			throw new Error("Diagnostic Placement needs the plugin agent service for Antigravity coach models.");
		}
		const agents = deps.agents;
		return withTimeout(async (combined) => {
			const definitionId = definitionIdFor(model.spec);
			if (!registered.has(definitionId)) {
				agents.register({
					id: definitionId,
					instructions: `${AUTHOR_SYSTEM_PROMPT} ${SCORE_SYSTEM_PROMPT}`,
					model: model.spec,
					tools: [],
					maxTurns: 1,
				});
				registered.add(definitionId);
			}
			const session = agents.create(definitionId);
			const text = await awaitAgentText(
				agents,
				session.id,
				`${systemPrompt}\n\n${userPrompt}`,
				`placement_${Date.now()}_${Math.random().toString(16).slice(2)}`,
				combined,
			);
			return parsePlacementCoachJson(text);
		}, timeoutMs, signal);
	}

	return {
		async authorCheck(input) {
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
			const parsed = await runCoachJson(AUTHOR_SYSTEM_PROMPT, userPrompt, input.signal);
			if (!isValidAuthoredPlacementCheck(parsed)) {
				throw new Error("Diagnostic Placement coach authored an invalid check.");
			}
			return parsed;
		},

		async scoreAnswer(input) {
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
			const parsed = await runCoachJson(SCORE_SYSTEM_PROMPT, userPrompt, input.signal);
			if (!isValidScoredPlacementAnswer(parsed)) {
				throw new Error("Diagnostic Placement coach returned an invalid score.");
			}
			return parsed;
		},
	};
}
