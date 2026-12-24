import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type {
	AttemptMutationOutput, ContestOutput, CreateTaskOutput, GetAttemptOutput, RequestTaskSpoilerUnlockOutput,
	StartAttemptOutput, StudioState,
} from "../src/protocol.ts";
import {
	FakeClock, FakePluginAgentService, cleanupDir, createHarness, makeTempDir, MINUTE_MS,
	SECRET_MARKING_SCHEME, extractAttemptIdFromPrompt, type FakeAgentTurnContext,
} from "./coach-harness.ts";

async function setup(t: TestContext, respond = async (_turn: FakeAgentTurnContext) => "Unexpected coach call",
	trackId: StudioState["tasks"][number]["trackId"] = "IMO") {
	const dataDirectory = makeTempDir("olympiad-contest-");
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(respond);
	const open = () => createHarness({ dataDirectory, clock, agentService });
	let backend = open();
	t.after(async () => {
		await backend.deactivate();
		cleanupDir(dataDirectory);
	});
	const call: typeof backend.call = (name, input) => backend.call(name, input);
	const state = () => call<StudioState>("get-state");
	const topic = (await state()).syllabi[trackId][0]!;
	const taskIds: string[] = [];
	for (const title of ["First problem", "Second problem"]) {
		const { task } = await call<CreateTaskOutput>("create-task", {
			trackId, tier: topic.tier, syllabusNodeIds: [topic.id], title, statement: "Solve the problem.",
			sourceKind: "curated_external", originFormat: "manual",
			spoilerVault: { markingScheme: SECRET_MARKING_SCHEME }, expectedRevision: (await state()).revisions.tasks,
		});
		taskIds.push(task.id);
	}
	async function start(ids = taskIds, durationMinutes = 30) {
		const { revisions } = await state();
		return call<ContestOutput>("start-contest", {
			taskIds: ids, durationMinutes, expectedRevision: revisions.attempts, expectedTasksRevision: revisions.tasks,
		});
	}
	return {
		clock, agents: agentService, call, state, taskIds, topic, start,
		async finish(contestId: string, action: "submit" | "abort") {
			return call<ContestOutput>("finish-contest", { contestId, action, expectedRevision: (await state()).revisions.attempts });
		},
		async reveal(taskId: string) {
			const expectedRevision = (await state()).revisions.tasks;
			const { unlockToken } = await call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", { taskId, expectedRevision });
			await call("confirm-task-spoiler-unlock", { taskId, expectedRevision, unlockToken, acknowledged: true });
		},
		async restart() {
			await backend.deactivate();
			backend = open();
		},
	};
}

test("a single contest clock accounts for time across switches and restart and freezes at the deadline", async t => {
	const { call, clock, state, agents, start, taskIds, restart } = await setup(t);
	await assert.rejects(start([taskIds[0]!]), /2.*4/);
	await assert.rejects(start([taskIds[0]!, taskIds[0]!]), /distinct|duplicate/i);
	await assert.rejects(start(taskIds, 601), /duration/i);
	const { contestId, state: started } = await start();
	assert.equal(started.attempts.length, 2);
	const [first, second] = started.attempts;
	assert.equal(first!.contest?.status, "active");
	assert.deepEqual(started.attempts.map(a => a.taskId), taskIds);
	await assert.rejects(start(), /active|in.progress/i);
	clock.advanceMinutes(6);
	const switched = await call<ContestOutput>("switch-contest-task", {
		contestId, attemptId: second!.id, expectedRevision: started.revisions.attempts,
	});
	assert.equal(switched.state.attempts[0]!.contest!.allocatedMs, 6 * MINUTE_MS);
	await restart();
	clock.advanceMinutes(9);
	const resumed = await state();
	assert.equal(resumed.attempts[1]!.contest!.status, "active");
	const { timerSnapshot } = await call<GetAttemptOutput>("get-attempt", { attemptId: second!.id });
	assert.equal(timerSnapshot.activeTimeMs, 9 * MINUTE_MS);
	assert.equal(timerSnapshot.remainingMs, 15 * MINUTE_MS);
	clock.advanceMinutes(20);
	const expired = await state();
	assert.deepEqual(expired.attempts.map(a => a.contest!.status), ["expired", "expired"]);
	assert.deepEqual(expired.attempts.map(a => a.timer.activeTimeMs), [6 * MINUTE_MS, 24 * MINUTE_MS]);
	assert.ok(expired.attempts.every(a => a.timer.wallTimeMs === 30 * MINUTE_MS));
	await assert.rejects(call("save-attempt-draft", {
		attemptId: second!.id, scratchpad: "Late", expectedRevision: expired.revisions.attempts,
	}), /contest|frozen/i);
	assert.equal((await state()).revisions.attempts, expired.revisions.attempts);
	assert.equal(agents.sendCalls.length, 0);
});

test("only imported tasks on one track with no open attempt can join", async t => {
	const { call, state, start, taskIds } = await setup(t);
	const mixed = await call<CreateTaskOutput>("create-task", {
		trackId: "IPhO", tier: "T3", title: "Oscillator", statement: "Find the period.",
		sourceKind: "curated_external", originFormat: "manual", expectedRevision: (await state()).revisions.tasks,
	});
	await assert.rejects(start([taskIds[0]!, mixed.task.id]), /one track/i);
	await assert.rejects(start([taskIds[0]!, "unknown"]), /imported/i);
	await call("start-attempt", { taskId: taskIds[1], expectedRevision: mixed.state.revisions.attempts });
	await assert.rejects(start(), /in-progress/i);
	assert.equal((await state()).attempts.length, 1);
});

test("contest guards cover cached spoilers, all hints and solo operations, then abort keeps drafts without a miss", async t => {
	const { call, state, start, reveal, clock, agents, taskIds, topic, finish } = await setup(t);
	const taskId = taskIds[0]!;
	await reveal(taskIds[1]!);
	const expectedRevision = (await state()).revisions.tasks;
	const locked = { taskId, expectedRevision };
	const { unlockToken } = await call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", locked);
	const { contestId, state: started } = await start();
	const input = { attemptId: started.attempts[0]!.id, expectedRevision: started.revisions.attempts };
	await assert.rejects(call("request-task-spoiler-unlock", locked), /contest/i);
	await assert.rejects(call("confirm-task-spoiler-unlock", { ...locked, unlockToken, acknowledged: true }), /token|contest/i);
	await assert.rejects(call("read-task-spoiler", { taskId: taskIds[1] }), /contest/i);
	await assert.rejects(call("update-task", { ...locked, title: "Changed" }), /contest/i);
	for (const rung of ["H1", "H2", "H3", "H4"]) {
		await assert.rejects(call("request-staged-hint", { ...input, rung }), /contest/i);
	}
	await assert.rejects(call("complete-attempt", { ...input, outcome: "solved" }), /contest/i);
	await assert.rejects(call("pause-attempt", input), /strict|contest/i);
	await assert.rejects(call("submit-attempt-critique", input), /contest/i);
	await assert.rejects(call("grade-contest", { contestId }), /active/i);
	await assert.rejects(call("save-attempt-draft", {
		...input, attemptId: started.attempts[1]!.id, scratchpad: "Wrong task",
	}), /switch/i);
	await call("save-attempt-draft", { ...input, scratchpad: "Preserve work" });
	clock.advanceMinutes(2);
	const { state: aborted } = await finish(contestId, "abort");
	assert.deepEqual(aborted.attempts.map(a => a.status), ["abandoned", "abandoned"]);
	assert.equal(aborted.attempts[0]!.scratchpad, "Preserve work");
	assert.equal(aborted.readiness.IMO[topic.id]!.blindSolo.total, 0);
	assert.equal(aborted.readiness.IMO[topic.id]!.reattemptsAfterSolution.total, 0);
	await assert.rejects(call("grade-contest", { contestId }), /abort/i);
	await reveal(taskId);
	assert.equal(agents.sendCalls.length, 0);
});

test("opening another task cannot bypass the exam locks", async t => {
	const { start, call, state, finish, reveal } = await setup(t);
	const { task } = await call<CreateTaskOutput>("create-task", {
		trackId: "IMO", tier: "T3", title: "Another proof", statement: "Prove the claim.",
		sourceKind: "curated_external", originFormat: "manual",
		spoilerVault: { markingScheme: SECRET_MARKING_SCHEME }, expectedRevision: (await state()).revisions.tasks,
	});
	const solo = await call<StartAttemptOutput>("start-attempt", {
		taskId: task.id, expectedRevision: (await state()).revisions.attempts,
	});
	const { contestId, state: started } = await start();
	await assert.rejects(reveal(task.id), /contest/i);
	await assert.rejects(call("request-staged-hint", {
		attemptId: solo.attempt.id, expectedRevision: started.revisions.attempts, rung: "H1",
	}), /contest/i);
	await finish(contestId, "abort");
	await reveal(task.id);
});

test("aborting preserves due reminders and a later submission resolves them for each task", async t => {
	const { call, clock, taskIds, state, start, finish } = await setup(t);
	for (const taskId of taskIds) {
		const solo = await call<StartAttemptOutput>("start-attempt", { taskId, expectedRevision: (await state()).revisions.attempts });
		const done = await call<AttemptMutationOutput>("complete-attempt", {
			attemptId: solo.attempt.id, expectedRevision: solo.state.revisions.attempts, outcome: "partial",
		});
		const dueDate = new Date(clock.nowMs() + 86400000).toISOString().slice(0, 10);
		await call("schedule-reattempt", { taskId, dueDate, expectedRevision: done.state.revisions.reattempts });
	}
	clock.advanceMinutes(1440);
	const aborted = await finish((await start()).contestId, "abort");
	assert.equal(aborted.state.reattempts.length, 2);
	const submitted = await finish((await start()).contestId, "submit");
	assert.equal(submitted.state.reattempts.length, 0);
});

const fullProof = JSON.stringify({
	score: 7, summary: "The proof covers all cases.", alternativeStrategyAccepted: false,
	milestones: [{ id: "m1", title: "Proof", awardedPoints: 7, maxPoints: 7, status: "earned", evidence: "Proof complete." }],
	logicalGaps: [], suggestedErrorTags: [],
});

async function readSubmission(turn: FakeAgentTurnContext) {
	const attemptId = extractAttemptIdFromPrompt(turn.prompt);
	await turn.callTool("read_task_grounding", { attemptId });
	await turn.callTool("read_learner_work", { attemptId });
	return attemptId;
}

test("a restarted contest grades only unfinished work, caps blank credit and preserves provenance after a reveal", async t => {
	const reviewed: string[] = [];
	const { start, finish, clock, call, state, reveal, taskIds, restart, topic } = await setup(t, async turn => {
		reviewed.push(await readSubmission(turn));
		return reviewed.length === 2 ? "Interrupted" : fullProof;
	});
	await reveal(taskIds[1]!);
	const { contestId, state: started } = await start();
	const [first, second] = started.attempts;
	await call("save-attempt-draft", {
		attemptId: first!.id, scratchpad: "Complete proof", expectedRevision: started.revisions.attempts,
	});
	clock.advanceMinutes(7);
	await finish(contestId, "submit");
	assert.deepEqual(reviewed, []);
	clock.advanceMinutes(1);
	await reveal(taskIds[0]!);
	const grade = () => call<ContestOutput>("grade-contest", { contestId });
	await assert.rejects(grade(), /critique/i);
	assert.deepEqual((await state()).attempts.map(a => a.stage), ["postmortem", "critique"]);
	await restart();
	const [{ state: graded }] = await Promise.all([grade(), grade()]);
	await grade();
	assert.deepEqual(reviewed, [first!.id, second!.id, second!.id]);
	assert.deepEqual(graded.attempts.map(a => a.critique?.activeTimeMsAtSubmit), [7 * MINUTE_MS, 0]);
	assert.deepEqual(graded.attempts.map(a => a.critique?.trackId === "IMO" && a.critique.score), [7, 0]);
	assert.match(graded.attempts[1]!.critique!.summary, /unanswered/i);
	for (const attempt of graded.attempts) {
		const { revisions } = await state();
		await call("save-attempt-postmortem", {
			attemptId: attempt.id, errorTags: ["time_management"], finalize: true,
			expectedAttemptsRevision: revisions.attempts, expectedReattemptsRevision: revisions.reattempts,
			scheduleReattempt: { dueDate: new Date(clock.nowMs() + 86400000).toISOString().slice(0, 10) },
		});
	}
	const saved = await state();
	assert.deepEqual(saved.attempts.map(a => a.outcome), ["solved", "partial"]);
	assert.deepEqual(saved.attempts.map(a => a.provenance), ["blind_solo", "re_attempt_after_solution"]);
	assert.equal(saved.readiness.IMO[topic.id]!.blindSolo.solved, 1);
	assert.equal(saved.readiness.IMO[topic.id]!.reattemptsAfterSolution.partial, 1);
	assert.equal(saved.reattempts.length, 2);
	assert.equal(saved.tasks.find(task => task.id === taskIds[0])!.status, "blind_solo_solved");
});

const rubricExamples = {
	IPhO: {
		subpartScores: [{ subpartId: "whole", awardedPoints: 8, maxPoints: 8, status: "full", feedback: "Correct." }],
	},
	IOI: {
		timeComplexity: "Linear", spaceComplexity: "Constant", edgeCases: "Covered", subtaskProgress: "All solved",
	},
	IAIO: {
		theory: [{ title: "Bias", awardedPoints: 2.5, maxPoints: 3, evidence: "Mostly correct." }],
		modeling: "Baseline", leakage: "None", validation: "Holdout", experiments: "Check variance.",
	},
};

for (const track of ["IPhO", "IOI", "IAIO"] as const) {
	test(`${track} grades the entire contest but awards no credit for an unanswered task`, async t => {
		const { call, start, finish, agents } = await setup(t, async turn => {
			await readSubmission(turn);
			return JSON.stringify({ summary: "Good work.", suggestedOutcome: "solved", ...rubricExamples[track] });
		}, track);
		const { contestId, state } = await start();
		await call("save-attempt-draft", {
			attemptId: state.attempts[0]!.id, scratchpad: "My solution", expectedRevision: state.revisions.attempts,
		});
		await finish(contestId, "submit");
		const graded = await call<ContestOutput>("grade-contest", { contestId });
		assert.equal(agents.sendCalls.length, 2);
		const [answer, blank] = graded.state.attempts.map(a => a.critique!);
		assert.equal(answer!.suggestedOutcome, "solved");
		assert.equal(blank!.suggestedOutcome, "partial");
		assert.match(blank!.summary, /unanswered/i);
		if (blank!.trackId === "IPhO") {
			assert.equal(blank!.totalScore, 0);
			assert.equal(blank!.maxScore, 8);
			assert.equal(blank!.subpartScores[0]!.status, "missed");
		}
		if (blank!.trackId === "IAIO") {
			assert.equal(blank!.theory[0]!.awardedPoints, 0);
			assert.equal(blank!.theory[0]!.maxPoints, 3);
		}
	});
}
