import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type {
	AddAttemptAttachmentOutput,
	AttemptMutationOutput,
	CreateTaskOutput,
	GetAttemptOutput,
	RequestTaskSpoilerUnlockOutput,
	SaveAttemptPostmortemOutput,
	ScheduleReattemptOutput,
	StartAttemptOutput,
	StateMutationOutput,
	StudioState,
	SubmitAttemptCritiqueOutput,
} from "../src/protocol.ts";
import { PRESOLVER_AGENT_PREFIX } from "../src/search-coach.ts";
import {
	FakeClock,
	FakePluginAgentService,
	MINUTE_MS,
	PNG_RAW,
	PNG_URI,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_BODY,
	assertNoSecretLeak,
	cleanupDir,
	createHarness,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
	makeTempDir,
	type FakeAgentTurnContext,
} from "./coach-harness.ts";

const imoResponse = JSON.stringify({
	score: 5,
	summary: "Your descent works once you justify the strict decrease.",
	alternativeStrategyAccepted: true,
	alternativeStrategyNote: "Descent is a valid alternative to induction.",
	milestones: [
		{ id: "m1", title: "Construction", awardedPoints: 3, maxPoints: 3, status: "earned", evidence: "Valid smaller candidate." },
		{ id: "m2", title: "Termination", awardedPoints: 2, maxPoints: 4, status: "partial", evidence: "Strictness unclear." },
	],
	logicalGaps: [{
		id: "g1",
		location: "Line 4",
		kind: "unjustified_claim",
		severity: "major",
		description: "The measure might stay constant.",
		suggestion: "Exclude equality in line 3.",
	}],
	suggestedErrorTags: ["proof_rigor_gap"],
});

function setup(t: TestContext, respond: (turn: FakeAgentTurnContext) => Promise<string>) {
	const dataDirectory = makeTempDir("olympiad-studio-critique-");
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(respond);
	const open = () => createHarness({ dataDirectory, clock, agentService });
	const harness = open();
	t.after(async () => {
		await harness.deactivate();
		cleanupDir(dataDirectory);
	});
	return { ...harness, clock, open, dataDirectory };
}

async function start(call: ReturnType<typeof createHarness>["call"], trackId: "IMO" | "IPhO" = "IMO") {
	const state = await call<StudioState>("get-state");
	const node = state.syllabi[trackId][0]!;
	const created = await call<CreateTaskOutput>("create-task", {
		trackId,
		tier: node.tier,
		syllabusNodeIds: [node.id],
		title: "Practice problem",
		sourceKind: "curated_external",
		originFormat: "markdown",
		...(trackId === "IMO" ? {
			statement: "Prove that the recurrence terminates.",
			spoilerVault: { markingScheme: SECRET_MARKING_SCHEME },
		} : {
			statement: "Analyze a freely falling ball.",
			subparts: [
				{ id: "speed", label: "A.1", prompt: "Find the speed.", maxPoints: 3 },
				{ id: "energy", label: "A.2", prompt: "Find the kinetic energy.", maxPoints: 4 },
			],
		}),
		expectedRevision: state.revisions.tasks,
	});
	const taskId = created.task.id;
	const started = await call<StartAttemptOutput>("start-attempt", {
		taskId,
		expectedRevision: created.state.revisions.attempts,
	});
	return { taskId, attemptId: started.attempt.id, expectedRevision: started.state.revisions.attempts, node };
}

async function readWork(turn: FakeAgentTurnContext) {
	const attemptId = extractAttemptIdFromPrompt(turn.prompt);
	const grounding = await turn.callTool("read_task_grounding", { attemptId });
	const work = await turn.callTool("read_learner_work", { attemptId });
	return { attemptId, grounding: JSON.stringify(grounding.content), work: JSON.stringify(work.content) };
}

test("a careful critique that needs six minutes still reaches the learner", async (t) => {
	const { call, agents } = setup(t, async (turn) => {
		if (turn.definition.id.startsWith(PRESOLVER_AGENT_PREFIX)) {
			await turn.callTool("read_task_for_presolve", { taskId: extractTaskIdFromPrompt(turn.prompt) });
			return "Confidence: high\nCaveats:\n- Check termination.\n\n" + SECRET_PRESOLVE_BODY;
		}
		await readWork(turn);
		t.mock.timers.tick(6 * MINUTE_MS);
		return imoResponse;
	});
	const { attemptId, expectedRevision } = await start(call);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId,
		expectedRevision,
		requestId: "slow-critique",
		scratchpad: "Assume a minimal counterexample and descend.",
	});
	assert.equal(result.critique.trackId, "IMO");
	assert.deepEqual(agents.abortedSessionIds, []);
});

test("IOI critiques current code and local evidence without granting the coach execution tools", async (t) => {
	const source = "process.stdout.write('42')";
	const { call, agents, dataDirectory } = setup(t, async (turn) => {
		assert.ok(!turn.definition.tools?.some((tool) => tool.name === "run_local_verification"));
		if (turn.definition.id.startsWith(PRESOLVER_AGENT_PREFIX)) {
			await turn.callTool("read_task_for_presolve", { taskId: extractTaskIdFromPrompt(turn.prompt) });
			return "Confidence: high\nCaveats:\n- Check empty input.\n\n" + SECRET_PRESOLVE_BODY;
		}
		const { grounding, work } = await readWork(turn);
		assert.ok(grounding.includes(SECRET_PRESOLVE_BODY));
		assert.ok(work.includes(source));
		assert.match(work, /elapsedMs/);
		assert.match(work, /machine-dependent estimates/);
		assert.doesNotMatch(work, /sample/);
		assert.match(work, /stress/);
		assert.match(work, /counterexample-input/);
		assert.match(work, /counterexample-output/);
		assert.doesNotMatch(work, /private-file|private-sample/);
		assert.ok(!work.includes(path.basename(dataDirectory)));
		assert.match(turn.prompt, /timeComplexity/);
		assert.match(turn.prompt, /spaceComplexity/);
		assert.match(turn.prompt, /edgeCases/);
		assert.match(turn.prompt, /subtaskProgress/);
		return JSON.stringify({
			summary: "A constant output fails for variable input.",
			timeComplexity: "O(1) time",
			spaceComplexity: "O(1) space",
			edgeCases: "The first generated case fails.",
			subtaskProgress: "Only fixed input works.",
			suggestedOutcome: "partial",
			suggestedErrorTags: ["implementation_bug"],
		});
	});
	const state = await call<StudioState>("get-state");
	const node = state.syllabi.IOI[0]!;
	await call("save-settings", {
		localVerifier: { enabled: true, pythonExecutable: process.execPath },
		expectedRevision: state.revisions.settings,
	});
	const directory = path.join(dataDirectory, "private-file");
	fs.mkdirSync(directory);
	fs.writeFileSync(path.join(directory, "generator.py"), "process.stdout.write('counterexample-input')");
	fs.writeFileSync(path.join(directory, "brute.py"), "process.stdout.write('counterexample-output')");
	fs.writeFileSync(path.join(directory, "private-file.in"), "private-file-input");
	fs.writeFileSync(path.join(directory, "private-file.out"), "private-file-answer");
	const created = await call<CreateTaskOutput>("create-task", {
		trackId: "IOI", tier: node.tier, syllabusNodeIds: [node.id], title: "Distinct values",
		statement: "Count distinct values.", sourceKind: "curated_external", originFormat: "markdown",
		workspaceLinks: { ioiTestdataPath: directory }, expectedRevision: state.revisions.tasks,
	});
	const started = await call<StartAttemptOutput>("start-attempt", {
		taskId: created.task.id, expectedRevision: created.state.revisions.attempts,
	});
	const attemptId = started.attempt.id;
	const draft = { language: "python", source, samples: [{ input: "private-sample", expected: "42" }] };
	let current = await call<AttemptMutationOutput>("save-attempt-draft", {
		attemptId, ioiDraft: draft, expectedRevision: started.state.revisions.attempts,
	});
	for (const mode of ["sample", "local", "stress"]) {
		current = await call<AttemptMutationOutput>("run-ioi-tests", {
			attemptId, mode, requestId: "run_" + mode, expectedRevision: current.state.revisions.attempts,
			expectedTasksRevision: current.state.revisions.tasks,
		});
	}
	assert.equal(agents.sendCalls.length, 0);
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId, expectedRevision: current.state.revisions.attempts, ioiDraft: { ...draft, samples: [] },
	});
	assert.equal(result.attempt.ioiRuns?.find((run) => run.mode === "sample")?.stale, true);
	assert.equal(result.critique.trackId, "IOI");
	assert.equal(result.critique.edgeCases, "The first generated case fails.");
	assert.equal(result.critique.groundingSource, "ai_presolve");
	assert.equal(result.attempt.stage, "postmortem");
	assert.equal(result.attempt.verificationObservations.length, 0);
	assertNoSecretLeak(result);
	const saved = await call<SaveAttemptPostmortemOutput>("save-attempt-postmortem", {
		attemptId, errorTags: result.critique.suggestedErrorTags, finalize: true,
		expectedAttemptsRevision: result.state.revisions.attempts,
	});
	assert.deepEqual(saved.postmortem.errorTags, ["implementation_bug"]);
	assert.equal(saved.attempt.stage, "completed");
});

test("IMO submission grades the submitted work against the locked rubric and persists one critique across replay and restart", async (t) => {
	const scratchpad = "Line 4. Apply descent to the smaller candidate.";
	const { call, clock, agents, open, deactivate } = setup(t, async (turn) => {
		const { attemptId, grounding, work } = await readWork(turn);
		assert.ok(grounding.includes(SECRET_MARKING_SCHEME));
		assert.ok(work.includes(scratchpad));
		const visual = await turn.callTool("inspect_visual_attachments", { attemptId });
		assert.ok(visual.content.some((block) => block.type === "image" && block.data === PNG_RAW));
		clock.advanceMinutes(1);
		return imoResponse;
	});
	const { attemptId, expectedRevision, taskId } = await start(call);
	const photo = await call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
		attemptId, expectedRevision, kind: "photo", src: PNG_URI, mimeType: "image/png",
	});
	clock.advanceMinutes(7);
	const input = { attemptId, expectedRevision: photo.state.revisions.attempts, scratchpad, requestId: "grade_1" };
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", input);
	assertNoSecretLeak(result);
	assert.equal(result.attempt.stage, "postmortem");
	assert.equal(result.attempt.scratchpad, scratchpad);
	assert.equal(result.attempt.timer.state, "stopped");
	assert.equal(result.attempt.timer.activeTimeMs, 7 * MINUTE_MS);
	const { critique } = result;
	assert.equal(critique.trackId, "IMO");
	assert.equal(critique.score, 5);
	assert.equal(critique.maxScore, 7);
	assert.equal(critique.milestones[1]?.awardedPoints, 2);
	assert.equal(critique.logicalGaps[0]?.location, "Line 4");
	assert.equal(critique.alternativeStrategyAccepted, true);
	assert.equal(critique.groundingSource, "official_reference");
	assert.deepEqual(critique.inspectedAttachmentIds, [photo.attachment.id]);
	assert.deepEqual(critique.uncertaintyNotices.map((notice) => notice.code), ["local_verifier_disabled"]);
	await assert.rejects(call("read-task-spoiler", { taskId }), /locked/i);
	await assert.rejects(call("request-staged-hint", {
		attemptId, expectedRevision: result.state.revisions.attempts,
	}), /postmortem|cannot receive hints/i);
	await deactivate();
	const reopened = open();
	try {
		const loaded = await reopened.call<GetAttemptOutput>("get-attempt", { attemptId });
		assert.deepEqual(loaded.attempt.critique, critique);
		const replay = await reopened.call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", input);
		assert.deepEqual(replay.critique, critique);
		assert.equal(replay.state.revisions.attempts, loaded.attemptsRevision);
		assert.equal(agents.sendCalls.length, 1);
	} finally {
		await reopened.deactivate();
	}
});

test("post-mortems save tags and future dates together, surface due work and preserve later reminders", async (t) => {
	const { call, clock, catalogCalls, agents } = setup(t, async () => assert.fail("Unexpected model call"));
	const { taskId, attemptId, expectedRevision, node } = await start(call);
	const completed = await call<AttemptMutationOutput>("complete-attempt", {
		attemptId, expectedRevision, outcome: "partial", scratchpad: "I tried induction.",
	});
	const input = {
		attemptId, errorTags: ["missing_lemma", "missing_lemma", "search_dead_end"],
		reflection: "I need a decreasing measure.", keyGapSummary: "Infinite descent",
		expectedAttemptsRevision: completed.state.revisions.attempts,
		expectedReattemptsRevision: completed.state.revisions.reattempts,
		scheduleReattempt: { dueDate: "2026-12-29", reason: "Try descent." },
	};
	for (const invalid of [
		{ expectedReattemptsRevision: 9 },
		{ scheduleReattempt: { dueDate: "2026-12-22" } },
		{ errorTags: ["physics_modeling"] },
		{ errorTags: ["unknown_tag"] },
	]) {
		await assert.rejects(call("save-attempt-postmortem", { ...input, ...invalid }),
			/conflict|future|tag/i);
	}
	const unchanged = await call<StudioState>("get-state");
	assert.deepEqual(unchanged.revisions, completed.state.revisions);
	assert.equal(unchanged.attempts[0]?.postmortem, undefined);
	assert.deepEqual(unchanged.reattempts, []);
	const saved = await call<SaveAttemptPostmortemOutput>("save-attempt-postmortem", input);
	assert.deepEqual(saved.postmortem.errorTags, ["missing_lemma", "search_dead_end"]);
	assert.equal(saved.attempt.postmortem?.scheduledReattemptDueDate, "2026-12-29");
	assert.equal(saved.reattempt?.dueState, "upcoming");
	assert.equal(saved.reattempt?.daysUntilDue, 7);
	assert.equal(saved.reattempt?.reason, "Try descent.");
	const readiness = saved.state.readiness.IMO[node.id]!;
	assert.equal(readiness.action, "stay_calibrating");
	assert.equal(readiness.errorSummary.totalTaggedAttempts, 1);
	assert.equal(readiness.errorSummary.topTags[0]?.count, 1);
	const early = await call<StartAttemptOutput>("start-attempt", {
		taskId, expectedRevision: saved.state.revisions.attempts,
	});
	assert.deepEqual(early.state.reattempts, saved.state.reattempts);
	const again = await call<AttemptMutationOutput>("complete-attempt", {
		attemptId: early.attempt.id, expectedRevision: early.state.revisions.attempts, outcome: "solved", hintsUsed: 3,
	});
	assert.equal(again.state.readiness.IMO[node.id]?.action, "drop_tier");
	clock.advanceMinutes(7 * 24 * 60);
	const due = await call<StudioState>("get-state");
	assert.equal(due.reattempts[0]?.dueState, "due_today");
	assert.equal(due.reattempts[0]?.isDue, true);
	const retry = await call<StartAttemptOutput>("start-attempt", {
		taskId, expectedRevision: due.revisions.attempts,
	});
	assert.deepEqual(retry.state.reattempts, []);
	assert.equal(retry.attempt.provenance, "blind_solo");
	assert.equal(catalogCalls.length, 0);
	assert.equal(agents.sendCalls.length, 0);
});

test("a text-only coach receives every page of a seven-page proof through the vision slot", async (t) => {
	const { call, visionRequests } = setup(t, async (turn) => {
		await readWork(turn);
		assert.match(turn.prompt, /Transcribed by google/);
		return imoResponse;
	});
	const { attemptId, expectedRevision } = await start(call);
	const state = await call<StudioState>("get-state");
	await call("save-settings", {
		modelOverrides: { coach: { provider: "deepseek", id: "deepseek-r1" } },
		expectedRevision: state.revisions.settings,
	});
	let revision = expectedRevision;
	const attachmentIds: string[] = [];
	for (let page = 1; page <= 7; page++) {
		const photo = await call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
			attemptId, expectedRevision: revision, kind: "photo", src: PNG_URI,
			mimeType: "image/png", caption: `Page ${page}`,
		});
		revision = photo.state.revisions.attempts;
		attachmentIds.push(photo.attachment.id);
	}
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId, expectedRevision: revision,
	});
	assert.equal(result.critique.model.id, "deepseek-r1");
	assert.equal(result.critique.visionMode, "vision_slot_summary");
	assert.deepEqual(result.critique.inspectedAttachmentIds, attachmentIds);
	assert.equal(visionRequests.length, 2);
});

test("standalone rescheduling replaces the reminder, checks source ownership and protects against stale dismissal", async (t) => {
	const { call } = setup(t, async () => assert.fail("Unexpected model call"));
	const { taskId, attemptId, expectedRevision } = await start(call);
	const closed = await call<AttemptMutationOutput>("complete-attempt", {
		attemptId, expectedRevision, outcome: "abandoned",
	});
	const input = {
		taskId,
		expectedRevision: closed.state.revisions.reattempts,
		dueDate: "2026-12-29",
		errorTags: ["time_management"],
	};
	await assert.rejects(call("schedule-reattempt", { ...input, sourceAttemptId: "another" }), /attempt/i);
	const scheduled = await call<ScheduleReattemptOutput>("schedule-reattempt", input);
	assert.equal(scheduled.reattempt.sourceAttemptId, attemptId);
	const rescheduled = await call<ScheduleReattemptOutput>("schedule-reattempt", {
		...input,
		sourceAttemptId: attemptId,
		dueDate: "2027-01-05",
		expectedRevision: scheduled.state.revisions.reattempts,
	});
	assert.equal(rescheduled.reattempt.id, scheduled.reattempt.id);
	assert.equal(rescheduled.reattempt.daysUntilDue, 14);
	assert.deepEqual(rescheduled.state.reattempts, [rescheduled.reattempt]);
	const reattemptId = rescheduled.reattempt.id;
	await assert.rejects(call("dismiss-reattempt", {
		reattemptId, expectedRevision: scheduled.state.revisions.reattempts,
	}), /conflict/i);
	const dismissed = await call<StateMutationOutput>("dismiss-reattempt", {
		reattemptId, expectedRevision: rescheduled.state.revisions.reattempts,
	});
	assert.deepEqual(dismissed.state.reattempts, []);
	assert.equal(dismissed.state.revisions.attempts, closed.state.revisions.attempts);
});

test("IPhO grading uses a confidential pre-solve, credits downstream work once and records a local post-mortem", async (t) => {
	const { call, agents, catalogCalls } = setup(t, async (turn) => {
		if (turn.definition.id.startsWith(PRESOLVER_AGENT_PREFIX)) {
			const taskId = extractTaskIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_for_presolve", { taskId });
			return "Confidence: high\n\n" + SECRET_PRESOLVE_BODY;
		}
		const { grounding, work } = await readWork(turn);
		assert.ok(grounding.includes(SECRET_PRESOLVE_BODY));
		assert.ok(work.includes("v = 2gt"));
		assert.ok(work.includes("mv^2/2"));
		return JSON.stringify({
			summary: "The speed is off by a factor of two. Your energy formula is sound.",
			subpartScores: [
				{
					subpartId: "speed", awardedPoints: 1, status: "partial",
					feedback: "The time integral has a factor error.",
				},
				{
					subpartId: "energy", awardedPoints: 4, status: "ecf_credited",
					feedback: "Correct energy calculation using your earlier speed.",
					ecf: {
						applied: true, sourceSubpartId: "speed", downstreamCreditPoints: 4,
						earlierSlip: "Extra factor of two.",
						rationale: "No new error in the downstream calculation.",
					},
				},
			],
			suggestedErrorTags: ["algebra_dimensional_slip"],
			uncertaintyNotes: ["Only the reported final values can be checked."],
		});
	});
	const { attemptId, expectedRevision, node } = await start(call, "IPhO");
	const result = await call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
		attemptId, expectedRevision,
		subpartAnswers: [
			{ subpartId: "speed", finalAnswer: "v = 2gt" },
			{ subpartId: "energy", derivation: "Use mv^2/2", units: "J" },
		],
	});
	assertNoSecretLeak(result);
	assert.equal(result.presolveGenerated, true);
	const { critique } = result;
	assert.equal(critique.trackId, "IPhO");
	assert.equal(critique.totalScore, 5);
	assert.equal(critique.maxScore, 7);
	assert.equal(critique.ecfCreditTotal, 4);
	assert.equal(critique.subpartScores[1]?.ecf?.sourceSubpartLabel, "A.1");
	assert.equal(critique.groundingSource, "ai_presolve");
	assert.deepEqual(critique.uncertaintyNotices.map((notice) => notice.code), [
		"ungrounded_presolve", "local_verifier_disabled", "model_uncertainty",
	]);
	const callsBeforeReview = catalogCalls.length;
	const draft = await call<SaveAttemptPostmortemOutput>("save-attempt-postmortem", {
		attemptId, expectedAttemptsRevision: result.state.revisions.attempts,
		errorTags: critique.suggestedErrorTags, finalize: false,
	});
	assert.equal(draft.attempt.stage, "postmortem");
	assert.equal(draft.state.readiness.IPhO[node.id]?.blindSolo.total, 0);
	const review = await call<SaveAttemptPostmortemOutput>("save-attempt-postmortem", {
		attemptId, expectedAttemptsRevision: draft.state.revisions.attempts,
		expectedReattemptsRevision: draft.state.revisions.reattempts,
		errorTags: ["algebra_dimensional_slip"], reflection: "Integrate constant acceleration again.",
		finalize: true, scheduleReattempt: { dueDate: "2026-12-29" },
	});
	assert.equal(review.attempt.stage, "completed");
	assert.equal(review.attempt.outcome, "partial");
	assert.equal(review.state.readiness.IPhO[node.id]?.blindSolo.partial, 1);
	assert.equal(review.reattempt?.sourceAttemptId, attemptId);
	const saved = await call<GetAttemptOutput>("get-attempt", { attemptId });
	assert.deepEqual(saved.attempt.critique, critique);
	assert.deepEqual(saved.attempt.postmortem, review.postmortem);
	assert.equal(catalogCalls.length, callsBeforeReview);
	assert.equal(agents.sendCalls.length, 2);
});

test("stale, empty and malformed submissions leave the attempt editable and do not expose the rubric", async (t) => {
	let validScore = false;
	const { call, catalogCalls } = setup(t, async (turn) => {
		await readWork(turn);
		const response = JSON.parse(imoResponse);
		if (!validScore) response.score = 99;
		response.summary = SECRET_MARKING_SCHEME;
		return JSON.stringify(response);
	});
	const { attemptId, expectedRevision } = await start(call);
	const input = { attemptId, expectedRevision, scratchpad: "A descent argument" };
	await assert.rejects(call("submit-attempt-critique", { ...input, scratchpad: " " }), /empty/i);
	await assert.rejects(call("submit-attempt-critique", { ...input, expectedRevision: 0 }), /conflict/i);
	await assert.rejects(call("submit-attempt-critique", { ...input, subpartAnswers: [{ subpartId: "absent" }] }),
		/unknown subpart/i);
	assert.equal(catalogCalls.length, 0);
	await assert.rejects(call("submit-attempt-critique", input), (error) => {
		assert.ok(error instanceof Error);
		assertNoSecretLeak(error.message);
		assert.match(error.message, /invalid.*critique/i);
		return true;
	});
	validScore = true;
	await assert.rejects(call("submit-attempt-critique", input), (error) => {
		assert.ok(error instanceof Error);
		assertNoSecretLeak(error.message);
		assert.match(error.message, /confidential/i);
		return true;
	});
	const unchanged = await call<GetAttemptOutput>("get-attempt", { attemptId });
	assert.equal(unchanged.attemptsRevision, expectedRevision);
	assert.equal(unchanged.attempt.stage, "solo");
	assert.equal(unchanged.attempt.critique, undefined);
});

test("concurrent hints, cancellation and late grades cannot overwrite a newer submission", async (t) => {
	let started!: () => void;
	let release!: () => void;
	const { call } = setup(t, async (turn) => {
		await readWork(turn);
		started();
		await new Promise<void>((resolve) => {
			release = resolve;
			turn.signal.addEventListener("abort", () => resolve(), { once: true });
		});
		return imoResponse;
	});
	const { attemptId, expectedRevision } = await start(call);
	const input = { attemptId, expectedRevision, scratchpad: "First proof." };
	let ready = new Promise<void>((resolve) => { started = resolve; });
	const pending = call("submit-attempt-critique", input);
	await ready;
	await assert.rejects(call("submit-attempt-critique", input), /already in progress/i);
	await assert.rejects(call("request-staged-hint", { attemptId, expectedRevision }), /in progress/i);
	assert.deepEqual(await call("cancel-attempt-critique", { attemptId }), { cancelled: true });
	await assert.rejects(pending, /cancel|abort/i);

	ready = new Promise<void>((resolve) => { started = resolve; });
	const retry = call("submit-attempt-critique", input);
	await ready;
	const updated = await call<AttemptMutationOutput>("save-attempt-draft", {
		...input, scratchpad: "A revised proof.",
	});
	release();
	await assert.rejects(retry, /conflict/i);
	const saved = await call<GetAttemptOutput>("get-attempt", { attemptId });
	assert.deepEqual(saved.attempt, updated.attempt);
	assert.equal(saved.attempt.critique, undefined);
});

test("an attempt write failure restores the prior reminder without changing the saved post-mortem", async (t) => {
	const { call, dataDirectory } = setup(t, async () => assert.fail("Unexpected model call"));
	const { taskId, attemptId, expectedRevision } = await start(call);
	await call("complete-attempt", { attemptId, expectedRevision, outcome: "partial" });
	const before = await call<ScheduleReattemptOutput>("schedule-reattempt", {
		taskId, expectedRevision: 0, dueDate: "2026-12-29",
	});
	const backup = path.join(dataDirectory, "attempts.json.bak");
	fs.renameSync(backup, backup + ".saved");
	fs.mkdirSync(backup);
	await assert.rejects(call("save-attempt-postmortem", {
		attemptId, errorTags: ["missing_lemma"], scheduleReattempt: { dueDate: "2027-01-05" },
		expectedAttemptsRevision: before.state.revisions.attempts,
		expectedReattemptsRevision: before.state.revisions.reattempts,
	}), /attempts\.json\.bak/);
	const after = await call<StudioState>("get-state");
	assert.deepEqual(after.attempts, before.state.attempts);
	assert.deepEqual(after.reattempts, before.state.reattempts);
});

test("local Tier promotion excludes post-solution outcomes and never calls a model", async (t) => {
	const { call, clock, catalogCalls, agents } = setup(t, async () => assert.fail("Unexpected model call"));
	const { taskId, attemptId, expectedRevision, node } = await start(call);
	let current = await call<AttemptMutationOutput>("complete-attempt", {
		attemptId, expectedRevision, outcome: "solved",
	});
	for (const hintsUsed of [0, 1]) {
		clock.advanceMinutes(1);
		const next = await call<StartAttemptOutput>("start-attempt", {
			taskId, expectedRevision: current.state.revisions.attempts,
		});
		current = await call<AttemptMutationOutput>("complete-attempt", {
			attemptId: next.attempt.id, expectedRevision: next.state.revisions.attempts, outcome: "solved", hintsUsed,
		});
	}
	const before = current.state.readiness.IMO[node.id]!;
	assert.equal(before.action, "promote_tier");
	assert.equal(before.blindSolo.h1Solves, 1);
	const unlock = { taskId, expectedRevision: current.state.revisions.tasks };
	const confirmation = await call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", unlock);
	await call("confirm-task-spoiler-unlock", {
		...unlock, unlockToken: confirmation.unlockToken, acknowledged: true,
	});
	const retry = await call<StartAttemptOutput>("start-attempt", {
		taskId, expectedRevision: current.state.revisions.attempts,
	});
	const failed = await call<AttemptMutationOutput>("complete-attempt", {
		attemptId: retry.attempt.id, expectedRevision: retry.state.revisions.attempts, outcome: "partial", hintsUsed: 4,
	});
	const after = failed.state.readiness.IMO[node.id]!;
	assert.deepEqual(after.blindSolo, before.blindSolo);
	assert.equal(after.action, "promote_tier");
	assert.equal(after.reattemptsAfterSolution.partial, 1);
	assert.equal(after.reattemptsAfterSolution.maxHintRungUsed, "H4");
	assert.equal(catalogCalls.length, 0);
	assert.equal(agents.sendCalls.length, 0);
});
