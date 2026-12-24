import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { EditorView } from "@codemirror/view";
import type { TrackId } from "../src/domain.ts";
import type { ContestOutput, CreateTaskOutput, StudioState } from "../src/protocol.ts";
import {
	FakeClock, FakePluginAgentService, PNG_DATA_URI, SECRET_MARKING_SCHEME, cleanupDir, clickButton, createHintsUiHarness,
	extractAttemptIdFromPrompt, makeTempDir, setFieldValue, settleUi, switchSection, waitFor,
} from "./coach-ui-fixture.ts";

async function openContest(
	t: TestContext, trackId: TrackId, hooks: Partial<Parameters<typeof createHintsUiHarness>[0]> = {},
) {
	const dataDirectory = makeTempDir();
	const clock = new FakeClock();
	const create = () => createHintsUiHarness({ ...hooks, dataDirectory, clock });
	let h = await create();
	async function restart() {
		await h.disposeAll();
		h = await create();
		await h.mountStudio();
		return h;
	}
	t.after(async () => {
		await h.disposeAll();
		cleanupDir(dataDirectory);
	});
	const load = () => h.callBackend<StudioState>("get-state");
	const taskIds: string[] = [];
	for (const title of ["First", "Second"]) {
		const { task } = await h.callBackend<CreateTaskOutput>("create-task", {
			trackId, tier: "T3", title, statement: "Work through both parts.",
			...(trackId === "IPhO" ? { subparts: [
				{ id: "a", label: "A", prompt: "Find acceleration." },
				{ id: "b", label: "B", prompt: "Find the speed." },
			] } : {}),
			sourceKind: "curated_external", originFormat: "manual",
			spoilerVault: { markingScheme: SECRET_MARKING_SCHEME },
			expectedRevision: (await load()).revisions.tasks,
		});
		taskIds.push(task.id);
	}
	async function start() {
		const { revisions } = await load();
		return h.callBackend<ContestOutput>("start-contest", {
			taskIds, durationMinutes: 30, expectedRevision: revisions.attempts, expectedTasksRevision: revisions.tasks,
		});
	}
	const { state } = await start();
	await h.mountStudio();
	const field = (name: string) => h.app.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
	const choose = (index: number) => setFieldValue(field("attemptSwitcher"), state.attempts[index]!.id);
	async function switchTo(index: number) {
		choose(index);
		await waitFor(() => field("attemptSwitcher").value === state.attempts[index]!.id &&
			!field("attemptSwitcher").disabled, "contest task switch");
	}
	return { h, load, field, choose, switchTo, clock, taskIds, start, restart };
}

test("starting a contest closes an outstanding spoiler dialog and hides cached solutions on other tasks", async t => {
	const { h, load, taskIds, start } = await openContest(t, "IMO");
	clickButton(h.app, "Abort contest");
	await waitFor(() => h.app.textContent!.includes("Mock Contest") && !h.app.textContent!.includes("Abort contest"), "abort");
	const { task } = await h.callBackend<CreateTaskOutput>("create-task", {
		trackId: "IMO", tier: "T3", title: "Other", statement: "Another proof.",
		sourceKind: "curated_external", originFormat: "manual",
		spoilerVault: { markingScheme: SECRET_MARKING_SCHEME }, expectedRevision: (await load()).revisions.tasks,
	});
	await settleUi();
	switchSection(h.app, "tasks");
	const selectTask = (id: string) => h.app.querySelector<HTMLButtonElement>(`[data-os-task-id="${id}"]`)!.click();
	const dialog = () => h.document.querySelector<HTMLElement>('[role="dialog"]')!;
	async function requestReveal() {
		clickButton(h.app, "Unlock marking scheme...");
		clickButton(dialog(), "Continue to final confirmation");
		await waitFor(() => dialog()?.textContent?.includes("Reveal solution permanently") ?? false, "confirmation");
	}
	selectTask(task.id);
	await requestReveal();
	clickButton(dialog(), "Reveal solution permanently");
	await waitFor(() => h.app.textContent!.includes(SECRET_MARKING_SCHEME), "cached marking scheme");
	selectTask(taskIds[0]!);
	await requestReveal();
	await start();
	await settleUi();
	assert.ok(!dialog());
	selectTask(task.id);
	assert.ok(!h.app.textContent!.includes(SECRET_MARKING_SCHEME));
	assert.doesNotMatch(h.app.textContent!, /Unlock marking scheme|Start Solo Attempt/);
});

test("IPhO switches wait for image reads and restore sub-part work and the selected tab", async t => {
	const { h, field, choose, switchTo } = await openContest(t, "IPhO");
	const priorReader = globalThis.FileReader;
	t.after(() => { globalThis.FileReader = priorReader; });
	let finishRead!: () => void;
	Object.assign(globalThis, { FileReader: class {
		result = PNG_DATA_URI;
		onload!: () => void;
		readAsDataURL() { finishRead = () => this.onload(); }
	} });
	setFieldValue(field("subpartDerivation"), "Differentiate velocity.");
	clickButton(h.app, "Next part");
	setFieldValue(field("subpartFinalAnswer"), "15");
	setFieldValue(field("subpartUnits"), "m/s");
	setFieldValue(field("attachmentCaption"), "Speed plot");
	setFieldValue(field("attachmentSubpartId"), "b");
	const photo = field("attemptPhotoFile");
	Object.defineProperty(photo, "files", { value: [{ type: "image/png", size: 100 }] });
	photo.dispatchEvent(new h.document.defaultView!.Event("change"));
	setFieldValue(field("observationText"), "Recheck the slope");
	setFieldValue(field("observationSubpartId"), "b");
	choose(1);
	await settleUi();
	assert.equal(h.app.querySelector(".os-attempt-title")?.textContent, "First");
	finishRead();
	await waitFor(() => h.app.querySelector(".os-attempt-title")?.textContent === "Second", "image saved");
	assert.equal(field("subpartFinalAnswer").value, "");
	assert.equal(field("observationText").value, "");
	assert.ok(!h.app.querySelector(".os-attempt-media-img"));
	await switchTo(0);
	assert.equal(h.app.querySelector<HTMLImageElement>(".os-attempt-media-img")?.src, PNG_DATA_URI);
	assert.equal(field("subpartFinalAnswer").value, "15");
	assert.equal(field("subpartUnits").value, "m/s");
	assert.equal(field("observationText").value, "Recheck the slope");
	assert.equal(field("observationSubpartId").value, "b");
	clickButton(h.app, "Previous part");
	assert.equal(field("subpartDerivation").value, "Differentiate velocity.");
});

test("IOI switches preserve code, samples and notes, even when the first save fails", async t => {
	let fail = true;
	const { h, field, choose, switchTo } = await openContest(t, "IOI", {
		onBeforeCall(op) {
			if (op === "save-attempt-draft" && fail) throw new Error("Save interrupted");
		},
	});
	const editor = () => EditorView.findFromDOM(h.app)!;
	setFieldValue(field("ioiLanguage"), "python");
	editor().dispatch({ changes: { from: 0, insert: "print(input())" } });
	setFieldValue(field("ioiInput"), "42");
	setFieldValue(field("ioiExpected"), "42");
	setFieldValue(field("attemptScratchpad"), "One pass.");
	choose(1);
	await waitFor(() => h.app.textContent!.includes("Save interrupted"), "interrupted save");
	assert.equal(editor().state.doc.toString(), "print(input())");
	fail = false;
	await switchTo(1);
	assert.equal(editor().state.doc.toString(), "");
	setFieldValue(field("ioiInput"), "0");
	await switchTo(0);
	assert.equal(editor().state.doc.toString(), "print(input())");
	assert.equal(field("ioiLanguage").value, "python");
	assert.equal(field("ioiInput").value, "42");
	assert.equal(field("ioiExpected").value, "42");
	assert.equal(field("attemptScratchpad").value, "One pass.");
});

test("IAIO keeps unbound project inputs local to each task", async t => {
	const { h, field, load, switchTo } = await openContest(t, "IAIO");
	setFieldValue(field("iaioDirectory"), "project under construction");
	setFieldValue(field("iaioScript"), "evaluate.py");
	setFieldValue(field("attemptScratchpad"), "Check validation split");
	await switchTo(1);
	assert.equal(field("iaioScript").value, "");
	setFieldValue(field("iaioDirectory"), "other project");
	await switchTo(0);
	assert.equal(field("iaioDirectory").value, "project under construction");
	assert.equal(field("iaioScript").value, "evaluate.py");
	assert.equal(field("attemptScratchpad").value, "Check validation split");
	assert.ok((await load()).attempts.every(a => !a.iaioWorkspace));
	assert.equal(h.agents.sendCalls.length, 0);
});

function blankProofCoach(reviewed: string[], interruptSecond = false) {
	return new FakePluginAgentService(async turn => {
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		reviewed.push(attemptId);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		if (interruptSecond && reviewed.length === 2) throw new Error("Grading interrupted");
		return JSON.stringify({
			score: 0, summary: "No proof.", alternativeStrategyAccepted: false,
			milestones: [{ id: "m", title: "Proof", awardedPoints: 0, maxPoints: 7, status: "missed", evidence: "Blank." }],
			logicalGaps: [], suggestedErrorTags: ["time_management"],
		});
	});
}

test("if time expires while closed, grading begins when the learner reopens the contest", async t => {
	const reviewed: string[] = [];
	const { h, load, taskIds, restart, clock } = await openContest(t, "IMO", { agentService: blankProofCoach(reviewed) });
	const { task } = await h.callBackend<CreateTaskOutput>("create-task", {
		trackId: "IMO", tier: "T3", title: "Other", statement: "Another proof.",
		sourceKind: "curated_external", originFormat: "manual", expectedRevision: (await load()).revisions.tasks,
	});
	await h.unmountStudio();
	clock.advanceMinutes(35);
	const reopened = await restart();
	assert.equal(reopened.agents.sendCalls.length, 0);
	switchSection(reopened.app, "tasks");
	const selectTask = (id: string) => reopened.app.querySelector<HTMLButtonElement>(`[data-os-task-id="${id}"]`)!.click();
	selectTask(task.id);
	clickButton(reopened.app, "Start Solo Attempt");
	await settleUi();
	assert.equal(reopened.agents.sendCalls.length, 0);
	switchSection(reopened.app, "tasks");
	selectTask(taskIds[0]!);
	clickButton(reopened.app, "Open contest task");
	await waitFor(() => !!reopened.app.querySelector('[aria-label="Contest scorecard"]'), "contest graded on open");
	assert.equal(reopened.agents.sendCalls.length, 2);
	assert.equal(new Set(reviewed).size, 2);
});

test("a late task switch response cannot reopen expired work or overwrite a completed critique", async t => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const reviewed: string[] = [];
	const { h, clock, choose, field } = await openContest(t, "IMO", {
		onAfterCall: op => op === "switch-contest-task" ? gate : undefined,
		agentService: blankProofCoach(reviewed, true),
	});
	choose(1);
	try {
		await waitFor(() => h.calls.some(c => c.operation === "switch-contest-task" && c.result), "switch persisted");
		clock.advanceMinutes(30);
		h.triggerResync();
		await waitFor(() => h.app.textContent!.includes("Retry grading"), "interrupted grading");
		assert.equal(reviewed.length, 2, h.app.querySelector(".os-contest-review")?.textContent ?? "No review");
	} finally {
		release();
	}
	await settleUi();
	assert.ok(field("attemptScratchpad").readOnly);
	assert.doesNotMatch(h.app.textContent!, /Submit contest/);
	clickButton(h.app, "Retry grading");
	await waitFor(() => !!h.app.querySelector('[aria-label="Contest scorecard"]'), "grading recovered");
	assert.deepEqual(reviewed, [reviewed[0], reviewed[1], reviewed[1]]);
	assert.equal(field("postmortemOutcome").value, "partial");
	assert.equal(field("postmortemOutcome").querySelector('[value="solved"]'), null);
});
