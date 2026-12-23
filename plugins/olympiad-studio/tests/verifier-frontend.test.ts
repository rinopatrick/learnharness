import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { StudioState } from "../src/protocol.ts";
import {
	FakeClock,
	FakePluginAgentService,
	SECRET_MARKING_SCHEME,
	SECRET_REF_SOLUTION,
	cleanupDir,
	clickButton,
	createHintsUiHarness,
	extractAttemptIdFromPrompt,
	findButton,
	makeTempDir,
	setFieldValue,
	settleUi,
	switchSection,
	waitFor,
} from "./coach-ui-fixture.ts";

const proof = {
	score: 5,
	summary: "The argument is mostly complete.",
	alternativeStrategyAccepted: true,
	alternativeStrategyNote: "A direct argument is acceptable.",
	milestones: [
		{ id: "m1", title: "Setup", awardedPoints: 5, maxPoints: 7, status: "partial", evidence: "The setup is present." },
	],
	logicalGaps: [],
	suggestedErrorTags: ["proof_rigor_gap"],
};

async function waitForDialog(document: Document, title: string, timeoutMs = 5_000): Promise<HTMLElement> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const dialog = document.querySelector(`[role=dialog][aria-label="${title}"]`) as HTMLElement | null;
		if (dialog) return dialog;
		await new Promise((resolve) => setTimeout(resolve, 30));
	}
	throw new Error(`Timed out waiting for dialog ${title}`);
}

async function startConfirmCritique(t: TestContext) {
	const dataDirectory = makeTempDir();
	const clock = new FakeClock();
	const agentService = new FakePluginAgentService(async (turn) => {
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		await turn.callTool("read_learner_work", { attemptId });
		await turn.callTool("run_local_verification", {
			attemptId,
			runtime: "python",
			script: "process.stdout.write('ui-confirm-ok')",
			purpose: "UI confirm check",
		});
		return JSON.stringify(proof);
	});
	const h = await createHintsUiHarness({ dataDirectory, clock, agentService });
	t.after(async () => {
		await h.disposeAll();
		cleanupDir(dataDirectory);
	});
	const state = await h.callBackend<StudioState>("get-state");
	await h.callBackend("save-settings", {
		localVerifier: {
			enabled: true,
			approvalMode: "confirm",
			pythonExecutable: process.execPath,
		},
		expectedRevision: state.revisions.settings,
	});
	const topic = state.syllabi.IMO[0]!;
	await h.callBackend("create-task", {
		trackId: "IMO",
		tier: topic.tier,
		title: "Confirm dialog task",
		statement: "Prove the bound.",
		syllabusNodeIds: [topic.id],
		sourceKind: "curated_external",
		originFormat: "manual",
		spoilerVault: { referenceSolution: SECRET_REF_SOLUTION, markingScheme: SECRET_MARKING_SCHEME },
		expectedRevision: (await h.callBackend<StudioState>("get-state")).revisions.tasks,
	});
	await h.mountStudio();
	switchSection(h.app, "tasks");
	clickButton(h.app, "Start Solo Attempt");
	await settleUi();
	const scratchpad = h.app.querySelector<HTMLTextAreaElement>('[name="attemptScratchpad"]')!;
	setFieldValue(scratchpad, "A short proof sketch.");
	return h;
}

test("confirm approval dialog shows executable, command, and script, then Approve records the run", async (t) => {
	const h = await startConfirmCritique(t);
	clickButton(h.app, "Submit for critique");
	const dialog = await waitForDialog(h.document, "Approve local verification");
	assert.equal(dialog.querySelector(".os-verification-executable")?.textContent, process.execPath);
	assert.match(dialog.querySelector(".os-verification-command")?.textContent ?? "", /check\.py/);
	assert.equal(dialog.querySelector(".os-verification-script")?.textContent, "process.stdout.write('ui-confirm-ok')");
	assert.ok(findButton(dialog, "Approve"));
	assert.ok(findButton(dialog, "Deny"));
	assert.ok(findButton(dialog, "Cancel"));
	clickButton(dialog, "Approve");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "critique after approve", 5_000);
	assert.match(h.app.querySelector(".os-verification-list")?.textContent ?? "", /ui-confirm-ok/);
	assert.equal(h.calls.some((call) => call.operation === "approve-local-verification"), true);
});

test("confirm Deny records a denial and lets critique finish without a spawn", async (t) => {
	const h = await startConfirmCritique(t);
	clickButton(h.app, "Submit for critique");
	const dialog = await waitForDialog(h.document, "Approve local verification");
	clickButton(dialog, "Deny");
	await waitFor(() => !!h.app.querySelector(".os-critique"), "critique after deny", 5_000);
	assert.match(h.app.querySelector(".os-verification-list")?.textContent ?? "", /denied/i);
	assert.equal(h.calls.some((call) => call.operation === "deny-local-verification"), true);
});

test("confirm Cancel wires to the in-flight critique cancel path", async (t) => {
	const h = await startConfirmCritique(t);
	clickButton(h.app, "Submit for critique");
	const dialog = await waitForDialog(h.document, "Approve local verification");
	clickButton(dialog, "Cancel");
	await waitFor(
		() => h.calls.some((call) => call.operation === "cancel-attempt-critique"),
		"cancel-attempt-critique from confirm dialog",
		5_000,
	);
	await waitFor(() => /Critique cancelled/.test(h.app.textContent ?? ""), "critique cancelled", 5_000);
	const state = await h.callBackend<StudioState>("get-state");
	assert.equal(state.pendingLocalVerification, null);
	assert.equal(state.attempts[0]?.critique, undefined);
});
