import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ModelCatalogResponse } from "learnharness-plugin-api";
import { computeHintGateState, type StoredPresolveRecord } from "../src/hints.ts";
import type {
	AddAttemptAttachmentOutput,
	AddAttemptObservationOutput,
	AttemptMutationOutput,
	CancelStagedHintOutput,
	CompleteAttemptOutput,
	CreateTaskOutput,
	GetAttemptOutput,
	GetTaskOutput,
	RequestStagedHintOutput,
	StartAttemptOutput,
	StateMutationOutput,
	StudioState,
	UpdateTaskOutput,
} from "../src/protocol.ts";
import { PRESOLVER_AGENT_PREFIX, SEARCH_COACH_AGENT_PREFIX } from "../src/search-coach.ts";
import {
	T0_ISO,
	MINUTE_MS,
	PNG_RAW,
	PNG_URI,
	JPEG_RAW,
	JPEG_URI,
	SECRET_REF_SOLUTION,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_BODY,
	FakeClock,
	makeTempDir,
	cleanupDir,
	FakePluginAgentService,
	createHarness,
	assertNoSecretLeak,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
} from "./coach-harness.ts";

describe("Olympiad Studio Managed Agent Search Coach & Staged Hints (H1-H4)", () => {
	test("enforces friction gate before AI calls, registers dedicated Managed Agent without touching core Practice, and progresses H1-H4 durably across restart without leaking spoilers", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const observedGroundings: Array<Record<string, unknown>> = [];
		const observedLearnerWork: Array<Record<string, unknown>> = [];

		const agentService = new FakePluginAgentService(async (turn) => {
			assert.ok(turn.definition.id.startsWith(`${SEARCH_COACH_AGENT_PREFIX}_`));
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);

			await assert.rejects(
				() => turn.callTool("read_task_grounding", { attemptId: "unrelated_attempt_999" }),
				/Unauthorized or inactive attemptId/,
			);

			const groundingRes = await turn.callTool("read_task_grounding", { attemptId });
			const groundingJson = JSON.parse(
				(groundingRes.content[0] as { type: "text"; text: string }).text,
			) as Record<string, unknown>;
			observedGroundings.push(groundingJson);

			const workRes = await turn.callTool("read_learner_work", { attemptId });
			const workJson = JSON.parse(
				(workRes.content[0] as { type: "text"; text: string }).text,
			) as Record<string, unknown>;
			observedLearnerWork.push(workJson);

			const rung = String(workJson.requestedRung);
			return `Guided ${rung} nudge tailored to your observation.`;
		});

		const first = createHarness({ dataDirectory: dataDir, clock, agentService });
		let taskId = "";
		let attemptId = "";

		try {
			assert.equal(first.agents.registeredHistory.length, 0, "Activation must not touch ctx.agents");
			assert.equal(first.catalogCalls.length, 0, "Activation must not touch ctx.inference");

			const s0 = await first.call<StudioState>("get-state");
			const created = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "IMO Cyclic Sum Inequality",
				statement: "For positive $a,b,c$ with $abc=1$, prove $\\sum \\frac{1}{a^3+b^3+1} \\le 1$.",
				subparts: [
					{ id: "part-1", label: "Part 1", prompt: "Bound $a^3+b^3$.", maxPoints: 3 },
					{ id: "part-2", label: "Part 2", prompt: "Sum cyclically.", maxPoints: 4 },
				],
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 90,
				spoilerVault: {
					referenceSolution: SECRET_REF_SOLUTION,
					markingScheme: SECRET_MARKING_SCHEME,
				},
				expectedRevision: s0.revisions.tasks,
			});
			taskId = created.task.id;

			const started = await first.call<StartAttemptOutput>("start-attempt", {
				taskId,
				expectedRevision: created.state.revisions.attempts,
			});
			attemptId = started.attempt.id;
			let rev = started.state.revisions.attempts;

			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						expectedRevision: rev,
					}),
				/Log at least one observation/i,
			);
			assert.equal(first.agents.registeredHistory.length, 0, "Friction gate must block before agent register");
			assert.equal(first.catalogCalls.length, 0, "Friction gate must block before inference.catalog");

			clock.advanceMinutes(5);
			const obsA = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Equality holds at a = b = c = 1.",
				subpartId: "part-1",
				expectedRevision: rev,
			});
			rev = obsA.state.revisions.attempts;

			const obsB = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "dead_end",
				text: "Direct Cauchy-Schwarz on the denominators was too loose.",
				expectedRevision: rev,
			});
			rev = obsB.state.revisions.attempts;

			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						rung: "H2",
						expectedRevision: rev,
					}),
				/Expected next hint rung "H1"/,
			);
			assert.equal(first.agents.sendCalls.length, 0, "Out-of-order rung must reject before AI call");

			clock.advanceMinutes(3);
			const h1 = await first.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				rung: "H1",
				subpartId: "part-1",
				requestId: "req_h1_fixed",
				expectedRevision: rev,
			});
			rev = h1.state.revisions.attempts;

			assert.equal(first.agents.registeredHistory.length, 1);
			const regDef = first.agents.registeredHistory[0]!;
			assert.ok(regDef.id.startsWith(`${SEARCH_COACH_AGENT_PREFIX}_`));
			assert.match(regDef.instructions, /Search Training Coach/i);
			assert.doesNotMatch(regDef.instructions, /\bproblem\b/i);
			assert.deepEqual(
				regDef.tools?.map((t) => t.name),
				["read_task_grounding", "read_learner_work", "inspect_visual_attachments"],
			);

			assert.equal(h1.hint.rung, "H1");
			assert.equal(h1.hint.groundingSource, "official_reference");
			assert.equal(h1.hint.presolveId, undefined);
			assert.equal(h1.hint.subpartId, "part-1");
			assert.equal(h1.hint.activeTimeMsAtHint, 8 * MINUTE_MS);
			assert.equal(h1.hint.deliveredAt, clock.nowIso());
			assert.equal(h1.hint.visionMode, "none");
			assert.deepEqual(
				h1.hint.triggeringObservations.map((o) => o.id),
				[obsA.observation.id, obsB.observation.id],
			);
			assert.equal(h1.attempt.stage, "hinting");
			assert.equal(h1.attempt.hintsUsed, 1);
			assert.equal(h1.presolveGenerated, false);
			assert.equal(h1.hintGate.status, "locked_needs_observation");
			assert.equal(h1.task.spoilerLock.state, "locked");
			assert.equal(h1.task.solutionViewedAt, null);
			assertNoSecretLeak(h1);

			const grounding1 = observedGroundings[0]?.grounding as Record<string, unknown>;
			assert.equal(grounding1.groundingSource, "official_reference");
			assert.equal(grounding1.referenceSolution, SECRET_REF_SOLUTION);
			assert.equal(grounding1.markingScheme, SECRET_MARKING_SCHEME);

			const replayH1 = await first.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				rung: "H1",
				subpartId: "part-1",
				requestId: "req_h1_fixed",
				expectedRevision: rev - 1,
			});
			assert.equal(replayH1.hint.id, h1.hint.id);
			assert.equal(first.agents.sendCalls.length, 1, "Idempotent replay must not re-invoke coach");

			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						rung: "H2",
						requestId: "req_h1_fixed",
						expectedRevision: rev,
					}),
				/Conflicting hint requestId/,
			);

			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						rung: "H1",
						requestId: "req_h1_fixed",
						expectedRevision: rev,
					}),
				/Conflicting hint requestId.*subpart/i,
			);

			const sendsBeforeLockedH2 = first.agents.sendCalls.length;
			const catalogCallsBeforeLockedH2 = first.catalogCalls.length;
			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						expectedRevision: rev,
					}),
				/after H1 before requesting H2/i,
			);
			assert.equal(first.agents.sendCalls.length, sendsBeforeLockedH2);
			assert.equal(first.catalogCalls.length, catalogCallsBeforeLockedH2);

			const rungs: Array<"H2" | "H3" | "H4"> = ["H2", "H3", "H4"];
			for (const nextRung of rungs) {
				clock.advanceMinutes(4);
				const obs = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
					attemptId,
					kind: "hypothesis",
					text: `Fresh search observation unlocking ${nextRung}.`,
					expectedRevision: rev,
				});
				rev = obs.state.revisions.attempts;

				clock.advanceMinutes(2);
				const delivered = await first.call<RequestStagedHintOutput>("request-staged-hint", {
					attemptId,
					...(nextRung === "H2" ? { requestId: "req_h2_whole" } : {}),
					expectedRevision: rev,
				});
				rev = delivered.state.revisions.attempts;
				if (nextRung === "H2") {
					await assert.rejects(
						() =>
							first.call("request-staged-hint", {
								attemptId,
								rung: "H2",
								subpartId: "part-1",
								requestId: "req_h2_whole",
								expectedRevision: rev,
							}),
						/Conflicting hint requestId.*subpart/i,
					);
				}
				assert.equal(delivered.hint.rung, nextRung);
				assert.deepEqual(
					delivered.hint.triggeringObservations.map((o) => o.id),
					[obs.observation.id],
				);
				assert.equal(delivered.attempt.coachSessionId, h1.attempt.coachSessionId);
				assert.equal(delivered.task.spoilerLock.state, "locked");
				assert.equal(delivered.task.solutionViewedAt, null);
				assertNoSecretLeak(delivered);
			}

			const h2WorkObs = observedLearnerWork[1]?.observations as Array<{
				id: string;
				isNewTriggeringObservation: boolean;
			}>;
			assert.equal(h2WorkObs.find((o) => o.id === obsA.observation.id)?.isNewTriggeringObservation, false);
			assert.equal(h2WorkObs.find((o) => o.id === obsB.observation.id)?.isNewTriggeringObservation, false);
			assert.equal(h2WorkObs.at(-1)?.isNewTriggeringObservation, true);

			const obsAfterH4 = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "sub_result",
				text: "Verified equality case after H4.",
				expectedRevision: rev,
			});
			rev = obsAfterH4.state.revisions.attempts;

			const sendsBeforePastH4 = first.agents.sendCalls.length;
			await assert.rejects(
				() =>
					first.call("request-staged-hint", {
						attemptId,
						expectedRevision: rev,
					}),
				/exhausted all 4 staged hints/i,
			);
			assert.equal(first.agents.sendCalls.length, sendsBeforePastH4);

			assertNoSecretLeak(first.emitted);
			assertNoSecretLeak(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"));
		} finally {
			await first.deactivate();
		}

		const second = createHarness({ dataDirectory: dataDir, clock });
		try {
			const loaded = await second.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(loaded.attempt.stage, "hinting");
			assert.equal(loaded.attempt.hints.length, 4);
			assert.deepEqual(
				loaded.attempt.hints.map((h) => h.rung),
				["H1", "H2", "H3", "H4"],
			);
			assert.equal(loaded.attempt.hints[0]?.activeTimeMsAtHint, 8 * MINUTE_MS);
			assert.equal(loaded.attempt.hints[0]?.triggeringObservations.length, 2);
			assert.equal(loaded.task.spoilerLock.state, "locked");
			assert.equal(loaded.task.solutionViewedAt, null);
			assertNoSecretLeak(loaded);

			await assert.rejects(
				() =>
					second.call("complete-attempt", {
						attemptId,
						outcome: "solved",
						hintsUsed: 3,
						expectedRevision: loaded.attemptsRevision,
					}),
				/cannot be less than the number of dispensed hints \(4\)/,
			);

			const completed = await second.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId,
				outcome: "solved",
				expectedRevision: loaded.attemptsRevision,
			});
			assert.equal(completed.attempt.hintsUsed, 4);
			assert.equal(completed.attempt.hints.length, 4);
			assert.equal(completed.task.status, "solved_with_hints");
			assert.equal(completed.task.spoilerLock.state, "locked");
			assert.equal(completed.task.solutionViewedAt, null);
			assertNoSecretLeak(completed);
		} finally {
			await second.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("runs mandatory pre-solve for Ungrounded tasks, caches & invalidates on statement edit, cleans up on spoiler attach / delete, and never leaks presolve text", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let presolveRuns = 0;
		const seenGroundings: Array<Record<string, unknown>> = [];

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				presolveRuns += 1;
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_for_presolve", { taskId });
				return [
					"Confidence: high",
					"Caveats:",
					`- Generated draft #${presolveRuns} without official rubric.`,
					"",
					`### Worked Proof #${presolveRuns}`,
					SECRET_PRESOLVE_BODY,
				].join("\n");
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			const g = await turn.callTool("read_task_grounding", { attemptId });
			seenGroundings.push(
				JSON.parse((g.content[0] as { type: "text"; text: string }).text) as Record<string, unknown>,
			);
			await turn.callTool("read_learner_work", { attemptId });
			return "Ungrounded coaching hint based on verified pre-solve.";
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), false);

			const ungrounded = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Ungrounded Number Theory Lemma",
				statement: "Prove that infinitely many primes satisfy $p \\equiv 3 \\pmod 4$.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 60,
				expectedRevision: s0.revisions.tasks,
			});
			assert.equal(ungrounded.task.provenance, "ungrounded");

			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: ungrounded.task.id,
				expectedRevision: ungrounded.state.revisions.attempts,
			});
			let attemptsRev = started.state.revisions.attempts;
			let tasksRev = started.state.revisions.tasks;

			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Consider N = 4 p_1 ... p_k - 1.",
				expectedRevision: attemptsRev,
			});
			attemptsRev = obs1.state.revisions.attempts;

			const h1 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: attemptsRev,
			});
			attemptsRev = h1.state.revisions.attempts;

			assert.equal(presolveRuns, 1);
			assert.equal(h1.presolveGenerated, true);
			assert.equal(h1.hint.groundingSource, "ai_presolve");
			assert.ok(h1.hint.presolveId);
			assert.equal(h1.task.provenance, "ungrounded");
			assert.equal(h1.task.solutionViewedAt, null);
			assertNoSecretLeak(h1);
			assertNoSecretLeak(harness.emitted);
			assertNoSecretLeak(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"));

			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), true);
			const storedPresolves1 = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { value: StoredPresolveRecord[] };
			assert.equal(storedPresolves1.value.length, 1);
			assert.equal(storedPresolves1.value[0]?.id, h1.hint.presolveId);
			assert.equal(storedPresolves1.value[0]?.confidence, "high");
			assert.deepEqual(storedPresolves1.value[0]?.caveats, [
				"Generated draft #1 without official rubric.",
			]);

			const grounding1 = seenGroundings[0]?.grounding as Record<string, unknown>;
			assert.equal(grounding1.groundingSource, "ai_presolve");
			assert.equal(grounding1.presolveId, h1.hint.presolveId);
			assert.match(String(grounding1.solutionMarkdown), new RegExp(SECRET_PRESOLVE_BODY));

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "hypothesis",
				text: "Every odd prime factor of N cannot all be 1 mod 4.",
				expectedRevision: attemptsRev,
			});
			attemptsRev = obs2.state.revisions.attempts;

			const h2 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: attemptsRev,
			});
			attemptsRev = h2.state.revisions.attempts;
			assert.equal(presolveRuns, 1, "H2 must reuse cached presolve for unchanged task");
			assert.equal(h2.presolveGenerated, false);
			assert.equal(h2.hint.groundingSource, "ai_presolve");
			assert.equal(h2.hint.presolveId, h1.hint.presolveId);
			assertNoSecretLeak(h2);

			const editedTask = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: ungrounded.task.id,
				statement: "Prove that infinitely many primes satisfy $p \\equiv 5 \\pmod 6$.",
				expectedRevision: tasksRev,
			});
			tasksRev = editedTask.state.revisions.tasks;

			const obs3 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Adapting product construction to 6 p_1 ... p_k - 1.",
				expectedRevision: attemptsRev,
			});
			attemptsRev = obs3.state.revisions.attempts;

			const h3 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: attemptsRev,
			});
			attemptsRev = h3.state.revisions.attempts;
			assert.equal(presolveRuns, 2, "Statement change must invalidate cached presolve and regenerate");
			assert.equal(h3.presolveGenerated, true);
			assert.notEqual(h3.hint.presolveId, h1.hint.presolveId);
			assertNoSecretLeak(h3);

			const withOfficialSpoiler = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: ungrounded.task.id,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: tasksRev,
			});
			tasksRev = withOfficialSpoiler.state.revisions.tasks;
			const afterAttachPresolves = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { value: StoredPresolveRecord[] };
			assert.equal(
				afterAttachPresolves.value.some((p) => p.taskId === ungrounded.task.id),
				false,
				"Attaching spoilerVault should clean up stale presolve record",
			);

			const deletable = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Disposable Ungrounded Task",
				statement: "Temporary statement for deletion cleanup.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 45,
				expectedRevision: tasksRev,
			});
			tasksRev = deletable.state.revisions.tasks;

			const presolveEnvelope = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { version: 1; revision: number; value: StoredPresolveRecord[] };
			presolveEnvelope.revision += 1;
			presolveEnvelope.value.push({
				id: "presolve_del_1",
				taskId: deletable.task.id,
				contentHash: "a".repeat(64),
				solutionMarkdown: SECRET_PRESOLVE_BODY,
				confidence: "low",
				caveats: ["Manual fixture"],
				model: { provider: "anthropic", id: "claude-opus-4-6" },
				createdAt: T0_ISO,
				updatedAt: T0_ISO,
			});
			fs.writeFileSync(
				path.join(dataDir, "presolves.json"),
				`${JSON.stringify(presolveEnvelope, null, 2)}\n`,
			);

			await harness.call<StateMutationOutput>("delete-task", {
				taskId: deletable.task.id,
				expectedTasksRevision: tasksRev,
			});
			const afterDeletePresolves = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { value: StoredPresolveRecord[] };
			assert.equal(
				afterDeletePresolves.value.some((p) => p.taskId === deletable.task.id),
				false,
				"delete-task must remove task presolve from presolves.json",
			);

			const publicTaskCheck = await harness.call<GetTaskOutput>("get-task", {
				taskId: ungrounded.task.id,
			});
			assertNoSecretLeak(publicTaskCheck);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("delivers native image blocks with 1-shot corrective follow-up, routes vision override & text-only coach via ctx.inference.complete with caching, and switches coach model cleanly", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let h1InitialAttemptSkippedTool = false;

		const agentService = new FakePluginAgentService(async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });

			if (!h1InitialAttemptSkippedTool && !turn.requestId.endsWith("_check")) {
				h1InitialAttemptSkippedTool = true;
				return "Premature hint without inspecting the attached diagram.";
			}

			if (turn.requestId.endsWith("_check")) {
				const visResult = await turn.callTool("inspect_visual_attachments", { attemptId });
				const imageBlocks = visResult.content.filter((block) => block.type === "image");
				assert.equal(imageBlocks.length, 2, "Expected both inline diagram and handwritten photo");
				for (const img of imageBlocks) {
					assert.equal(img.data.startsWith("data:"), false, "ImageContent.data must be raw base64");
				}
				assert.equal(imageBlocks[0]?.data, PNG_RAW);
				assert.equal(imageBlocks[1]?.data, JPEG_RAW);
				return "Visual-aware H1 hint after inspecting both diagram and handwritten photo.";
			}

			return "Hint incorporating visual transcription.";
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const created = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "IPhO Optics Prism",
				statement: "Trace the ray through the prism shown in the figure.",
				diagrams: [
					{
						id: "diag-prism",
						src: PNG_URI,
						mimeType: "image/png",
						caption: "Prism geometry",
					},
				],
				sourceKind: "curated_external",
				originFormat: "pdf",
				soloMinutes: 120,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: s0.revisions.tasks,
			});

			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				expectedRevision: created.state.revisions.attempts,
			});
			const attemptId = started.attempt.id;
			let rev = started.state.revisions.attempts;
			let settingsRev = started.state.revisions.settings;

			const photo = await harness.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId,
				kind: "photo",
				src: JPEG_URI,
				mimeType: "image/jpeg",
				caption: "Handwritten Snell's law derivation",
				expectedRevision: rev,
			});
			rev = photo.state.revisions.attempts;

			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Applied Snell's law at the entry face in the uploaded photo.",
				expectedRevision: rev,
			});
			rev = obs1.state.revisions.attempts;

			const h1 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				requestId: "req_vis_h1",
				expectedRevision: rev,
			});
			rev = h1.state.revisions.attempts;

			assert.equal(h1.hint.visionMode, "native_tool_images");
			assert.deepEqual(h1.hint.inspectedAttachmentIds, ["diag-prism", photo.attachment.id]);
			assert.match(h1.hint.text, /Visual-aware H1 hint/);
			assert.equal(harness.visionRequests.length, 0, "Multimodal native path must not call inference.complete");
			assert.equal(
				harness.agents.sendCalls.some((c) => c.requestId === "req_vis_h1_check"),
				true,
				"Expected 1-shot corrective visual follow-up when coach initially skipped tool",
			);

			const savedVisionOverride = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: {
					vision: { provider: "openai", id: "gpt-4.1-vision" },
				},
				expectedRevision: settingsRev,
			});
			settingsRev = savedVisionOverride.state.revisions.settings;

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "hypothesis",
				text: "Minimum deviation happens when the internal ray is symmetric.",
				expectedRevision: rev,
			});
			rev = obs2.state.revisions.attempts;

			const h2 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			rev = h2.state.revisions.attempts;

			assert.equal(h2.hint.visionMode, "vision_slot_summary");
			assert.deepEqual(h2.hint.inspectedAttachmentIds, ["diag-prism", photo.attachment.id]);
			assert.equal(harness.visionRequests.length, 1);
			assert.deepEqual(harness.visionRequests[0]?.model, {
				provider: "openai",
				id: "gpt-4.1-vision",
			});
			const sentUserMsg = harness.visionRequests[0]?.context.messages[0];
			assert.equal(sentUserMsg?.role, "user");
			assert.ok(Array.isArray(sentUserMsg.content));
			const sentVisionImages = sentUserMsg.content.filter((b) => b.type === "image");
			assert.equal(sentVisionImages.length, 2);
			assert.equal(sentVisionImages[0]?.data, PNG_RAW);
			assert.equal(sentVisionImages[1]?.data, JPEG_RAW);

			const obs3 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "sub_result",
				text: "Verified r1 + r2 = A from triangle interior angles.",
				expectedRevision: rev,
			});
			rev = obs3.state.revisions.attempts;

			const h3 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			rev = h3.state.revisions.attempts;
			assert.equal(h3.hint.visionMode, "vision_slot_summary");
			assert.equal(
				harness.visionRequests.length,
				1,
				"Unchanged visuals on same vision model must hit SHA-256 cache across turns",
			);

			const switchedToTextCoach = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: {
					coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
					vision: null,
				},
				expectedRevision: settingsRev,
			});
			settingsRev = switchedToTextCoach.state.revisions.settings;
			const coachSessionBeforeSwitch = h3.attempt.coachSessionId;
			const defsBeforeSwitch = harness.agents.registeredHistory.length;

			const obs4 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Solving for n(A, delta_min) cleanly.",
				expectedRevision: rev,
			});
			rev = obs4.state.revisions.attempts;

			const h4 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			assert.equal(h4.hint.rung, "H4");
			assert.equal(h4.hint.visionMode, "vision_slot_summary");
			assert.deepEqual(h4.hint.model, {
				provider: "deepseek",
				id: "deepseek-r1",
				thinkingLevel: "high",
			});
			assert.equal(
				harness.agents.registeredHistory.length,
				defsBeforeSwitch + 1,
				"Coach model override change must register a new model-keyed definition",
			);
			assert.notEqual(
				h4.attempt.coachSessionId,
				coachSessionBeforeSwitch,
				"Coach model override change must start a fresh session seamlessly",
			);
			assert.equal(harness.visionRequests.length, 2, "Switching back to host vision slot calls google/gemini-2.5-pro");
			assert.deepEqual(harness.visionRequests[1]?.model, {
				provider: "google",
				id: "gemini-2.5-pro",
			});
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("survives concurrent scratchpad autosave, rejects busy duplicate request, cancels cleanly via cancel-staged-hint / dispose / timeout without polluting attempts.json", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		let releaseFirstHint!: () => void;
		let firstHintStarted!: () => void;
		const firstHintReady = new Promise<void>((resolve) => {
			firstHintStarted = resolve;
		});

		const agentService = new FakePluginAgentService(async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			firstHintStarted();
			await new Promise<void>((resolve, reject) => {
				releaseFirstHint = resolve;
				turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
					once: true,
				});
			});
			return "Delivered after concurrent autosave.";
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		let attemptId = "";
		let rev = 0;

		try {
			const s0 = await harness.call<StudioState>("get-state");
			const created = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Concurrency Resilience Task",
				statement: "Find all integer solutions.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 60,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: s0.revisions.tasks,
			});

			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				expectedRevision: created.state.revisions.attempts,
			});
			attemptId = started.attempt.id;
			rev = started.state.revisions.attempts;

			const idleCancel = await harness.call<CancelStagedHintOutput>("cancel-staged-hint", {
				attemptId,
			});
			assert.equal(idleCancel.cancelled, false);

			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Checking modulo 4 eliminates odd cases.",
				expectedRevision: rev,
			});
			rev = obs1.state.revisions.attempts;

			const h1Promise = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await firstHintReady;

			await assert.rejects(
				() =>
					harness.call("request-staged-hint", {
						attemptId,
						expectedRevision: rev,
					}),
				/already in progress/i,
			);

			const autosaved = await harness.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId,
				scratchpad: "Autosaved work while coach was thinking.",
				expectedRevision: rev,
			});
			rev = autosaved.state.revisions.attempts;

			releaseFirstHint();
			const h1 = await h1Promise;
			rev = h1.state.revisions.attempts;

			assert.equal(h1.attempt.hints.length, 1);
			assert.equal(h1.attempt.hints[0]?.rung, "H1");
			assert.equal(h1.attempt.scratchpad, "Autosaved work while coach was thinking.");

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "hypothesis",
				text: "Try infinite descent modulo 3.",
				expectedRevision: rev,
			});
			rev = obs2.state.revisions.attempts;

			let h2Started!: () => void;
			const h2Entered = new Promise<void>((resolve) => {
				h2Started = resolve;
			});
			agentService.setTurnHandler(async (turn) => {
				h2Started();
				await new Promise<void>((_resolve, reject) => {
					turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
						once: true,
					});
				});
				return "Should never resolve";
			});

			const diskBeforeCancel = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			const h2Promise = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await h2Entered;

			const cancelled = await harness.call<CancelStagedHintOutput>("cancel-staged-hint", {
				attemptId,
			});
			assert.equal(cancelled.cancelled, true);
			await assert.rejects(() => h2Promise, /cancelled|abort|interrupted/i);
			assert.ok(harness.agents.abortedSessionIds.length >= 1);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"),
				diskBeforeCancel,
				"Cancelled hint must not pollute attempts.json",
			);

			let h2RetryStarted!: () => void;
			const h2RetryEntered = new Promise<void>((resolve) => {
				h2RetryStarted = resolve;
			});
			agentService.setTurnHandler(async (turn) => {
				h2RetryStarted();
				await new Promise<void>((_resolve, reject) => {
					turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
						once: true,
					});
				});
				return "Should never resolve on dispose";
			});

			const disposePending = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await h2RetryEntered;

			await harness.deactivate();
			await assert.rejects(() => disposePending, /cancelled|abort|not active|interrupted/i);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"),
				diskBeforeCancel,
				"Dispose during in-flight hint must not pollute attempts.json",
			);
			assert.ok(harness.agents.unregisteredIds.length >= 1, "dispose() must unregister coach definitions");
		} finally {
			await harness.deactivate();
		}

		const timeoutAgents = new FakePluginAgentService(async (turn) => {
			await new Promise<void>((_resolve, reject) => {
				turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
					once: true,
				});
			});
			return "Never arrives";
		});
		const timeoutHarness = createHarness({
			dataDirectory: dataDir,
			clock,
			agentService: timeoutAgents,
			coachTimeoutMs: 120,
		});
		try {
			const loaded = await timeoutHarness.call<GetAttemptOutput>("get-attempt", { attemptId });
			const diskBeforeTimeout = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			await assert.rejects(
				() =>
					timeoutHarness.call("request-staged-hint", {
						attemptId,
						expectedRevision: loaded.attemptsRevision,
					}),
				/timed out/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeTimeout);

			let completeAbortEntered!: () => void;
			const completeAbortReady = new Promise<void>((resolve) => {
				completeAbortEntered = resolve;
			});
			timeoutAgents.setTurnHandler(async (turn) => {
				completeAbortEntered();
				await new Promise<void>((_resolve, reject) => {
					turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
						once: true,
					});
				});
				return "Never completes";
			});

			const pendingBeforeComplete = timeoutHarness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: loaded.attemptsRevision,
			});
			await completeAbortReady;

			const completed = await timeoutHarness.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId,
				outcome: "partial",
				expectedRevision: loaded.attemptsRevision,
			});
			assert.equal(completed.attempt.status, "completed");
			assert.equal(completed.attempt.hints.length, 1);
			await assert.rejects(() => pendingBeforeComplete, /cancelled|abort|interrupted/i);
		} finally {
			await timeoutHarness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("handles empty/error coach turns cleanly and defaults omitted pre-solve confidence/caveats", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let coachCalls = 0;

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_for_presolve", { taskId });
				return "Direct worked proof without explicit header fields.";
			}
			coachCalls += 1;
			if (coachCalls === 1) return "   ";
			if (coachCalls === 2) throw new Error("Simulated provider failure");
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			return "Recovered H1 hint after transient error.";
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const task = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Error Recovery Task",
				statement: "Prove $n^2 + n$ is always even.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 45,
				expectedRevision: s0.revisions.tasks,
			});
			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: task.task.id,
				expectedRevision: task.state.revisions.attempts,
			});
			const obs = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Factor n(n+1) into two consecutive integers.",
				expectedRevision: started.state.revisions.attempts,
			});
			const rev = obs.state.revisions.attempts;
			const diskBeforeErrors = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");

			await assert.rejects(
				() =>
					harness.call("request-staged-hint", {
						attemptId: started.attempt.id,
						expectedRevision: rev,
					}),
				/without producing a text response/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeErrors);

			const storedPresolves = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { value: StoredPresolveRecord[] };
			assert.equal(storedPresolves.value[0]?.confidence, "medium");
			assert.deepEqual(storedPresolves.value[0]?.caveats, [
				"AI-derived pre-solve without an official marking scheme.",
			]);

			await assert.rejects(
				() =>
					harness.call("request-staged-hint", {
						attemptId: started.attempt.id,
						expectedRevision: rev,
					}),
				/Simulated provider failure/,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeErrors);

			const recovered = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: rev,
			});
			assert.equal(recovered.hint.rung, "H1");
			assert.equal(recovered.presolveGenerated, false, "Should reuse persisted presolve after transient coach error");
			assert.equal(recovered.hint.text, "Recovered H1 hint after transient error.");
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("rejects incomplete toolUse narration and maxTurns toolResult endings cleanly for both coach and pre-solver", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let mode: "presolve_toolUse" | "presolve_maxTurns" | "coach_toolUse" | "coach_maxTurns" =
			"presolve_toolUse";

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				if (mode === "presolve_toolUse") {
					await turn.callTool("read_task_for_presolve", { taskId });
					return { text: "Let me double-check the statement...", stopReason: "toolUse" };
				}
				if (mode === "presolve_maxTurns") {
					await turn.callTool("read_task_for_presolve", { taskId }, "Narration before tool call.");
					return { text: "", skipFinalAssistantMessage: true };
				}
				await turn.callTool("read_task_for_presolve", { taskId });
				return "Confidence: high\n\nVerified pre-solve proof.";
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			if (mode === "coach_toolUse") {
				await turn.callTool("read_task_grounding", { attemptId });
				await turn.callTool("read_learner_work", { attemptId });
				return { text: "I am going to inspect one more detail...", stopReason: "toolUse" };
			}
			await turn.callTool("read_task_grounding", { attemptId }, "Checking grounding first...");
			await turn.callTool("read_learner_work", { attemptId }, "Reading learner scratchpad...");
			return { text: "", skipFinalAssistantMessage: true };
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const task = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "ToolUse Rejection Task",
				statement: "Prove $2^n > n$.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 45,
				expectedRevision: s0.revisions.tasks,
			});
			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: task.task.id,
				expectedRevision: task.state.revisions.attempts,
			});
			const obs = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Base case n=1 gives 2 > 1.",
				expectedRevision: started.state.revisions.attempts,
			});
			const rev = obs.state.revisions.attempts;
			const attemptsBefore = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");

			mode = "presolve_toolUse";
			await assert.rejects(
				() => harness.call("request-staged-hint", { attemptId: started.attempt.id, expectedRevision: rev }),
				/without producing a text response/i,
			);
			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), false);

			mode = "presolve_maxTurns";
			await assert.rejects(
				() => harness.call("request-staged-hint", { attemptId: started.attempt.id, expectedRevision: rev }),
				/without producing a text response/i,
			);
			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), false);

			mode = "coach_toolUse";
			await assert.rejects(
				() => harness.call("request-staged-hint", { attemptId: started.attempt.id, expectedRevision: rev }),
				/without producing a text response/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), attemptsBefore);

			mode = "coach_maxTurns";
			await assert.rejects(
				() => harness.call("request-staged-hint", { attemptId: started.attempt.id, expectedRevision: rev }),
				/without producing a text response/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), attemptsBefore);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("enforces mandatory grounding, learner-work, and presolver tools with 1-shot _check follow-up, fails closed, records presolve diagram caveats, and resets coach sessions on grounding change", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let presolveBehavior: "skip_all" | "skip_diagrams" | "full" = "skip_all";
		let coachBehavior: "skip_all" | "recover_on_check" | "full" = "skip_all";

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				if (presolveBehavior === "skip_all") {
					return "Confidence: low\n\nUngrounded guess without reading task.";
				}
				await turn.callTool("read_task_for_presolve", { taskId });
				if (presolveBehavior === "full") {
					await turn.callTool("inspect_task_diagrams", { taskId });
				}
				return "Confidence: medium\n\nWorked proof from task text.";
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			if (coachBehavior === "skip_all") {
				return "Blind hint without reading task grounding or learner work.";
			}
			if (coachBehavior === "recover_on_check") {
				if (!turn.requestId.endsWith("_check")) {
					await turn.callTool("read_task_grounding", { attemptId });
					return "Forgot to read learner work on turn 1.";
				}
				await turn.callTool("read_learner_work", { attemptId });
				await turn.callTool("inspect_visual_attachments", { attemptId });
				return "Grounded H1 hint after _check follow-up.";
			}
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			await turn.callTool("inspect_visual_attachments", { attemptId });
			return "Fully grounded hint.";
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const task = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Mandatory Tool Enforcement Task",
				statement: "Prove triangle $ABC$ has equal altitudes.",
				diagrams: [
					{
						id: "diag-tri",
						src: PNG_URI,
						mimeType: "image/png",
						caption: "Triangle ABC",
					},
				],
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 60,
				expectedRevision: s0.revisions.tasks,
			});
			let tasksRev = task.state.revisions.tasks;
			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: task.task.id,
				expectedRevision: task.state.revisions.attempts,
			});
			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Checked isosceles symmetry first.",
				expectedRevision: started.state.revisions.attempts,
			});
			let rev = obs1.state.revisions.attempts;

			presolveBehavior = "skip_all";
			await assert.rejects(
				() => harness.call("request-staged-hint", { attemptId: started.attempt.id, expectedRevision: rev }),
				/read_task_for_presolve/i,
			);
			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), false);
			assert.equal(
				harness.agents.sendCalls.some((c) => c.requestId.endsWith("_check")),
				true,
				"Presolver skipping read_task_for_presolve should get 1-shot _check follow-up",
			);

			presolveBehavior = "skip_diagrams";
			coachBehavior = "skip_all";
			await assert.rejects(
				() =>
					harness.call("request-staged-hint", {
						attemptId: started.attempt.id,
						requestId: "req_blind_coach",
						expectedRevision: rev,
					}),
				/read_task_grounding.*read_learner_work/i,
			);
			assert.equal(
				harness.agents.sendCalls.some((c) => c.requestId === "req_blind_coach_check"),
				true,
				"Blind coach should get 1-shot _check follow-up before failing closed",
			);
			const storedPresolves = JSON.parse(
				fs.readFileSync(path.join(dataDir, "presolves.json"), "utf8"),
			) as { value: StoredPresolveRecord[] };
			assert.equal(
				storedPresolves.value[0]?.caveats.includes(
					"Pre-solver did not inspect inline task diagrams; pre-solve relies on text and captions only.",
				),
				true,
				"Pre-solver skipping inline diagrams must append caveat to presolve record",
			);

			const editedForFreshPresolve = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: task.task.id,
				statement: "Prove triangle $ABC$ has equal altitudes (v2).",
				expectedRevision: tasksRev,
			});
			tasksRev = editedForFreshPresolve.state.revisions.tasks;

			coachBehavior = "recover_on_check";
			const h1 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				requestId: "req_recover_h1",
				expectedRevision: rev,
			});
			rev = h1.state.revisions.attempts;
			assert.equal(h1.hint.rung, "H1");
			assert.equal(h1.presolveGenerated, true);
			assert.ok(
				h1.hint.warnings?.includes(
					"Pre-solver did not inspect inline task diagrams; pre-solve relies on text and captions only.",
				),
				"Presolve diagram caveat must propagate into hint warnings",
			);
			const sessionH1 = h1.attempt.coachSessionId;

			const editedStatement = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: task.task.id,
				statement: "Prove triangle $ABC$ has equal altitudes (v3).",
				expectedRevision: tasksRev,
			});
			tasksRev = editedStatement.state.revisions.tasks;

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "hypothesis",
				text: "Updated hypothesis for v3 statement.",
				expectedRevision: rev,
			});
			rev = obs2.state.revisions.attempts;

			presolveBehavior = "full";
			coachBehavior = "full";
			const h2 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: rev,
			});
			rev = h2.state.revisions.attempts;
			assert.notEqual(
				h2.attempt.coachSessionId,
				sessionH1,
				"Changing presolveId must start a fresh coach session",
			);
			const sessionH2 = h2.attempt.coachSessionId;

			const attachedVault = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: task.task.id,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: tasksRev,
			});
			tasksRev = attachedVault.state.revisions.tasks;

			const obs3 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "sub_result",
				text: "Checking official reference grounding switch.",
				expectedRevision: rev,
			});
			rev = obs3.state.revisions.attempts;

			const h3 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId: started.attempt.id,
				expectedRevision: rev,
			});
			assert.equal(h3.hint.groundingSource, "official_reference");
			assert.notEqual(
				h3.attempt.coachSessionId,
				sessionH2,
				"Switching groundingSource from ai_presolve to official_reference must start a fresh coach session",
			);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("preserves mid-flight observations for the next rung and rejects commit cleanly when a preflight observation is deleted mid-flight", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let turnEntered!: () => void;
		let releaseTurn!: () => void;
		let holdCurrentTurn = true;

		const resetGate = (): Promise<void> =>
			new Promise<void>((resolve) => {
				turnEntered = resolve;
			});

		const agentService = new FakePluginAgentService(async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			const workRes = await turn.callTool("read_learner_work", { attemptId });
			const workJson = JSON.parse(
				(workRes.content[0] as { type: "text"; text: string }).text,
			) as { requestedRung: string };
			if (holdCurrentTurn) {
				turnEntered();
				await new Promise<void>((resolve) => {
					releaseTurn = resolve;
				});
			}
			return `Delivered ${workJson.requestedRung} hint.`;
		});

		const harness = createHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const task = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Mid-flight Observation Attribution Task",
				statement: "Find all primes $p$ such that $p^2 + 2$ is prime.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 45,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: s0.revisions.tasks,
			});
			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: task.task.id,
				expectedRevision: task.state.revisions.attempts,
			});
			const attemptId = started.attempt.id;
			let rev = started.state.revisions.attempts;

			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Checked p = 2 and p = 3 directly.",
				expectedRevision: rev,
			});
			rev = obs1.state.revisions.attempts;

			const h1Entered = resetGate();
			holdCurrentTurn = true;
			const h1Promise = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await h1Entered;

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "hypothesis",
				text: "Added mid-flight: for p > 3, p^2 = 1 mod 3.",
				expectedRevision: rev,
			});
			rev = obs2.state.revisions.attempts;

			releaseTurn();
			const h1 = await h1Promise;
			rev = h1.state.revisions.attempts;

			assert.deepEqual(
				h1.hint.triggeringObservations.map((o) => o.id),
				[obs1.observation.id],
				"Mid-flight obs2 must NOT be falsely attributed to H1",
			);
			assert.equal(h1.hintGate.status, "ready");
			if (h1.hintGate.status === "ready") {
				assert.equal(h1.hintGate.nextRung, "H2");
				assert.deepEqual(
					h1.hintGate.triggeringObservations.map((o) => o.id),
					[obs2.observation.id],
				);
			}

			holdCurrentTurn = false;
			const h2 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			rev = h2.state.revisions.attempts;
			assert.equal(h2.hint.rung, "H2");
			assert.deepEqual(
				h2.hint.triggeringObservations.map((o) => o.id),
				[obs2.observation.id],
			);

			const obs3 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Preflight obs3 that will be deleted mid-flight.",
				expectedRevision: rev,
			});
			rev = obs3.state.revisions.attempts;

			const h3Entered = resetGate();
			holdCurrentTurn = true;
			const h3Promise = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await h3Entered;

			const removed = await harness.call<AttemptMutationOutput>("remove-attempt-observation", {
				attemptId,
				observationId: obs3.observation.id,
				expectedRevision: rev,
			});
			rev = removed.state.revisions.attempts;
			const obs4 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "sub_result",
				text: "Replacement obs4 logged mid-flight.",
				expectedRevision: rev,
			});
			rev = obs4.state.revisions.attempts;

			releaseTurn();
			await assert.rejects(() => h3Promise, /not an unconsumed observation/i);

			const loaded = await harness.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(loaded.attempt.hints.length, 2, "Failed H3 commit must not misattribute obs4");
			const gateAfterFailedH3 = computeHintGateState(loaded.attempt);
			assert.equal(gateAfterFailedH3.status, "ready");
			if (gateAfterFailedH3.status === "ready") {
				assert.deepEqual(
					gateAfterFailedH3.triggeringObservations.map((o) => o.id),
					[obs4.observation.id],
				);
			}
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("skips presolve for ai_generated tasks with spoilerVault, closes visual tool loopholes, preserves in-flight hints on failed complete-attempt, and aborts hung catalog()", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let presolveRuns = 0;
		let visionCompleteCalls = 0;
		let failSecondVisionCall = false;
		let visualScenario: "empty_and_mismatched" | "second_call_fails" | "hold_for_complete" =
			"empty_and_mismatched";
		let holdEntered!: () => void;
		let releaseHold!: () => void;

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				presolveRuns += 1;
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_for_presolve", { taskId });
				return "Confidence: high\n\nShould not run.";
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });

			if (visualScenario === "empty_and_mismatched") {
				if (!turn.requestId.endsWith("_check")) {
					const emptyRes = await turn.callTool("inspect_visual_attachments", {
						attemptId,
						attachmentIds: [],
						focusPrompt: "x".repeat(1500),
					});
					assert.deepEqual((emptyRes.details as { inspectedIds: string[] }).inspectedIds, []);
					return "Called with empty attachmentIds.";
				}
				const ghostRes = await turn.callTool("inspect_visual_attachments", {
					attemptId,
					attachmentIds: ["ghost-id"],
				});
				assert.deepEqual((ghostRes.details as { inspectedIds: string[] }).inspectedIds, []);
				return "Still missed real diagram on _check.";
			}

			if (visualScenario === "second_call_fails") {
				failSecondVisionCall = true;
				await turn.callTool("inspect_visual_attachments", {
					attemptId,
					focusPrompt: "y".repeat(1400),
				});
				return "Hint after proactive vision succeeded and second tool call degraded.";
			}

			holdEntered();
			await new Promise<void>((resolve, reject) => {
				releaseHold = resolve;
				turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
					once: true,
				});
			});
			return "Completed despite stale complete-attempt conflict.";
		});

		const harness = createHarness({
			dataDirectory: dataDir,
			clock,
			agentService,
			visionResponder: (request) => {
				visionCompleteCalls += 1;
				if (failSecondVisionCall && visionCompleteCalls >= 2) {
					const userText = (
						request.context.messages[0]?.content as Array<{ type: string; text?: string }>
					).find((b) => b.type === "text")?.text;
					assert.ok(userText && userText.includes("y".repeat(1000)));
					assert.equal(userText.includes("y".repeat(1001)), false, "focusPrompt must clamp to 1000 chars");
					throw new Error("Transient secondary vision failure");
				}
				return "Initial proactive transcription of diag-prism.";
			},
		});

		try {
			const s0 = await harness.call<StudioState>("get-state");
			const aiTask = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T2",
				title: "AI-Generated Warmup With Vault",
				statement: "Find the remainder of $3^{100}$ modulo $7$.",
				diagrams: [
					{
						id: "diag-mod",
						src: PNG_URI,
						mimeType: "image/png",
						caption: "Cycle diagram",
					},
				],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				soloMinutes: 30,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: s0.revisions.tasks,
			});
			assert.equal(aiTask.task.provenance, "ai_generated");
			assert.equal(aiTask.task.spoilerLock.state, "locked");

			const started = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: aiTask.task.id,
				expectedRevision: aiTask.state.revisions.attempts,
			});
			const attemptId = started.attempt.id;
			let rev = started.state.revisions.attempts;
			let settingsRev = started.state.revisions.settings;

			const obs1 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "3^6 = 1 mod 7 by Fermat's Little Theorem.",
				expectedRevision: rev,
			});
			rev = obs1.state.revisions.attempts;

			visualScenario = "empty_and_mismatched";
			const h1 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				requestId: "req_empty_vis",
				expectedRevision: rev,
			});
			rev = h1.state.revisions.attempts;
			assert.equal(presolveRuns, 0, "ai_generated task with spoilerVault must skip pre-solve");
			assert.equal(h1.presolveGenerated, false);
			assert.equal(h1.hint.groundingSource, "generated_reference");
			assert.equal(fs.existsSync(path.join(dataDir, "presolves.json")), false);
			assert.equal(
				harness.agents.sendCalls.some((c) => c.requestId === "req_empty_vis_check"),
				true,
				"Empty attachmentIds must not mark visualToolCalled or skip _check follow-up",
			);
			assert.equal(
				h1.hint.visionMode,
				"unavailable_fallback",
				"Mismatched visual calls must not report native_tool_images",
			);
			assert.deepEqual(h1.hint.inspectedAttachmentIds, []);
			assert.ok(h1.hint.warnings?.some((w) => /did not inspect inline visual/i.test(w)));

			const savedOverride = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: {
					vision: { provider: "openai", id: "gpt-4.1-vision" },
				},
				expectedRevision: settingsRev,
			});
			settingsRev = savedOverride.state.revisions.settings;

			const obs2 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "hypothesis",
				text: "100 = 6 * 16 + 4.",
				expectedRevision: rev,
			});
			rev = obs2.state.revisions.attempts;

			visualScenario = "second_call_fails";
			const h2 = await harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			rev = h2.state.revisions.attempts;
			assert.equal(
				h2.hint.visionMode,
				"vision_slot_summary",
				"Failed second visual tool call must preserve prior successful vision_slot_summary",
			);
			assert.deepEqual(h2.hint.inspectedAttachmentIds, ["diag-mod"]);
			assert.ok(h2.hint.warnings?.some((w) => /Transient secondary vision failure/i.test(w)));

			const obs3 = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "sub_result",
				text: "3^4 = 81 = 4 mod 7.",
				expectedRevision: rev,
			});
			rev = obs3.state.revisions.attempts;

			const heldReady = new Promise<void>((resolve) => {
				holdEntered = resolve;
			});
			visualScenario = "hold_for_complete";
			const h3Promise = harness.call<RequestStagedHintOutput>("request-staged-hint", {
				attemptId,
				expectedRevision: rev,
			});
			await heldReady;

			const abortsBeforeStaleComplete = harness.agents.abortedSessionIds.length;
			await assert.rejects(
				() =>
					harness.call("complete-attempt", {
						attemptId,
						outcome: "solved",
						expectedRevision: rev - 1,
					}),
				/Version conflict/i,
			);
			assert.equal(
				harness.agents.abortedSessionIds.length,
				abortsBeforeStaleComplete,
				"Failed complete-attempt must NOT cancel an in-flight hint",
			);

			releaseHold();
			const h3 = await h3Promise;
			assert.equal(h3.hint.rung, "H3");
		} finally {
			await harness.deactivate();
		}

		let catalogEntered!: () => void;
		const catalogReady = new Promise<void>((resolve) => {
			catalogEntered = resolve;
		});
		const hungCatalogHarness = createHarness({
			dataDirectory: dataDir,
			clock,
			catalogResponder: () => {
				catalogEntered();
				return new Promise<ModelCatalogResponse>(() => {});
			},
		});
		try {
			const state = await hungCatalogHarness.call<StudioState>("get-state");
			const attemptId = state.attempts[0]!.id;
			const obs4 = await hungCatalogHarness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "observation",
				text: "Triggering hung catalog cancellation test.",
				expectedRevision: state.revisions.attempts,
			});
			const pendingHung = hungCatalogHarness.call("request-staged-hint", {
				attemptId,
				expectedRevision: obs4.state.revisions.attempts,
			});
			await catalogReady;

			const cancelRes = await hungCatalogHarness.call<CancelStagedHintOutput>("cancel-staged-hint", {
				attemptId,
			});
			assert.equal(cancelRes.cancelled, true);
			await assert.rejects(() => pendingHung, /cancelled|abort/i);
		} finally {
			await hungCatalogHarness.deactivate();
			cleanupDir(dataDir);
		}
	});
});
