import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { EditorView } from "@codemirror/view";
import type { CreateTaskOutput, StartAttemptOutput, StudioState } from "../src/protocol.ts";
import {
	FakeClock, cleanupDir, clickButton, createHintsUiHarness, findButton, makeTempDir,
	setFieldValue, settleUi, switchSection, waitFor,
} from "./coach-ui-fixture.ts";

async function openEditor(t: TestContext, hooks: Partial<Parameters<typeof createHintsUiHarness>[0]> = {}) {
	const dataDirectory = makeTempDir();
	const h = await createHintsUiHarness({ ...hooks, dataDirectory, clock: new FakeClock() });
	t.after(async () => {
		await h.disposeAll();
		cleanupDir(dataDirectory);
	});
	const state = await h.callBackend<StudioState>("get-state");
	const node = state.syllabi.IOI[0]!;
	const testdata = path.join(dataDirectory, "cases");
	fs.mkdirSync(testdata);
	fs.writeFileSync(path.join(testdata, "one.in"), "1");
	fs.writeFileSync(path.join(testdata, "one.out"), "2");
	fs.writeFileSync(path.join(testdata, "generator.py"), "console.log(process.argv[2])");
	fs.writeFileSync(path.join(testdata, "brute.py"), "console.log(9)");
	await h.callBackend("save-settings", {
		defaultTrack: "IOI",
		localVerifier: { pythonExecutable: process.execPath },
		expectedRevision: state.revisions.settings,
	});
	await h.callBackend("create-task", {
		trackId: "IOI", tier: node.tier, syllabusNodeIds: [node.id],
		title: "Double", statement: "Double the integer.",
		sourceKind: "curated_external", originFormat: "manual",
		workspaceLinks: { ioiTestdataPath: testdata },
		expectedRevision: state.revisions.tasks,
	});
	await h.mountStudio();
	switchSection(h.app, "tasks");
	clickButton(h.app, "Start Solo Attempt");
	await settleUi();
	const editor = EditorView.findFromDOM(h.app);
	assert.ok(editor, "IOI mounts CodeMirror");
	return { h, editor, dataDirectory };
}

test("a delayed autosave response cannot hide a newer IOI result", async (t) => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let holdSave = false;
	const { h, editor, dataDirectory } = await openEditor(t, {
		onAfterCall(op) {
			if (holdSave && op === "save-attempt-draft") {
				fs.writeFileSync(marker, "saved");
				return gate;
			}
		},
	});
	const marker = path.join(dataDirectory, "saved");
	setFieldValue(h.app.querySelector<HTMLSelectElement>('[name="ioiLanguage"]')!, "python");
	editor.dispatch({ changes: { from: 0, insert:
		`setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(marker)})) process.exit(0) }, 20)` } });
	clickButton(h.app, "Run Sample");
	await waitFor(() => h.calls.some(c => c.operation === "run-ioi-tests"), "sample dispatched");
	holdSave = true;
	setFieldValue(h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!, "Check bounds");
	const results = () => h.app.querySelector(".os-ioi-results")?.textContent ?? "";
	try {
		await waitFor(() => results().includes("1/1"), "result arrived before autosave response", 8000);
	} finally {
		release();
	}
	await settleUi();
	assert.match(results(), /1\/1 passed/);
});

test("cancelling while saving IOI code prevents dispatch", async (t) => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const { h, editor } = await openEditor(t, {
		onBeforeCall: op => op === "save-attempt-draft" ? gate : undefined,
	});
	editor.dispatch({ changes: { from: 0, insert: "int main() {}" } });
	clickButton(h.app, "Run Sample");
	await waitFor(() => h.calls.some(c => c.operation === "save-attempt-draft"), "draft save pending");
	clickButton(h.app, "Cancel run");
	release();
	await waitFor(() => h.app.textContent!.includes("Run cancelled"), "cancelled before dispatch");
	assert.ok(!h.calls.some(c => c.operation.endsWith("-ioi-tests")));
});

test("IOI cancellation can be retried when cancel reaches the backend before the run", async (t) => {
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	const { h, editor } = await openEditor(t, {
		onBeforeCall: op => op === "run-ioi-tests" ? gate : undefined,
	});
	setFieldValue(h.app.querySelector<HTMLSelectElement>('[name="ioiLanguage"]')!, "python");
	editor.dispatch({ changes: { from: 0, insert: "setInterval(() => {}, 1000)" } });
	clickButton(h.app, "Run Sample");
	await waitFor(() => h.calls.some(c => c.operation === "run-ioi-tests"), "run dispatched");
	clickButton(h.app, "Cancel run");
	await waitFor(() => h.calls.some(c => c.operation === "cancel-ioi-tests" && c.result), "cancel missed");
	await settleUi();
	assert.equal(findButton(h.app, "Cancel run").disabled, false);
	assert.doesNotMatch(h.app.textContent!, /Run cancelled/);
	release();
	await settleUi();
	clickButton(h.app, "Cancel run");
	await waitFor(() => h.app.textContent!.includes("Run cancelled"), "retry confirmed");
	assert.equal(h.app.querySelector(".os-ioi-results")?.textContent, "");
});

test("a failed IOI save keeps the current attempt and its editable code until a successful retry", async (t) => {
	let fail = true;
	const { h, editor } = await openEditor(t, {
		onBeforeCall(op) {
			if (op === "save-attempt-draft" && fail) throw new Error("Save interrupted");
		},
	});
	const state = await h.callBackend<StudioState>("get-state");
	const second = await h.callBackend<CreateTaskOutput>("create-task", {
		trackId: "IOI", tier: "T3", title: "Second", statement: "Read the integer.",
		sourceKind: "curated_external", originFormat: "manual", expectedRevision: state.revisions.tasks,
	});
	const next = await h.callBackend<StartAttemptOutput>("start-attempt", {
		taskId: second.task.id, expectedRevision: second.state.revisions.attempts,
	});
	h.triggerResync();
	await settleUi();
	const switcher = h.app.querySelector<HTMLSelectElement>('[name="attemptSwitcher"]')!;
	const original = switcher.value;
	editor.dispatch({ changes: { from: 0, insert: "int main() {}" } });
	setFieldValue(switcher, next.attempt.id);
	await settleUi();
	assert.equal(switcher.value, original);
	assert.equal(EditorView.findFromDOM(h.app)?.state.doc.toString(), "int main() {}");
	assert.match(h.app.textContent!, /Save interrupted/);
	fail = false;
	setFieldValue(switcher, next.attempt.id);
	await settleUi();
	assert.equal(EditorView.findFromDOM(h.app)?.state.doc.toString(), "");
	setFieldValue(switcher, original);
	await settleUi();
	assert.equal(EditorView.findFromDOM(h.app)?.state.doc.toString(), "int main() {}");
});

test("IOI editor saves code, samples and notes and runs local tests with no AI calls", async (t) => {
	const { h, editor } = await openEditor(t);
	const select = h.app.querySelector<HTMLSelectElement>('[name="ioiLanguage"]')!;
	assert.equal(select.value, "cpp");
	editor.dispatch({ changes: { from: 0, insert: "int main() {}" } });
	assert.ok(editor.contentDOM.querySelector(".cm-line span"), "C++ tokens are highlighted");
	setFieldValue(select, "python");
	const code = "console.log(2)";
	editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } });
	assert.ok(editor.contentDOM.querySelector(".cm-line span"), "Python tokens are highlighted");
	const notes = h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!;
	setFieldValue(notes, "Check overflow.");
	setFieldValue(h.app.querySelector<HTMLTextAreaElement>('[name="ioiInput"]')!, "1");
	setFieldValue(h.app.querySelector<HTMLTextAreaElement>('[name="ioiExpected"]')!, "2");
	clickButton(h.app, "Add sample");
	setFieldValue(h.app.querySelectorAll<HTMLTextAreaElement>('[name="ioiInput"]')[1]!, "3");
	setFieldValue(h.app.querySelectorAll<HTMLTextAreaElement>('[name="ioiExpected"]')[1]!, "6");
	const results = () => h.app.querySelector(".os-ioi-results")?.textContent ?? "";
	assert.match(h.app.textContent!, /not sandboxed/i);
	assert.ok(!h.calls.some(c => c.operation === "run-ioi-tests"));
	clickButton(h.app, "Run Sample");
	await waitFor(() => results().includes("1/2"), "sample results", 6000);
	assert.match(results(), /pass/i);
	assert.match(results(), /fail/i);
	assert.match(results(), /online judge/i);
	assert.match(results(), /\d+ ms/i);
	clickButton(h.app, "Run Local Tests");
	await waitFor(() => results().includes("1/1"), "local results", 6000);
	clickButton(h.app, "Run Stress");
	await waitFor(() => results().includes("0/1"), "stress counterexample", 6000);
	assert.match(results(), /Expected\s*9/);
	await h.mountStudio();
	switchSection(h.app, "attempt");
	await settleUi();
	const reopened = EditorView.findFromDOM(h.app)!;
	assert.equal(reopened.state.doc.toString(), code);
	assert.equal(h.app.querySelector<HTMLSelectElement>('[name="ioiLanguage"]')!.value, "python");
	assert.equal(h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!.value, "Check overflow.");
	assert.equal(h.app.querySelectorAll('[name="ioiInput"]').length, 2);
	assert.match(results(), /online judge/i);
	reopened.dispatch({ changes: { from: 0, to: code.length, insert: "setInterval(() => {}, 1000)" } });
	assert.match(results(), /stale/i);
	clickButton(h.app, "Run Sample");
	await waitFor(() => h.calls.filter(c => c.operation === "run-ioi-tests").length === 4, "run dispatched");
	clickButton(h.app, "Cancel run");
	await waitFor(() => h.app.textContent!.includes("Run cancelled"), "cancelled");
	assert.ok(h.calls.some(c => c.operation === "cancel-ioi-tests"));
	assert.equal(h.agents.sendCalls.length, 0);
	assert.equal(h.visionRequests.length, 0);
});
