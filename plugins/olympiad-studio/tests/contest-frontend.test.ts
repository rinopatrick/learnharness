import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { TrackId } from "../src/domain.ts";
import type { StudioState } from "../src/protocol.ts";
import {
	FakeClock, FakePluginAgentService, SECRET_MARKING_SCHEME, assertNoSecretsInDomOrRpc,
	cleanupDir, clickButton, createHintsUiHarness, extractAttemptIdFromPrompt,
	findButton, makeTempDir, setFieldValue, settleUi, switchSection, waitFor,
} from "./coach-ui-fixture.ts";

async function setup(t: TestContext, count = 2, trackId: TrackId = "IMO", ungroundedTask?: number) {
	const dataDirectory = makeTempDir();
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(async turn => {
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		const work = await turn.callTool("read_learner_work", { attemptId });
		const answered = JSON.stringify(work.content).includes("Induction");
		const score = answered ? 4 : 0;
		return JSON.stringify({
			summary: answered ? "Check the base case." : "No proof given.",
			score, alternativeStrategyAccepted: false, logicalGaps: [],
			milestones: [{
				id: "m1", title: "Proof", awardedPoints: score, maxPoints: 7,
				status: answered ? "partial" : "missed", evidence: "No base case.",
			}],
			suggestedErrorTags: [answered ? "proof_rigor_gap" : "time_management"],
		});
	});
	const h = await createHintsUiHarness({ dataDirectory, clock, agentService });
	t.after(async () => {
		await h.disposeAll();
		cleanupDir(dataDirectory);
	});
	for (let i = 1; i <= count; i++) {
		const state = await h.callBackend<StudioState>("get-state");
		await h.callBackend("create-task", {
			trackId, tier: "T3", title: `Proof ${i}`, statement: `Prove claim ${i}.`,
			sourceKind: "curated_external", originFormat: "manual",
			...(i !== ungroundedTask && { spoilerVault: { markingScheme: SECRET_MARKING_SCHEME } }),
			expectedRevision: state.revisions.tasks,
		});
	}
	await h.mountStudio();
	switchSection(h.app, "tasks");
	clickButton(h.app, "Mock Contest");
	const dialog = h.document.querySelector<HTMLElement>('[role="dialog"]')!;
	if (trackId !== "IMO") setFieldValue(dialog.querySelector<HTMLSelectElement>('[name="contestTrack"]')!, trackId);
	const duration = dialog.querySelector<HTMLInputElement>('[name="contestDuration"]')!;
	const choices = () => [...dialog.querySelectorAll<HTMLInputElement>('[name="contestTask"]')];
	function toggle(index: number) {
		const input = choices()[index]!;
		input.checked = !input.checked;
		input.dispatchEvent(new h.document.defaultView!.Event("change", { bubbles: true }));
	}
	return { h, clock, dialog, duration, choices, toggle };
}

async function startContest(t: TestContext, trackId: TrackId = "IMO") {
	const { h, clock, dialog, duration, toggle } = await setup(t, 2, trackId);
	setFieldValue(duration, "45");
	toggle(0);
	toggle(1);
	clickButton(dialog, "Start contest");
	const switcher = () => h.app.querySelector<HTMLSelectElement>('[aria-label="Switch contest task"]')!;
	const scratch = () => h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!;
	await waitFor(() => !!switcher() && !!scratch(), "contest workspace");
	const ids = [...switcher().querySelectorAll("option")].map(o => o.value);
	assert.equal(ids.length, 2);
	return { h, clock, switcher, scratch, first: ids[0]!, second: ids[1]! };
}

test("Mock Contest setup filters by track, applies duration presets and allows two to four tasks", async t => {
	const { dialog, duration, choices, toggle } = await setup(t, 5);
	const track = dialog.querySelector<HTMLSelectElement>('[name="contestTrack"]')!;
	const start = findButton(dialog, "Start contest");
	assert.equal(duration.value, "270");
	for (const id of ["IPhO", "IOI", "IAIO"]) {
		setFieldValue(track, id);
		assert.equal(duration.value, "300");
		assert.equal(choices().length, 0);
	}
	setFieldValue(track, "IMO");
	assert.equal(choices().length, 5);
	toggle(0);
	assert.ok(start.disabled);
	toggle(1);
	assert.equal(start.disabled, false);
	setFieldValue(duration, "4");
	assert.ok(start.disabled);
	setFieldValue(duration, "600");
	assert.equal(start.disabled, false);
	toggle(2);
	toggle(3);
	assert.equal(choices()[4]?.disabled, true);
	toggle(0);
	assert.equal(choices()[4]?.disabled, false);
});

test("tasks without official solutions are marked in contest setup and while solving", async t => {
	const { h, dialog, choices, toggle } = await setup(t, 2, "IMO", 1);
	const label = "Ungrounded (AI-derived)";
	assert.ok(choices()[0]!.closest("label")!.textContent!.includes(label));
	assert.ok(!choices()[1]!.closest("label")!.textContent!.includes(label));
	toggle(0);
	toggle(1);
	clickButton(dialog, "Start contest");
	const header = () => h.app.querySelector(".os-attempt-header")?.textContent;
	await waitFor(() => !!header()?.includes("Proof 1"), "first task");
	assert.ok(header()!.includes(label));
	const switcher = h.app.querySelector<HTMLSelectElement>('[aria-label="Switch contest task"]')!;
	setFieldValue(switcher, switcher.options[1]!.value);
	await waitFor(() => !!header()?.includes("Proof 2"), "second task");
	assert.ok(!header()!.includes(label));
	assert.equal(h.agents.sendCalls.length, 0);
});

test("switching and reopening keeps drafts and the shared clock, locks hints and spoilers, and abort skips grading", async t => {
	const { h, clock, switcher, scratch, first, second } = await startContest(t);
	assert.match(h.app.textContent!, /Time remaining/);
	assert.doesNotMatch(h.app.textContent!, /Request H[1-4] hint|Submit for critique|Unlock marking scheme/);
	clock.advanceMinutes(3);
	setFieldValue(scratch(), "Induction");
	setFieldValue(switcher(), second);
	await waitFor(() => scratch().value === "", "second task");
	setFieldValue(scratch(), "Try a contradiction");
	setFieldValue(switcher(), first);
	await waitFor(() => scratch().value === "Induction", "restored first proof");
	clock.advanceMinutes(2);
	setFieldValue(switcher(), second);
	await waitFor(() => scratch().value === "Try a contradiction", "restored second proof");
	await h.mountStudio();
	assert.equal(h.app.querySelector('[data-segment-value="attempt"]')?.getAttribute("aria-checked"), "true");
	assert.equal(switcher().value, second);
	assert.equal(scratch().value, "Try a contradiction");
	assert.match(h.app.textContent!, /00:(40:00|39:59)/);
	switchSection(h.app, "tasks");
	assert.doesNotMatch(h.app.textContent!, /Unlock marking scheme/);
	clickButton(h.app, "Resume contest");
	await settleUi();
	clickButton(h.app, "Abort contest");
	await waitFor(() => h.app.textContent!.includes("Unlock marking scheme"), "spoilers available again");
	const state = await h.callBackend<StudioState>("get-state");
	assert.deepEqual(state.attempts.map(a => a.status), ["abandoned", "abandoned"]);
	assert.deepEqual(state.attempts.map(a => a.scratchpad), ["Induction", "Try a contradiction"]);
	assert.equal(h.agents.sendCalls.length, 0);
});

for (const finish of ["submit", "expire"]) {
	test(`contest ${finish} grades all tasks and opens editable drafts for the shared post-mortem`, async t => {
		const { h, clock, switcher, scratch, second } = await startContest(t);
		clock.advanceMinutes(15);
		setFieldValue(scratch(), "Induction");
		setFieldValue(switcher(), second);
		await waitFor(() => scratch().value === "", "focus the second task");
		assert.equal(h.agents.sendCalls.length, 0);
		if (finish === "submit") {
			clock.advanceMinutes(5);
			clickButton(h.app, "Submit contest");
		} else {
			clock.advanceMinutes(60);
			h.triggerResync();
		}
		const panel = () => h.app.querySelector<HTMLElement>('[aria-label="Contest scorecard"]');
		await waitFor(() => !!panel()?.textContent?.includes("4 / 14"), "both contest critiques");
		const card = panel()!;
		assert.equal(h.agents.sendCalls.length, 2);
		for (const text of ["Proof 1", "Proof 2", "00:15:00", finish === "submit" ? "00:05:00" : "00:30:00",
			"Unanswered", "Pacing", "Priority gaps", "Proof rigor gap", "Time management",
			finish === "submit" ? "00:25:00 remaining" : "00:00:00 remaining"]) assert.ok(card.textContent?.includes(text), text);
		assert.equal(h.drafts.length, 0);
		clickButton(card, "Review contest in Teach");
		clickButton(card, "Review contest in Practice");
		assert.deepEqual(h.drafts.map(d => d.mode), ["teach", "practice"]);
		for (const draft of h.drafts) {
			assert.match(draft.text, /Proof 1/);
			assert.match(draft.text, /Proof 2/);
			assert.match(draft.text, /00:15:00/);
			assert.match(draft.text, /Proof rigor gap/);
			assert.match(draft.text, /Time management/);
			assert.ok(!draft.text.includes("Induction"));
			assert.ok(!draft.text.includes(SECRET_MARKING_SCHEME));
		}
		assertNoSecretsInDomOrRpc(h.document, h.calls);
	});
}

test("reviewing a task updates the contest's priority gaps and editable handoff without regrading", async t => {
	const { h, scratch, switcher, second } = await startContest(t);
	setFieldValue(scratch(), "Induction");
	setFieldValue(switcher(), second);
	await waitFor(() => scratch().value === "", "second task");
	clickButton(h.app, "Submit contest");
	const card = () => h.app.querySelector<HTMLElement>('[aria-label="Contest scorecard"]')!;
	await waitFor(() => !!card(), "scorecard");
	clickButton(card(), "Review task 1");
	await waitFor(() => scratch().value === "Induction", "first task review");
	const tag = (value: string) => h.app.querySelector<HTMLInputElement>(`[name="errorTags"][value="${value}"]`)!;
	tag("proof_rigor_gap").checked = false;
	tag("time_management").checked = true;
	setFieldValue(h.app.querySelector<HTMLInputElement>('[name="keyGapSummary"]')!, "Reserve time for the base case.");
	clickButton(h.app, "Save post-mortem");
	await waitFor(() => !!card().textContent?.includes("Time management (2 of 2 tasks)"), "combined priority");
	clickButton(card(), "Review contest in Teach");
	assert.match(h.drafts[0]!.text, /Reserve time for the base case/);
	assert.doesNotMatch(h.drafts[0]!.text, /Proof rigor gap/);
	clickButton(card(), "Review task 2");
	await waitFor(() => !!h.app.querySelector<HTMLSelectElement>('[name="postmortemOutcome"]')?.disabled, "unanswered review");
	assert.match(h.app.querySelector(".os-postmortem")!.textContent!, /Unanswered/);
	assert.equal(h.agents.sendCalls.length, 2);
});

const ioiRubric = {
	summary: "Linear scan.", suggestedOutcome: "solved", timeComplexity: "O(n)",
	spaceComplexity: "O(1)", edgeCases: "Covers zero.", subtaskProgress: "Complete.",
};

for (const [suggestedOutcome, finalOutcome, before, after] of [
	["solved", "partial", "1 / 2 solved", "0 / 2 solved"],
	["partial", "solved", "0 / 2 solved", "1 / 2 solved"],
] as const) {
	test(`IOI uses the coach's ${suggestedOutcome} verdict until the learner saves ${finalOutcome}`, async t => {
		const { h, scratch } = await startContest(t, "IOI");
		h.agents.setTurnHandler(async turn => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			return JSON.stringify({ ...ioiRubric, suggestedOutcome });
		});
		setFieldValue(scratch(), "My approach");
		clickButton(h.app, "Submit contest");
		const card = () => h.app.querySelector<HTMLElement>('[aria-label="Contest scorecard"]')!;
		await waitFor(() => !!card(), "IOI scorecard");
		setFieldValue(h.app.querySelector<HTMLSelectElement>('[name="postmortemOutcome"]')!, finalOutcome);
		assert.ok(card().textContent!.includes(before));
		clickButton(card(), "Review contest in Teach");
		assert.ok(h.drafts[0]!.text.includes(before));
		clickButton(h.app, "Save post-mortem");
		await waitFor(() => !!h.app.querySelector(".os-postmortem-saved"), "saved IOI review");
		assert.ok(card().textContent!.includes(after), card().textContent!);
		const verdict = finalOutcome === "solved" ? "Solved" : "Unsolved";
		assert.ok(card().querySelector(".os-timer-inline")!.textContent!.startsWith(verdict));
		for (const mode of ["Teach", "Practice"]) {
			clickButton(card(), `Review contest in ${mode}`);
			const draft = h.drafts.at(-1)!.text;
			assert.ok(draft.includes(after));
			assert.ok(draft.includes(`Proof 1 · ${verdict}`));
		}
		assert.equal(h.agents.sendCalls.length, 2);
	});
}

for (const [trackId, expected, rubric] of [
	["IPhO", "1.5 / 6 points", {
		summary: "Missing units.", subpartScores: [
			{ subpartId: "whole", awardedPoints: 1.5, maxPoints: 3, status: "partial", feedback: "Check dimensions." },
		],
	}],
	["IOI", "1 / 2 solved", ioiRubric],
	["IAIO", "2 / 6 theory points", {
		summary: "Check the split.", suggestedOutcome: "partial",
		theory: [{ title: "Risk", awardedPoints: 2, maxPoints: 3, evidence: "Check independence." }],
		modeling: "Explain assumptions.", leakage: "Use train data.", validation: "Stratify.", experiments: "Log the seed.",
	}],
] as const) {
	test(`${trackId} applies the track rubric and gives a blank task zero credit`, async t => {
		const { h, scratch } = await startContest(t, trackId);
		h.agents.setTurnHandler(async turn => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			return JSON.stringify(rubric);
		});
		setFieldValue(scratch(), "My approach");
		clickButton(h.app, "Submit contest");
		const card = () => h.app.querySelector<HTMLElement>('[aria-label="Contest scorecard"]');
		await waitFor(() => !!card(), "all rubric scores");
		assert.equal(h.agents.sendCalls.length, 2);
		const summary = card()!.textContent!;
		assert.ok(summary.includes(expected), summary);
		assert.match(summary, /Unanswered/);
		if (trackId === "IAIO") assert.match(summary, /Log the seed/);
	});
}
