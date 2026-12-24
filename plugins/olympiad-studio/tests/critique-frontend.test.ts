import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { EditorView } from "@codemirror/view";
import type { RequestTaskSpoilerUnlockOutput, StudioState } from "../src/protocol.ts";
import { PRESOLVER_AGENT_PREFIX } from "../src/search-coach.ts";
import {
	FakeClock,
	FakePluginAgentService,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_PROOF,
	SECRET_REF_SOLUTION,
	assertNoSecretsInDomOrRpc,
	cleanupDir,
	clickButton,
	createHintsUiHarness,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
	findButton,
	makeTempDir,
	setFieldValue,
	settleUi,
	switchSection,
	waitFor,
} from "./coach-ui-fixture.ts";

const proof = {
	score: 5,
	summary: "The tangent argument works up to the equality case.",
	alternativeStrategyAccepted: true,
	alternativeStrategyNote: "The tangent method is a valid alternative.",
	milestones: [
		{ id: "m1", title: "Tangent bound", awardedPoints: 5, maxPoints: 5, status: "earned", evidence: "The supporting line is correct." },
		{ id: "m2", title: "Equality", awardedPoints: 0, maxPoints: 2, status: "missed", evidence: "Equality was assumed." },
	],
	logicalGaps: [{
		id: "g1", location: "Line 3", kind: "hidden_assumption", severity: "major",
		description: "Strict convexity was assumed.", suggestion: "Check the second derivative.",
	}],
	suggestedErrorTags: ["proof_rigor_gap"],
};

async function start(t: TestContext, trackId: "IMO" | "IPhO" | "IOI" | "IAIO", response: unknown) {
	const dataDirectory = makeTempDir();
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(async (turn) => {
		if (turn.definition.id.startsWith(PRESOLVER_AGENT_PREFIX)) {
			await turn.callTool("read_task_for_presolve", { taskId: extractTaskIdFromPrompt(turn.prompt) });
			return "Confidence: high\nCaveats:\n- Check signs.\n\n" + SECRET_PRESOLVE_PROOF;
		}
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		return JSON.stringify(response);
	});
	const h = await createHintsUiHarness({ dataDirectory, clock, agentService });
	t.after(async () => {
		await h.disposeAll();
		cleanupDir(dataDirectory);
	});
	const state = await h.callBackend<StudioState>("get-state");
	if (trackId === "IOI" || trackId === "IAIO") {
		await h.callBackend("save-settings", {
			defaultTrack: trackId, expectedRevision: state.revisions.settings,
			...(trackId === "IAIO" && { localVerifier: { pythonExecutable: process.execPath } }),
		});
	}
	const topic = state.syllabi[trackId][0]!;
	await h.callBackend("create-task", {
		trackId,
		tier: topic.tier,
		title: { IMO: "Bound the sum", IPhO: "Oscillator", IOI: "Distinct values", IAIO: "Classify" }[trackId],
		statement: { IMO: "Prove the bound and find equality.", IPhO: "Study an oscillator.", IOI: "Count distinct values.", IAIO: "Estimate risk." }[trackId],
		...(trackId === "IAIO" && { workspaceLinks: { iaioWorkspacePath: dataDirectory } }),
		syllabusNodeIds: [topic.id],
		sourceKind: "curated_external",
		originFormat: "manual",
		...(trackId !== "IPhO"
			? { spoilerVault: { referenceSolution: SECRET_REF_SOLUTION, markingScheme: SECRET_MARKING_SCHEME } }
			: { subparts: [
				{ id: "force", label: "A.1", prompt: "Find the force.", maxPoints: 2 },
				{ id: "period", label: "A.2", prompt: "Find the period.", maxPoints: 4 },
			] }),
		expectedRevision: state.revisions.tasks,
	});
	await h.mountStudio();
	switchSection(h.app, "tasks");
	clickButton(h.app, "Start Solo Attempt");
	await settleUi();
	return { ...h, clock, topic, dataDirectory };
}

test("IAIO binds a folder, cancels and reruns locally, then displays combined feedback and opens both drafts", async t => {
	const h = await start(t, "IAIO", {
		theory: [{ title: "Risk", awardedPoints: 2, maxPoints: 3, evidence: "Check independence." }],
		summary: "Refine your split.", modeling: "Explain assumptions.", leakage: "Fit on train only.",
		validation: "Stratify folds.", experiments: "Record the seed.", suggestedOutcome: "partial",
		suggestedErrorTags: ["missing_lemma", "experiment_metric_flaw", "implementation_bug"],
	});
	const input = (name: string) => h.app.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
	assert.equal(input("iaioDirectory").value, h.dataDirectory);
	assert.match(h.app.textContent!, /ML theory.*experiment notes/);
	setFieldValue(input("attemptScratchpad"), "Derive $R$ with a held-out split.");
	const script = path.join(h.dataDirectory, "evaluate.js");
	fs.writeFileSync(script, 'require("node:fs").writeFileSync("started", "1"); setInterval(() => {}, 1000)');
	setFieldValue(input("iaioScript"), "evaluate.js");
	clickButton(h.app, "Bind workspace");
	await waitFor(() => !findButton(h.app, "Run Local Evaluation").disabled, "workspace bound");
	assert.ok(!fs.existsSync(path.join(h.dataDirectory, "started")));
	clickButton(h.app, "Run Local Evaluation");
	await waitFor(() => fs.existsSync(path.join(h.dataDirectory, "started")), "script started");
	clickButton(h.app, "Cancel run");
	await waitFor(() => h.app.textContent!.includes("Run cancelled"), "evaluation cancelled");
	fs.writeFileSync(script, 'console.log(JSON.stringify({accuracy:0.857}))');
	clickButton(h.app, "Run Local Evaluation");
	await waitFor(() => h.app.textContent!.includes("accuracy: 0.857"), "local readout");
	assert.equal(h.agents.sendCalls.length, 0);
	clickButton(h.app, "Submit for critique");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "IAIO critique");
	const review = h.app.querySelector(".os-critique")!.textContent!;
	for (const text of ["2 / 3", "Check independence.", "Explain assumptions.", "Fit on train only.",
		"Stratify folds.", "Record the seed.", "Local metrics"]) assert.ok(review.includes(text), text);
	clickButton(h.app, "Save post-mortem");
	await waitFor(() => !!h.app.querySelector(".os-postmortem-saved"), "IAIO post-mortem");
	const tags = h.app.querySelector(".os-postmortem-saved")!.textContent!;
	for (const label of ["Missing lemma", "Experiment / metric flaw", "Implementation bug"]) assert.ok(tags.includes(label));
	clickButton(h.app, "Continue in Teach");
	clickButton(h.app, "Continue in Practice");
	await settleUi();
	assert.deepEqual(h.drafts.map(d => d.mode), ["teach", "practice"]);
	for (const draft of h.drafts) {
		assert.match(draft.text, /Record the seed/);
		assert.match(draft.text, /Check independence/);
		assert.ok(!draft.text.includes(h.dataDirectory));
	}
	assertNoSecretsInDomOrRpc(h.document, h.calls);
});

test("submits the latest proof, shows an alternative strategy, milestones and gaps, and freezes the work", async (t) => {
	const h = await start(t, "IMO", proof);
	const scratchpad = () => h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!;
	setFieldValue(scratchpad(), "Use the tangent at x = 1.");
	clickButton(h.app, "Submit for critique");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "IMO critique");
	const result = h.app.querySelector(".os-critique")!.textContent!;
	assert.match(result, /5 \/ 7/);
	assert.match(result, /Tangent bound/);
	assert.match(result, /The supporting line is correct/);
	assert.match(result, /Alternative strategy accepted/i);
	assert.match(result, /tangent method is a valid alternative/i);
	assert.match(result, /Line 3/);
	assert.match(result, /Strict convexity was assumed/);
	assert.match(result, /Check the second derivative/);
	assert.match(result, /verification did not run/i);
	assert.equal(scratchpad().value, "Use the tangent at x = 1.");
	assert.equal(scratchpad().readOnly, true);
	assert.doesNotMatch(h.app.querySelector(".os-section-attempt")!.textContent!, /Request H1 hint|Complete attempt|Submit for critique/);
	assertNoSecretsInDomOrRpc(h.document, h.calls);
});

test("IOI shows the complexity audit and lets the learner revise suggested post-mortem tags", async (t) => {
	const audit = {
		summary: "Scan a sorted copy.",
		timeComplexity: "O(n²) pair checks",
		spaceComplexity: "O(n) array",
		edgeCases: "Check duplicate zeroes.",
		subtaskProgress: "Small inputs only.",
		suggestedOutcome: "partial",
		suggestedErrorTags: ["complexity_tle", "implementation_bug"],
	};
	const h = await start(t, "IOI", audit);
	const editor = EditorView.findFromDOM(h.app);
	assert.ok(editor, h.app.textContent?.slice(-250));
	editor.dispatch({ changes: { from: 0, insert: "int main() { return 0; }" } });
	clickButton(h.app, "Submit for critique");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "IOI critique");
	const result = h.app.querySelector(".os-critique")!.textContent!;
	assert.equal(EditorView.findFromDOM(h.app)?.state.readOnly, true);
	for (const note of [audit.timeComplexity, audit.spaceComplexity, audit.edgeCases, audit.subtaskProgress]) {
		assert.ok(result.includes(note));
	}
	assert.match(result, /Partial progress/);
	assert.doesNotMatch(result, /dimensional verification|Sub-part scores/);
	const checks = [...h.app.querySelectorAll<HTMLInputElement>('input[name="errorTags"]')];
	assert.deepEqual(checks.filter((c) => c.checked).map((c) => c.value), audit.suggestedErrorTags);
	checks.find((c) => c.value === "implementation_bug")!.checked = false;
	clickButton(h.app, "Save post-mortem");
	await waitFor(() => !!h.app.querySelector(".os-postmortem-saved"), "IOI post-mortem");
	const tags = h.app.querySelector(".os-postmortem-saved")!.textContent!;
	assert.match(tags, /Complexity \/ TLE/);
	assert.doesNotMatch(tags, /Implementation bug/);
	assertNoSecretsInDomOrRpc(h.document, h.calls);
});

test("cancels grading without losing the draft or leaving the workspace locked", async (t) => {
	const h = await start(t, "IMO", proof);
	h.agents.setTurnHandler(({ signal }) => new Promise<string>((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	}));
	const shell = h.app.querySelector<HTMLElement>(".os-attempt-shell")!;
	const scratchpad = shell.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!;
	setFieldValue(scratchpad, "A proof in progress.");
	clickButton(h.app, "Submit for critique");
	await waitFor(() => h.agents.sendCalls.length === 1, "Grading starts");
	assert.equal(shell.inert, true);
	clickButton(h.app, "Cancel critique");
	await waitFor(() => !shell.inert, "Cancellation releases the workspace");
	assert.equal(h.calls.filter((c) => c.operation === "cancel-attempt-critique").length, 1);
	assert.ok(h.agents.abortedSessionIds.includes(h.agents.sendCalls[0]!.sessionId));
	assert.match(h.app.textContent!, /Critique cancelled/);
	assert.equal(findButton(shell, "Submit for critique").disabled, false);
	assert.equal(scratchpad.value, "A proof in progress.");
	assert.equal(scratchpad.readOnly, false);
	const state = await h.callBackend<StudioState>("get-state");
	assert.equal(state.attempts[0]?.scratchpad, scratchpad.value);
	assert.equal(state.attempts[0]?.stage, "solo");
	assert.equal(state.attempts[0]?.critique, undefined);
});

test("grades ungrounded IPhO work by sub-part and distinguishes ECF awarded from the total", async (t) => {
	const h = await start(t, "IPhO", {
		summary: "The period follows from the earlier force.",
		subpartScores: [
			{ subpartId: "force", awardedPoints: 1, maxPoints: 2, status: "partial", feedback: "Missing factor of two." },
			{
				subpartId: "period", awardedPoints: 4, maxPoints: 4, status: "ecf_credited",
				feedback: "Sound reasoning for the period.", dimensionalCheckNote: "The result has units of time.",
				ecf: {
					applied: true, sourceSubpartId: "force", earlierSlip: "Lost a factor of two.",
					downstreamCreditPoints: 3, rationale: "The substitution used the earlier force consistently.",
				},
			},
		],
		suggestedErrorTags: ["algebra_dimensional_slip"],
	});
	const answer = () => h.app.querySelector<HTMLInputElement>('[name="subpartFinalAnswer"]')!;
	setFieldValue(answer(), "-kx");
	clickButton(h.app, "Next part");
	setFieldValue(answer(), "2π√(m/k)");
	clickButton(h.app, "Submit for critique");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "IPhO critique");
	const panel = h.app.querySelector(".os-critique")!;
	assert.match(panel.textContent!, /AI-generated pre-solve/);
	assert.match(panel.textContent!, /verification did not run/i);
	assert.match(panel.textContent!, /5 \/ 6/);
	assert.match(panel.textContent!, /A\.1.*1 \/ 2/);
	assert.match(panel.textContent!, /A\.2.*4 \/ 4/);
	assert.match(panel.textContent!, /Error Carried Forward.*3.*A\.1/);
	assert.match(panel.textContent!, /Lost a factor of two/);
	assert.match(panel.textContent!, /earlier force consistently/);
	assert.match(panel.textContent!, /units of time/);
	assert.equal(answer().value, "-kx");
	clickButton(h.app, "Next part");
	assert.equal(answer().value, "2π√(m/k)");
	assert.equal(answer().readOnly, true);
	assertNoSecretsInDomOrRpc(h.document, h.calls);
});

test("saves error tags and a future re-attempt, opens only editable gap drafts and updates local readiness", async (t) => {
	const h = await start(t, "IMO", proof);
	const attemptView = h.app.querySelector<HTMLElement>(".os-section-attempt")!;
	const syllabus = h.app.querySelector<HTMLElement>(".os-section-syllabus")!;
	const input = (name: string) => attemptView.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
	setFieldValue(input("attemptScratchpad"), "The bound follows from convexity.");
	clickButton(h.app, "Submit for critique");
	await waitFor(() => !!attemptView.querySelector(".os-critique"), "IMO critique");
	const checks = attemptView.querySelectorAll<HTMLInputElement>('input[name="errorTags"]');
	assert.ok([...checks].find((c) => c.value === "proof_rigor_gap")?.checked);
	assert.ok(![...checks].some((c) => c.value === "physics_modeling"));
	const lemma = [...checks].find((c) => c.value === "missing_lemma")!;
	lemma.checked = true;
	setFieldValue(input("keyGapSummary"), "How do I prove strict convexity?");
	setFieldValue(input("reflection"), "I need to justify the equality case.");
	setFieldValue(input("reattemptDueDate"), "2026-12-22");
	clickButton(h.app, "Save post-mortem");
	await settleUi();
	assert.match(attemptView.textContent!, /future re-attempt date/);
	assert.ok(!h.calls.some((call) => call.operation === "save-attempt-postmortem"));
	setFieldValue(input("reattemptDueDate"), "2026-12-23");
	const agentCalls = h.agents.sendCalls.length;
	h.triggerResync();
	await settleUi();
	assert.equal(input("keyGapSummary").value, "How do I prove strict convexity?");
	assert.equal(input("reattemptDueDate").value, "2026-12-23");
	clickButton(h.app, "Save post-mortem");
	await waitFor(() => !!attemptView.querySelector(".os-postmortem-saved"), "Saved post-mortem");
	await settleUi();
	assert.match(attemptView.textContent!, /Missing lemma/);
	assert.match(attemptView.textContent!, /2026-12-23/);
	assert.match(attemptView.textContent!, /justify the equality case/);
	assert.equal(h.drafts.length, 0);
	const rpcCount = h.calls.length;
	clickButton(h.app, "Continue in Teach");
	clickButton(h.app, "Continue in Practice");
	await settleUi();
	assert.deepEqual(h.drafts.map((d) => d.mode), ["teach", "practice"]);
	for (const { text } of h.drafts) {
		assert.ok(text.includes(h.topic.title));
		assert.match(text, /How do I prove strict convexity/);
		assert.match(text, /Missing lemma/);
		assert.match(text, /Line 3/);
		assert.ok(!text.includes(SECRET_REF_SOLUTION) && !text.includes(SECRET_MARKING_SCHEME));
	}
	assert.equal(h.calls.length, rpcCount, "The draft transfer must not write data or submit work");
	assert.deepEqual(h.openedSessions, []);
	switchSection(h.app, "syllabus");
	assert.doesNotMatch(syllabus.textContent!, /Re-attempts due/i);
	const inspector = () => syllabus.querySelector(".os-inspector")!.textContent!;
	assert.match(inspector(), /Stay in T/);
	assert.match(inspector(), /Blind solo.*0 of 1 solved/);
	assert.match(inspector(), /Missing lemma.*1/);
	h.clock.advanceMinutes(24 * 60);
	await h.mountStudio();
	const due = h.app.querySelector(".os-reattempts-due")!;
	assert.match(due.textContent!, /Bound the sum/);
	assert.match(due.textContent!, /2026-12-23/);
	clickButton(due, "Open task");
	assert.equal(h.app.querySelector<HTMLElement>(".os-section-tasks")!.hidden, false);
	const state = await h.callBackend<StudioState>("get-state");
	assertNoSecretsInDomOrRpc(h.document, h.calls);
	const taskId = state.tasks[0]!.id;
	const request = { taskId, expectedRevision: state.revisions.tasks };
	const { unlockToken } = await h.callBackend<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", request);
	await h.callBackend("confirm-task-spoiler-unlock", { ...request, unlockToken, acknowledged: true });
	await settleUi();
	clickButton(h.app, "Start Solo Attempt");
	await settleUi();
	const fresh = await h.callBackend<StudioState>("get-state");
	const newAttempt = fresh.attempts.find((a) => a.status === "in_progress")!;
	await h.callBackend("complete-attempt", {
		attemptId: newAttempt.id, outcome: "solved", expectedRevision: fresh.revisions.attempts,
	});
	await settleUi();
	switchSection(h.app, "syllabus");
	assert.doesNotMatch(h.app.querySelector(".os-section-syllabus")!.textContent!, /Re-attempts due/i);
	const updated = h.app.querySelector(".os-inspector")!.textContent!;
	assert.match(updated, /Blind solo.*0 of 1 solved/);
	assert.match(updated, /After solution.*1 of 1 solved/);
	assert.match(updated, /Stay in T/);
	assert.equal(h.agents.sendCalls.length, agentCalls);
	assert.ok(!h.app.querySelector(".os-section-attempt")!.textContent!.includes(SECRET_REF_SOLUTION));
});
