import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { GraphSnapshot, PluginInferenceRequest } from "learnharness-plugin-api";
import type {
	CancelPlacementOutput,
	StartPlacementOutput,
	StudioState,
	SubmitPlacementAnswerOutput,
} from "../src/protocol.ts";
import {
	FakeClock,
	FakePluginAgentService,
	cleanupDir,
	createHarness,
	makeCatalog,
	makeTempDir,
} from "./coach-harness.ts";

const HIDDEN_KEY = "HIDDEN_PLACEMENT_SCORING_KEY_4411";

function promptText(request: PluginInferenceRequest): string {
	const messages = request.context.messages ?? [];
	return messages
		.map((message) => {
			if (typeof message.content === "string") return message.content;
			if (!Array.isArray(message.content)) return "";
			return message.content
				.map((block) => (block && typeof block === "object" && "text" in block ? String(block.text) : ""))
				.join("\n");
		})
		.join("\n");
}

function placementCoachResponder(request: PluginInferenceRequest): string {
	const prompt = `${request.context.systemPrompt ?? ""}\n${promptText(request)}`;
	if (prompt.includes("Score a Diagnostic Placement answer")) {
		const fail = /Learner answer:.*fail/i.test(prompt);
		return JSON.stringify({
			outcome: fail ? "fail" : "pass",
			feedback: fail ? "The check was not passed." : "The check was passed.",
		});
	}
	const probe = /Probe Tier: (T[1-5])/.exec(prompt)?.[1] ?? "T1";
	return JSON.stringify({
		skillFocus: `Probe ${probe}`,
		prompt: `Diagnostic Placement check at ${probe}.`,
		scoringKey: {
			expectedPoints: [HIDDEN_KEY],
			passRule: "Award pass when the learner answer is complete.",
		},
		graphPropositionIds: prompt.includes("n_vieta") ? ["n_vieta"] : [],
	});
}

function makePlacementGraph(): GraphSnapshot {
	return {
		nodes: [],
		propositions: [
			{
				id: "n_vieta",
				name: "Vieta's Formulas",
				statement: "Symmetric sums of polynomial roots equal signed coefficient ratios.",
				aliases: ["Vieta formula"],
				createdAt: "2026-12-22T00:00:00.000Z",
				provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
			},
		],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [
			{
				id: "arg_alg_1",
				premises: ["n_vieta"],
				conclusion: "n_vieta",
				provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
				createdAt: "2026-12-22T00:00:00.000Z",
			},
		],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	};
}

async function answerUntilComplete(
	harness: ReturnType<typeof createHarness>,
	run: StartPlacementOutput["run"],
	answerFor: (probeTier: string, index: number) => string,
): Promise<SubmitPlacementAnswerOutput> {
	let current = run;
	let last: SubmitPlacementAnswerOutput | undefined;
	while (current.status === "awaiting_answer") {
		const state = await harness.call<StudioState>("get-state");
		last = await harness.call<SubmitPlacementAnswerOutput>("submit-placement-answer", {
			runId: current.id,
			checkId: current.openCheck.id,
			answer: answerFor(current.openCheck.probeTier, current.openCheck.index),
			expectedRevision: state.revisions.placement,
		});
		current = last.run;
	}
	assert.ok(last, "Diagnostic Placement must submit at least one answer");
	return last;
}

describe("Diagnostic Placement backend RPCs", () => {
	test("runs a bounded T1-start diagnostic on every Track without creating Attempts or leaking scoring keys", async () => {
		for (const trackId of ["IMO", "IPhO", "IOI", "IAIO"] as const) {
			const dataDir = makeTempDir("olympiad-studio-placement-");
			const harness = createHarness({
				dataDirectory: dataDir,
				clock: new FakeClock(),
				graph: makePlacementGraph(),
				completeResponder: placementCoachResponder,
			});
			try {
				assert.equal(fs.existsSync(path.join(dataDir, "placement.json")), false);
				const initial = await harness.call<StudioState>("get-state");
				assert.equal(initial.revisions.placement, 0);
				assert.deepEqual(initial.attempts, []);
				const branchNodeId = initial.syllabi[trackId][0]!.id;
				const started = await harness.call<StartPlacementOutput>("start-placement", {
					trackId,
					branchNodeId,
					expectedRevision: initial.revisions.placement,
				});
				assert.equal(started.run.status, "awaiting_answer");
				if (started.run.status !== "awaiting_answer") throw new Error("expected awaiting run");
				assert.equal(started.run.openCheck.probeTier, "T1");
				assert.equal(JSON.stringify(started).includes(HIDDEN_KEY), false);
				assert.equal(fs.existsSync(path.join(dataDir, "placement.json")), true);

				const finished = await answerUntilComplete(harness, started.run, () => "pass");
				assert.equal(finished.run.status, "completed");
				if (finished.run.status !== "completed") throw new Error("expected completed run");
				assert.ok(finished.run.summary.scoredChecks.length >= 3);
				assert.ok(finished.run.summary.scoredChecks.length <= 5);
				assert.equal(finished.state.placements[trackId][branchNodeId]?.tier, finished.run.placement.tier);
				assert.equal(finished.state.attempts.length, 0);
				assert.equal(JSON.stringify(finished).includes(HIDDEN_KEY), false);
				assert.equal(finished.state.syllabi[trackId][0]?.tier, initial.syllabi[trackId][0]?.tier);
				assert.equal(harness.learningCalls.listSessions, 0);
				assert.equal(harness.learningCalls.getSession, 0);
				assert.equal(harness.learningCalls.readGraphFile, 0);
				assert.ok(harness.learningCalls.graph > 0);
			} finally {
				await harness.deactivate();
				cleanupDir(dataDir);
			}
		}
	});

	test("recalibrates one syllabus branch without wiping sibling placements or Attempt history", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-");
		const harness = createHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			graph: makePlacementGraph(),
			completeResponder: placementCoachResponder,
		});
		try {
			const initial = await harness.call<StudioState>("get-state");
			const created = await harness.call<{ state: StudioState; task: { id: string } }>("create-task", {
				trackId: "IMO",
				tier: "T2",
				title: "Algebra warmup",
				statement: "Solve for x.",
				syllabusNodeIds: ["imo-alg"],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				expectedRevision: initial.revisions.tasks,
			});
			await harness.call("start-attempt", {
				taskId: created.task.id,
				expectedRevision: created.state.revisions.attempts,
			});
			const afterAttempt = await harness.call<StudioState>("get-state");
			const priorAttemptCount = afterAttempt.attempts.length;
			assert.equal(priorAttemptCount, 1);

			const first = await harness.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: afterAttempt.revisions.placement,
			});
			await answerUntilComplete(harness, first.run, (tier) => (tier === "T3" ? "fail T3" : "pass"));
			const afterAlg = await harness.call<StudioState>("get-state");
			assert.equal(afterAlg.placements.IMO["imo-alg"]?.tier, "T2");
			assert.equal(afterAlg.attempts.length, priorAttemptCount);

			const comb = await harness.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-comb",
				expectedRevision: afterAlg.revisions.placement,
			});
			await answerUntilComplete(harness, comb.run, (tier) => (tier === "T5" || tier === "T4" ? "fail" : "pass"));
			const beforeRerun = await harness.call<StudioState>("get-state");
			assert.equal(beforeRerun.placements.IMO["imo-comb"]?.tier, "T3");

			const rerun = await harness.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: beforeRerun.revisions.placement,
			});
			await answerUntilComplete(harness, rerun.run, (tier) => (tier === "T5" ? "fail T5" : "pass"));
			const afterRerun = await harness.call<StudioState>("get-state");
			assert.equal(afterRerun.placements.IMO["imo-alg"]?.tier, "T4");
			assert.equal(afterRerun.placements.IMO["imo-comb"]?.tier, "T3");
			assert.equal(afterRerun.attempts.length, priorAttemptCount);
			assert.equal(afterRerun.syllabi.IMO[0]?.tier, "T2");
			assert.equal(harness.learningCalls.listSessions, 0);
			assert.equal(harness.learningCalls.readGraphFile, 0);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("resumes the same active branch, rejects a different branch until cancel, and reloads the in-progress run", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-");
		const clock = new FakeClock();
		const first = createHarness({
			dataDirectory: dataDir,
			clock,
			completeResponder: placementCoachResponder,
		});
		try {
			const state = await first.call<StudioState>("get-state");
			const started = await first.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: state.revisions.placement,
			});
			const completeCalls = first.visionRequests.length;
			const resumed = await first.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: started.state.revisions.placement,
			});
			assert.equal(resumed.run.id, started.run.id);
			assert.equal(first.visionRequests.length, completeCalls);

			await assert.rejects(
				() =>
					first.call("start-placement", {
						trackId: "IMO",
						branchNodeId: "imo-comb",
						expectedRevision: resumed.state.revisions.placement,
					}),
				/Cancel that run/,
			);

			await first.deactivate();
			const restarted = createHarness({
				dataDirectory: dataDir,
				clock,
				completeResponder: placementCoachResponder,
			});
			try {
				const reloaded = await restarted.call<StudioState>("get-state");
				assert.equal(reloaded.activePlacementRuns.IMO?.id, started.run.id);
				assert.equal(reloaded.activePlacementRuns.IMO?.openCheck.probeTier, "T1");
				assert.equal(JSON.stringify(reloaded).includes(HIDDEN_KEY), false);

				const cancelled = await restarted.call<CancelPlacementOutput>("cancel-placement", {
					runId: started.run.id,
					expectedRevision: reloaded.revisions.placement,
				});
				assert.equal(cancelled.state.activePlacementRuns.IMO, undefined);
				assert.equal(cancelled.state.placements.IMO["imo-alg"], undefined);
			} finally {
				await restarted.deactivate();
			}
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("fails start-placement when the coach slot is unconfigured and uses read-only Knowledge graph context", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-");
		const catalog = makeCatalog({
			slots: {
				strong: null,
				cheap: { model: { provider: "deepseek", id: "deepseek-r1" }, thinkingLevel: "low" },
				vision: { model: { provider: "google", id: "gemini-2.5-pro" } },
			},
		});
		const blocked = createHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			catalog,
			completeResponder: placementCoachResponder,
		});
		try {
			const state = await blocked.call<StudioState>("get-state");
			await assert.rejects(
				() =>
					blocked.call("start-placement", {
						trackId: "IMO",
						branchNodeId: "imo-alg",
						expectedRevision: state.revisions.placement,
					}),
				/coach.*strong|strong.*not configured/i,
			);
			assert.equal(fs.existsSync(path.join(dataDir, "placement.json")), false);
		} finally {
			await blocked.deactivate();
			cleanupDir(dataDir);
		}

		const graphDir = makeTempDir("olympiad-studio-placement-");
		const harness = createHarness({
			dataDirectory: graphDir,
			clock: new FakeClock(),
			graph: makePlacementGraph(),
			completeResponder: (request) => {
				const prompt = `${request.context.systemPrompt ?? ""}\n${promptText(request)}`;
				if (prompt.includes("Author a Diagnostic Placement check")) {
					assert.match(prompt, /Vieta's Formulas/);
					assert.match(prompt, /Symmetric sums of polynomial roots/);
				}
				return placementCoachResponder(request);
			},
		});
		try {
			const state = await harness.call<StudioState>("get-state");
			await harness.call("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: state.revisions.placement,
			});
			assert.equal(harness.learningCalls.listSessions, 0);
			assert.equal(harness.learningCalls.getSession, 0);
			assert.equal(harness.learningCalls.readGraphFile, 0);
		} finally {
			await harness.deactivate();
			cleanupDir(graphDir);
		}
	});

	test("runs Diagnostic Placement through plugin agents when the coach model is Antigravity", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-");
		const catalog = makeCatalog({
			models: [
				{
					id: "agy-strong",
					name: "Antigravity Strong",
					provider: "antigravity",
					reasoning: true,
					input: ["text"],
					supportedLevels: ["off", "low", "medium", "high"],
					cost: null,
					contextWindow: 200_000,
					maxTokens: 16_384,
				},
			],
			providers: [{ id: "antigravity", envVar: "ANTIGRAVITY", keyPresent: true }],
			slots: {
				strong: { model: { provider: "antigravity", id: "agy-strong" }, thinkingLevel: "high" },
				cheap: { model: { provider: "antigravity", id: "agy-strong" }, thinkingLevel: "low" },
				vision: { model: { provider: "antigravity", id: "agy-strong" } },
			},
		});
		const agents = new FakePluginAgentService(async (turn) => {
			const prompt = turn.prompt;
			if (prompt.includes("Score a Diagnostic Placement answer")) {
				return JSON.stringify({ outcome: "pass", feedback: "The check was passed." });
			}
			return JSON.stringify({
				skillFocus: "Probe T1",
				prompt: "Diagnostic Placement check at T1.",
				scoringKey: { expectedPoints: [HIDDEN_KEY], passRule: "Award pass when complete." },
				graphPropositionIds: [],
			});
		});
		const harness = createHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			catalog,
			agentService: agents,
			completeResponder: () => {
				throw new Error("Antigravity Diagnostic Placement must not call inference.complete");
			},
		});
		try {
			const state = await harness.call<StudioState>("get-state");
			const started = await harness.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: state.revisions.placement,
			});
			assert.equal(started.run.status, "awaiting_answer");
			assert.ok(agents.sendCalls.length >= 1);
			assert.equal(harness.visionRequests.length, 0);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("drops orphan placements when a syllabus node is gone and keeps public state free of scoring keys", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-");
		const harness = createHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			completeResponder: placementCoachResponder,
		});
		try {
			const state = await harness.call<StudioState>("get-state");
			const started = await harness.call<StartPlacementOutput>("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-alg",
				expectedRevision: state.revisions.placement,
			});
			await answerUntilComplete(harness, started.run, () => "pass");
			await harness.deactivate();

			const syllabusPath = path.join(dataDir, "syllabus.json");
			const envelope = JSON.parse(fs.readFileSync(syllabusPath, "utf8")) as {
				value: { IMO: Array<{ id: string }> };
			};
			envelope.value.IMO = envelope.value.IMO.filter((node) => node.id !== "imo-alg");
			fs.writeFileSync(syllabusPath, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");

			const restarted = createHarness({
				dataDirectory: dataDir,
				clock: new FakeClock(),
				completeResponder: placementCoachResponder,
			});
			try {
				const reloaded = await restarted.call<StudioState>("get-state");
				assert.equal(reloaded.placements.IMO["imo-alg"], undefined);
				assert.equal(JSON.stringify(reloaded).includes(HIDDEN_KEY), false);
			} finally {
				await restarted.deactivate();
			}
		} finally {
			cleanupDir(dataDir);
		}
	});
});
