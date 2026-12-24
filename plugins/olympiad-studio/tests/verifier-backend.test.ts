import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type {
	AddAttemptObservationOutput,
	CreateTaskOutput,
	RequestStagedHintOutput,
	StartAttemptOutput,
	StateMutationOutput,
	StudioState,
	SubmitAttemptCritiqueOutput,
} from "../src/protocol.ts";
import {
	CRITIQUE_AGENT_PREFIX,
	PRESOLVER_AGENT_PREFIX,
	SEARCH_COACH_AGENT_PREFIX,
} from "../src/search-coach.ts";
import {
	FakeClock,
	FakePluginAgentService,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_BODY,
	cleanupDir,
	createHarness,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
	makeTempDir,
	type FakeAgentTurnContext,
} from "./coach-harness.ts";

const imoResponse = JSON.stringify({
	score: 5,
	summary: "The descent is mostly justified.",
	alternativeStrategyAccepted: true,
	alternativeStrategyNote: "Descent is acceptable.",
	milestones: [
		{ id: "m1", title: "Construction", awardedPoints: 5, maxPoints: 7, status: "partial", evidence: "Candidate constructed." },
	],
	logicalGaps: [],
	suggestedErrorTags: ["proof_rigor_gap"],
});

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPending(call: ReturnType<typeof createHarness>["call"]) {
	for (let i = 0; i < 100; i++) {
		const state = await call<StudioState>("get-state");
		if (state.pendingLocalVerification) return state.pendingLocalVerification;
		await delay(20);
	}
	throw new Error("Timed out waiting for pendingLocalVerification");
}

function setup(
	t: TestContext,
	respond: (turn: FakeAgentTurnContext) => Promise<string>,
	options?: { completeResponder?: (request: { context?: { messages?: Array<{ content?: unknown }> } }) => Promise<string> | string; coachTimeoutMs?: number },
) {
	const dataDirectory = makeTempDir("olympiad-studio-verifier-");
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(respond);
	const harness = createHarness({
		dataDirectory,
		clock,
		agentService,
		...(options?.completeResponder ? { completeResponder: options.completeResponder as never } : {}),
		...(options?.coachTimeoutMs !== undefined ? { coachTimeoutMs: options.coachTimeoutMs } : {}),
	});
	t.after(async () => {
		await harness.deactivate();
		cleanupDir(dataDirectory);
	});
	return { ...harness, clock, dataDirectory };
}

async function enableVerifier(
	call: ReturnType<typeof createHarness>["call"],
	approvalMode: "confirm" | "auto" = "auto",
) {
	const state = await call<StudioState>("get-state");
	return call<StateMutationOutput>("save-settings", {
		localVerifier: {
			enabled: true,
			approvalMode,
			pythonExecutable: process.execPath,
			gppExecutable: "g++",
			timeoutMs: 15_000,
			stdoutCapBytes: 65_536,
			stderrCapBytes: 65_536,
		},
		expectedRevision: state.revisions.settings,
	});
}

async function startGroundedImo(call: ReturnType<typeof createHarness>["call"]) {
	const state = await call<StudioState>("get-state");
	const node = state.syllabi.IMO[0]!;
	const created = await call<CreateTaskOutput>("create-task", {
		trackId: "IMO",
		tier: node.tier,
		syllabusNodeIds: [node.id],
		title: "Verifier practice",
		statement: "Prove that the recurrence terminates.",
		sourceKind: "curated_external",
		originFormat: "markdown",
		spoilerVault: { markingScheme: SECRET_MARKING_SCHEME },
		expectedRevision: state.revisions.tasks,
	});
	const started = await call<StartAttemptOutput>("start-attempt", {
		taskId: created.task.id,
		expectedRevision: created.state.revisions.attempts,
	});
	return {
		taskId: created.task.id,
		attemptId: started.attempt.id,
		expectedRevision: started.state.revisions.attempts,
		node,
	};
}

async function startUngrounded(
	call: ReturnType<typeof createHarness>["call"],
	trackId: "IMO" | "IPhO",
) {
	const state = await call<StudioState>("get-state");
	const node = state.syllabi[trackId][0]!;
	const created = await call<CreateTaskOutput>("create-task", {
		trackId,
		tier: "T2",
		syllabusNodeIds: [node.id],
		title: `${trackId} ungrounded check`,
		statement: trackId === "IMO" ? "Show that n^2 is even when n is even." : "Find the speed after 2 s.",
		sourceKind: "general_textbook",
		originFormat: "manual",
		expectedRevision: state.revisions.tasks,
	});
	const started = await call<StartAttemptOutput>("start-attempt", {
		taskId: created.task.id,
		expectedRevision: created.state.revisions.attempts,
	});
	return {
		taskId: created.task.id,
		attemptId: started.attempt.id,
		expectedRevision: started.state.revisions.attempts,
	};
}

test("defaults the local verifier OFF and refuses agent verification without creating a temp workspace", async (t) => {
	const { call, agents, dataDirectory } = setup(t, async (turn) => {
		assert.ok(turn.definition.tools?.some((tool) => tool.name === "run_local_verification"));
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		const refused = await turn.callTool("run_local_verification", {
			attemptId,
			runtime: "python",
			script: "process.stdout.write('should-not-run')",
			purpose: "must be refused while OFF",
		});
		const payload = JSON.parse((refused.content[0] as { text: string }).text) as {
			refused?: boolean;
			observation?: { approval: string; spawned: boolean };
		};
		assert.equal(payload.refused, true);
		assert.equal(payload.observation?.approval, "refused_off");
		assert.equal(payload.observation?.spawned, false);
		return imoResponse;
	});
	const state0 = await call<StudioState>("get-state");
	assert.equal(state0.settings.localVerifier?.enabled, false);
	assert.equal(state0.pendingLocalVerification, null);
	const { attemptId, expectedRevision } = await startGroundedImo(call);
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId,
		expectedRevision,
		scratchpad: "Assume the measure decreases.",
	});
	assert.equal(result.critique.localVerification, "disabled");
	assert.equal(result.attempt.verificationObservations.length, 1);
	assert.equal(result.attempt.verificationObservations[0]?.approval, "refused_off");
	assert.equal(result.attempt.verificationObservations[0]?.spawned, false);
	assert.equal(fs.existsSync(path.join(dataDirectory, "local-verifier-runs")), false);
	const critiqueDef = agents.registeredHistory.find((def) => def.id.startsWith(`${CRITIQUE_AGENT_PREFIX}_`));
	assert.ok(critiqueDef);
	assert.deepEqual(
		critiqueDef.tools?.map((tool) => tool.name),
		["read_task_grounding", "read_learner_work", "inspect_visual_attachments", "run_local_verification"],
	);
});

test("hint coach tools stay free of the verifier while IMO pre-solve can invoke it", async (t) => {
	const { call, agents } = setup(t, async (turn) => {
		if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_verify`)) {
			assert.ok(turn.definition.tools?.some((tool) => tool.name === "run_local_verification"));
			const taskId = extractTaskIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_for_presolve", { taskId });
			const ran = await turn.callTool("run_local_verification", {
				taskId,
				runtime: "python",
				script: "process.stdout.write('presolve-ok')",
				purpose: "small-case pre-solve check",
			});
			assert.match((ran.content[0] as { text: string }).text, /presolve-ok/);
			return `Confidence: high\nCaveats:\n- Checked a small case.\n\n${SECRET_PRESOLVE_BODY}`;
		}
		assert.equal(turn.definition.id.startsWith(`${SEARCH_COACH_AGENT_PREFIX}_`), true);
		assert.deepEqual(
			turn.definition.tools?.map((tool) => tool.name),
			["read_task_grounding", "read_learner_work", "inspect_visual_attachments"],
		);
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		return "Look at the parity of n.";
	});
	await enableVerifier(call, "auto");
	const { attemptId, expectedRevision } = await startUngrounded(call, "IMO");
	const observed = await call<AddAttemptObservationOutput>("add-attempt-observation", {
		attemptId,
		kind: "observation",
		text: "Even n means n=2k.",
		expectedRevision,
	});
	const hinted = await call<RequestStagedHintOutput>("request-staged-hint", {
		attemptId,
		expectedRevision: observed.state.revisions.attempts,
	});
	assert.equal(hinted.presolveGenerated, true);
	assert.equal(hinted.attempt.verificationObservations.length, 1);
	assert.equal(hinted.attempt.verificationObservations[0]?.phase, "presolve");
	assert.equal(hinted.attempt.verificationObservations[0]?.spawned, true);
	assert.equal(hinted.attempt.verificationObservations[0]?.process?.stdout, "presolve-ok");
	assert.equal(
		agents.registeredHistory.some((def) => def.id.startsWith(`${SEARCH_COACH_AGENT_PREFIX}_`)),
		true,
	);
});

test("IPhO critique invokes the verifier in auto mode and records a ran observation", async (t) => {
	const { call } = setup(t, async (turn) => {
		if (turn.definition.id.startsWith(PRESOLVER_AGENT_PREFIX)) {
			const taskId = extractTaskIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_for_presolve", { taskId });
			await turn.callTool("run_local_verification", {
				taskId,
				runtime: "python",
				script: "process.stdout.write('ipho-presolve-ok')",
				purpose: "IPhO pre-solve numeric check",
			});
			return `Confidence: high\n\n${SECRET_PRESOLVE_BODY}`;
		}
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		await turn.callTool("run_local_verification", {
			attemptId,
			runtime: "python",
			script: "process.stdout.write('ipho-ok')",
			purpose: "dimensional check",
		});
		return JSON.stringify({
			summary: "The speed is consistent with constant acceleration.",
			subpartScores: [
				{
					subpartId: "whole",
					awardedPoints: 4,
					maxPoints: 4,
					status: "full",
					feedback: "Matches v=gt.",
				},
			],
			suggestedErrorTags: [],
		});
	});
	await enableVerifier(call, "auto");
	const { attemptId, expectedRevision } = await startUngrounded(call, "IPhO");
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId,
		expectedRevision,
		scratchpad: "v = gt",
	});
	assert.equal(result.critique.localVerification, "ran");
	assert.equal(result.attempt.verificationObservations.some((entry) => entry.phase === "critique" && entry.spawned), true);
	assert.equal(
		result.attempt.verificationObservations.find((entry) => entry.phase === "critique")?.process?.stdout,
		"ipho-ok",
	);
	assert.equal(
		result.attempt.verificationObservations.find((entry) => entry.phase === "presolve")?.process?.stdout,
		"ipho-presolve-ok",
	);
	assert.equal(
		result.critique.uncertaintyNotices.some((notice) => notice.code === "local_verifier_disabled"),
		false,
	);
});

test("confirm mode pauses until approve, records denial without spawning, and cancel abort the critique", async (t) => {
	const { call } = setup(
		t,
		async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			await turn.callTool("run_local_verification", {
				attemptId,
				runtime: "python",
				script: "process.stdout.write('confirm-ok')",
				purpose: "confirm path",
			});
			return imoResponse;
		},
		{ coachTimeoutMs: 1_500 },
	);
	await enableVerifier(call, "confirm");

	const approvedStart = await startGroundedImo(call);
	const approvePromise = call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId: approvedStart.attemptId,
		expectedRevision: approvedStart.expectedRevision,
		scratchpad: "Confirm approve path.",
	});
	const pendingApprove = await waitForPending(call);
	assert.equal(pendingApprove.executable, process.execPath);
	assert.equal(pendingApprove.script, "process.stdout.write('confirm-ok')");
	assert.match(pendingApprove.command, /check\.py/);
	await delay(1_800);
	await call("approve-local-verification", { approvalId: pendingApprove.approvalId });
	const approved = await approvePromise;
	assert.equal(approved.critique.localVerification, "ran");
	assert.equal(approved.attempt.verificationObservations[0]?.approval, "approved");
	assert.equal(approved.attempt.verificationObservations[0]?.process?.stdout, "confirm-ok");

	const deniedStart = await startGroundedImo(call);
	const denyPromise = call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId: deniedStart.attemptId,
		expectedRevision: deniedStart.expectedRevision,
		scratchpad: "Confirm deny path.",
	});
	const pendingDeny = await waitForPending(call);
	await call("deny-local-verification", { approvalId: pendingDeny.approvalId });
	const denied = await denyPromise;
	assert.equal(denied.critique.localVerification, "disabled");
	assert.equal(denied.attempt.verificationObservations[0]?.approval, "denied");
	assert.equal(denied.attempt.verificationObservations[0]?.spawned, false);

	const cancelStart = await startGroundedImo(call);
	const cancelPromise = call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId: cancelStart.attemptId,
		expectedRevision: cancelStart.expectedRevision,
		scratchpad: "Confirm cancel path.",
	});
	await waitForPending(call);
	const cancelled = await call<{ cancelled: boolean }>("cancel-attempt-critique", {
		attemptId: cancelStart.attemptId,
	});
	assert.equal(cancelled.cancelled, true);
	await assert.rejects(cancelPromise);
	const afterCancel = await call<StudioState>("get-state");
	assert.equal(afterCancel.pendingLocalVerification, null);
	assert.equal(afterCancel.attempts.find((entry) => entry.id === cancelStart.attemptId)?.critique, undefined);
});

test("turning verification off invalidates a pending approval before it can launch", async (t) => {
	const { call } = setup(t, async (turn) => {
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		await turn.callTool("run_local_verification", {
			attemptId, runtime: "python", script: "process.stdout.write('ran')", purpose: "check",
		});
		return imoResponse;
	});
	await enableVerifier(call, "confirm");
	const { attemptId, expectedRevision } = await startGroundedImo(call);
	const critique = call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId, expectedRevision, scratchpad: "Proof by descent.",
	});
	const { approvalId } = await waitForPending(call);
	const state = await call<StudioState>("get-state");
	await call("save-settings", { localVerifier: { enabled: false }, expectedRevision: state.revisions.settings });
	await call("approve-local-verification", { approvalId });
	const result = await critique;
	assert.equal(result.attempt.verificationObservations[0]?.spawned, false);
	assert.equal(result.attempt.verificationObservations[0]?.approval, "refused_off");
	assert.equal(result.critique.localVerification, "disabled");
});

test("generate-warmup-task mints spoiler-locked AI-generated T1-T2 tasks for every Track and rejects T3-T5", async (t) => {
	let completeCalls = 0;
	const { call } = setup(t, async () => "unused", {
		completeResponder: () => {
			completeCalls += 1;
			return JSON.stringify({
				title: "Parity warm-up",
				statement: "Show that the square of an even integer is even.",
				subparts: [],
				referenceSolution: "Write n=2k and expand.",
				checkScript: "process.stdout.write('warmup-ok')",
				checkRuntime: "python",
			});
		},
	});
	const state = await call<StudioState>("get-state");
	await assert.rejects(
		call("generate-warmup-task", {
			trackId: "IMO",
			tier: "T3",
			syllabusNodeId: state.syllabi.IMO[0]!.id,
			expectedRevision: state.revisions.tasks,
		}),
		/T1 and T2/,
	);
	assert.equal(completeCalls, 0);

	const generatedOff = await call<{ state: StudioState; task: { id: string; provenance: string; spoilerLock: { state: string }; generationVerificationStatus?: string } }>(
		"generate-warmup-task",
		{
			trackId: "IOI",
			tier: "T1",
			syllabusNodeId: state.syllabi.IOI[0]!.id,
			expectedRevision: state.revisions.tasks,
		},
	);
	assert.equal(generatedOff.task.provenance, "ai_generated");
	assert.equal(generatedOff.task.spoilerLock.state, "locked");
	assert.equal(generatedOff.task.generationVerificationStatus, "skipped_off");

	await enableVerifier(call, "auto");
	const afterEnable = await call<StudioState>("get-state");
	const generatedOn = await call<{
		state: StudioState;
		task: { provenance: string; spoilerLock: { state: string }; generationVerificationStatus?: string };
	}>("generate-warmup-task", {
		trackId: "IPhO",
		tier: "T2",
		syllabusNodeId: afterEnable.syllabi.IPhO[0]!.id,
		expectedRevision: afterEnable.revisions.tasks,
	});
	assert.equal(generatedOn.task.provenance, "ai_generated");
	assert.equal(generatedOn.task.spoilerLock.state, "locked");
	assert.equal(generatedOn.task.generationVerificationStatus, "ran");

	const failedCheck = await call<StudioState>("get-state");
	const { call: callFail } = setup(t, async () => "unused", {
		completeResponder: () =>
			JSON.stringify({
				title: "Failing check warm-up",
				statement: "Compute 1+1.",
				referenceSolution: "2",
				checkScript: "process.exit(2)",
				checkRuntime: "python",
			}),
	});
	const failState = await callFail<StudioState>("get-state");
	await enableVerifier(callFail, "auto");
	await assert.rejects(
		callFail("generate-warmup-task", {
			trackId: "IAIO",
			tier: "T1",
			syllabusNodeId: failState.syllabi.IAIO[0]!.id,
			expectedRevision: failState.revisions.tasks,
		}),
		/did not succeed/,
	);
	const afterFail = await callFail<StudioState>("get-state");
	assert.equal(afterFail.tasks.length, failState.tasks.length);
	void failedCheck;
});

test("generated warm-up vaults ground hints as generated_reference", async (t) => {
	const { call } = setup(
		t,
		async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			const grounding = await turn.callTool("read_task_grounding", { attemptId });
			const payload = JSON.parse((grounding.content[0] as { text: string }).text) as {
				grounding: { groundingSource: string };
			};
			assert.equal(payload.grounding.groundingSource, "generated_reference");
			await turn.callTool("read_learner_work", { attemptId });
			return "Check the definition of even.";
		},
		{
			completeResponder: () =>
				JSON.stringify({
					title: "Generated grounding task",
					statement: "Show that 2 is even.",
					referenceSolution: "SECRET_GENERATED_SOLUTION_TOKEN",
				}),
		},
	);
	const state = await call<StudioState>("get-state");
	const generated = await call<{ state: StudioState; task: { id: string } }>("generate-warmup-task", {
		trackId: "IMO",
		tier: "T1",
		syllabusNodeId: state.syllabi.IMO[0]!.id,
		expectedRevision: state.revisions.tasks,
	});
	const started = await call<StartAttemptOutput>("start-attempt", {
		taskId: generated.task.id,
		expectedRevision: generated.state.revisions.attempts,
	});
	const observed = await call<AddAttemptObservationOutput>("add-attempt-observation", {
		attemptId: started.attempt.id,
		kind: "observation",
		text: "Even means divisible by 2.",
		expectedRevision: started.state.revisions.attempts,
	});
	const hinted = await call<RequestStagedHintOutput>("request-staged-hint", {
		attemptId: started.attempt.id,
		expectedRevision: observed.state.revisions.attempts,
	});
	assert.equal(hinted.hint.groundingSource, "generated_reference");
	assert.equal(hinted.presolveGenerated, false);
});

test("enabled IMO critique refuses to grade when the agent never calls the verifier", async (t) => {
	const { call } = setup(t, async (turn) => {
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		return imoResponse;
	});
	await enableVerifier(call, "auto");
	const { attemptId, expectedRevision } = await startGroundedImo(call);
	await assert.rejects(
		call("submit-attempt-critique", {
			attemptId,
			expectedRevision,
			scratchpad: "Skip the verifier.",
		}),
		/run_local_verification/,
	);
	const state = await call<StudioState>("get-state");
	assert.equal(state.attempts.find((entry) => entry.id === attemptId)?.critique, undefined);
});
