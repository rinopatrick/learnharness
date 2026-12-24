import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { PluginInferenceRequest, PluginTreeProps, PluginTreeRow } from "learnharness-plugin-api";
import type { StudioState } from "../src/protocol.ts";
import {
	FakeClock,
	cleanupDir,
	clickButton,
	createHintsUiHarness,
	findButton,
	makeTempDir,
	setFieldValue,
	settleUi,
	waitFor,
} from "./coach-ui-fixture.ts";

const TRACKS = ["IMO", "IPhO", "IOI", "IAIO"] as const;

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
			expectedPoints: ["HIDDEN_UI_PLACEMENT_KEY"],
			passRule: "Award pass when the learner answer is complete.",
		},
		graphPropositionIds: [],
	});
}

function getTreeRows(handles: Array<{ kind: string; disposed: boolean; props: unknown }>): PluginTreeRow[] {
	const treeHandle = handles.find((handle) => handle.kind === "tree" && !handle.disposed);
	assert.ok(treeHandle, "Expected an active mounted tree handle");
	const flatten = (rows: readonly PluginTreeRow[]): PluginTreeRow[] =>
		rows.flatMap((row) => [row, ...flatten(row.children ?? [])]);
	return flatten((treeHandle.props as PluginTreeProps).rows);
}

async function finishPlacement(
	document: Document,
	answer: string,
): Promise<void> {
	for (let step = 0; step < 6; step++) {
		const dialog = document.querySelector("[role=dialog]");
		assert.ok(dialog, "Diagnostic Placement dialog must stay open while checks remain");
		if ([...dialog.querySelectorAll("button")].some((btn) => btn.textContent?.trim() === "Start Recommended Task")) {
			return;
		}
		const field = dialog.querySelector('textarea[name="placementAnswer"]') as HTMLTextAreaElement | null;
		assert.ok(field, "Expected Diagnostic Placement answer field");
		const before = dialog.textContent ?? "";
		setFieldValue(field, answer);
		clickButton(dialog, "Submit answer");
		await waitFor(() => {
			const dialogs = [...document.querySelectorAll("[role=dialog]")];
			if (dialogs.length === 0) return false;
			return dialogs.some((next) => {
				const error = next.querySelector(".os-error")?.textContent?.trim();
				if (error) return true;
				if ([...next.querySelectorAll("button")].some((btn) => btn.textContent?.trim() === "Start Recommended Task")) {
					return true;
				}
				return (next.textContent ?? "") !== before && Boolean(next.querySelector('textarea[name="placementAnswer"]'));
			});
		}, "next Diagnostic Placement check or summary");
		const after = [...document.querySelectorAll("[role=dialog]")].at(-1);
		const error = after?.querySelector(".os-error")?.textContent?.trim();
		if (error) throw new Error(error);
		await settleUi();
	}
	throw new Error("Diagnostic Placement did not reach a summary");
}

describe("Diagnostic Placement frontend", () => {
	test("offers Diagnostic Placement on every Track and starts a T1 check from the branch picker", async () => {
		for (const trackId of TRACKS) {
			const dataDir = makeTempDir("olympiad-studio-placement-ui-");
			const h = await createHintsUiHarness({
				dataDirectory: dataDir,
				clock: new FakeClock(),
				completeResponder: placementCoachResponder,
			});
			try {
				await h.mountStudio();
				const segmentBtn = h.app.querySelector(`[data-segment-value="${trackId}"]`) as HTMLButtonElement | null;
				assert.ok(segmentBtn, `Track switcher must include ${trackId}`);
				segmentBtn.click();
				await settleUi();
				clickButton(h.app, "Diagnostic Placement");
				await settleUi();
				const picker = h.document.querySelector("[role=dialog]");
				assert.ok(picker);
				assert.equal(picker.getAttribute("aria-label"), "Diagnostic Placement");
				const firstTitle = (await h.callBackend<StudioState>("get-state")).syllabi[trackId][0]!.title;
				clickButton(picker, firstTitle);
				await waitFor(
					() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
					"first T1 Diagnostic Placement check",
				);
				const dialog = h.document.querySelector("[role=dialog]");
				assert.ok(dialog?.textContent?.includes("T1"));
				assert.equal(h.openedSessions.length, 0);
			} finally {
				await h.disposeAll();
				cleanupDir(dataDir);
			}
		}
	});

	test("persists placement on the Syllabus Tree, opens an editable Teach draft, and never auto-submits Teach", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-ui-");
		const h = await createHintsUiHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			completeResponder: placementCoachResponder,
		});
		try {
			await h.mountStudio();
			clickButton(h.app, "Diagnostic Placement");
			await settleUi();
			clickButton(h.document.querySelector("[role=dialog]")!, "Algebra");
			await waitFor(
				() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
				"T1 check",
			);
			await finishPlacement(h.document, "fail");
			const summary = h.document.querySelector("[role=dialog]");
			assert.ok(summary?.textContent?.includes("Placed Tier: T1"));
			assert.ok(summary?.textContent?.includes("Foundational gaps"));
			clickButton(summary!, "Start in Teach");
			await settleUi();
			assert.equal(h.drafts.length, 1);
			assert.equal(h.drafts[0]?.mode, "teach");
			assert.ok(h.drafts[0]?.text.includes("Algebra"));
			assert.equal(h.openedSessions.length, 0);
			assert.equal(
				h.calls.some((call) => call.operation === "start-attempt"),
				false,
			);

			clickButton(summary!, "Start Recommended Task");
			await settleUi();
			const importDialog = [...h.document.querySelectorAll("[role=dialog]")].find(
				(dialog) => dialog.getAttribute("aria-label") === "Import task",
			);
			assert.ok(importDialog, "Empty Task bank must open Import");
			const tierSelect = importDialog.querySelector('select[name="preferredTier"]') as HTMLSelectElement | null;
			assert.equal(tierSelect?.value, "T1");

			const state = await h.callBackend<StudioState>("get-state");
			assert.equal(state.placements.IMO["imo-alg"]?.tier, "T1");
			assert.equal(state.syllabi.IMO[0]?.tier, "T2");
			const algRow = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg");
			assert.equal(algRow?.cells?.tier, "T2");
			assert.equal(algRow?.cells?.placement, "T1");
			const childRow = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg-ineq");
			assert.equal(childRow?.cells?.tier, "T2");
			assert.equal(childRow?.cells?.placement, "T1 ↑");
			assert.equal(h.learningCalls.listSessions, 0);
			assert.equal(h.openedSessions.length, 0);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("recalibrates one inspector branch without wiping sibling placements or Attempt history", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-ui-");
		const h = await createHintsUiHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			completeResponder: placementCoachResponder,
		});
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			const created = await h.callBackend<{ state: StudioState; task: { id: string } }>("create-task", {
				trackId: "IMO",
				tier: "T1",
				title: "Algebra foundation",
				statement: "Warm up.",
				syllabusNodeIds: ["imo-alg"],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				expectedRevision: initial.revisions.tasks,
			});
			await h.callBackend("start-attempt", {
				taskId: created.task.id,
				expectedRevision: created.state.revisions.attempts,
			});
			let state = await h.callBackend<StudioState>("get-state");
			const priorAttempts = state.attempts.length;
			await h.callBackend("start-placement", {
				trackId: "IMO",
				branchNodeId: "imo-comb",
				expectedRevision: state.revisions.placement,
			});
			state = await h.callBackend<StudioState>("get-state");
			let run = state.activePlacementRuns.IMO;
			assert.ok(run);
			while (run) {
				const stepped = await h.callBackend<{ state: StudioState }>("submit-placement-answer", {
					runId: run.id,
					checkId: run.openCheck.id,
					answer: run.openCheck.probeTier === "T5" || run.openCheck.probeTier === "T4" ? "fail" : "pass",
					expectedRevision: state.revisions.placement,
				});
				state = stepped.state;
				run = state.activePlacementRuns.IMO;
			}
			assert.equal(state.placements.IMO["imo-comb"]?.tier, "T3");

			await h.mountStudio();
			clickButton(h.app, "Recalibrate this branch");
			await waitFor(
				() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
				"inspector Diagnostic Placement check",
			);
			await finishPlacement(h.document, "pass");
			const dialog = h.document.querySelector("[role=dialog]");
			assert.ok(dialog);
			clickButton(dialog, "Close");
			await settleUi();

			const after = await h.callBackend<StudioState>("get-state");
			assert.equal(after.placements.IMO["imo-alg"]?.tier, "T5");
			assert.equal(after.placements.IMO["imo-comb"]?.tier, "T3");
			assert.equal(after.attempts.length, priorAttempts);
			assert.equal(after.syllabi.IMO[0]?.tier, "T2");
			const combRow = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-comb");
			assert.equal(combRow?.cells?.placement, "T3");
			assert.equal(combRow?.cells?.tier, state.syllabi.IMO[1]?.tier);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("launches a matching T1/T2 Task and resumes an in-progress Attempt instead of starting another", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-ui-");
		const h = await createHintsUiHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			completeResponder: placementCoachResponder,
		});
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			const created = await h.callBackend<{ state: StudioState; task: { id: string } }>("create-task", {
				trackId: "IMO",
				tier: "T2",
				title: "Algebra bridge",
				statement: "Prove the inequality.",
				syllabusNodeIds: ["imo-alg"],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				expectedRevision: initial.revisions.tasks,
			});
			await h.mountStudio();
			clickButton(h.app, "Recalibrate this branch");
			await waitFor(
				() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
				"T1 check",
			);
			await finishPlacement(h.document, "pass");
			const summary = h.document.querySelector("[role=dialog]");
			assert.ok(summary);
			clickButton(summary, "Start Recommended Task");
			await waitFor(
				() => h.calls.some((call) => call.operation === "start-attempt"),
				"recommended Task launch",
			);
			await settleUi();
			const afterLaunch = await h.callBackend<StudioState>("get-state");
			assert.equal(afterLaunch.attempts.length, 1);
			assert.equal(afterLaunch.attempts[0]?.taskId, created.task.id);
			assert.equal(afterLaunch.attempts[0]?.status, "in_progress");

			clickButton(h.app, "Recalibrate this branch");
			await waitFor(
				() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
				"recalibrate after launch",
			);
			await finishPlacement(h.document, "pass");
			const secondSummary = h.document.querySelector("[role=dialog]");
			assert.ok(secondSummary);
			const startCallsBefore = h.calls.filter((call) => call.operation === "start-attempt").length;
			clickButton(secondSummary, "Start Recommended Task");
			await settleUi();
			const startCallsAfter = h.calls.filter((call) => call.operation === "start-attempt").length;
			assert.equal(startCallsAfter, startCallsBefore);
			const afterResume = await h.callBackend<StudioState>("get-state");
			assert.equal(afterResume.attempts.length, 1);
			assert.equal(h.openedSessions.length, 0);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("starts IOI Diagnostic Placement from the inspector as a textual check", async () => {
		const dataDir = makeTempDir("olympiad-studio-placement-ui-");
		const h = await createHintsUiHarness({
			dataDirectory: dataDir,
			clock: new FakeClock(),
			completeResponder: placementCoachResponder,
		});
		try {
			await h.mountStudio();
			(h.app.querySelector('[data-segment-value="IOI"]') as HTMLButtonElement).click();
			await settleUi();
			findButton(h.app, "Recalibrate this branch");
			clickButton(h.app, "Recalibrate this branch");
			await waitFor(
				() => Boolean(h.document.querySelector('textarea[name="placementAnswer"]')),
				"IOI textual Diagnostic Placement check",
			);
			const dialog = h.document.querySelector("[role=dialog]");
			assert.ok(dialog?.textContent?.includes("Diagnostic Placement check at T1"));
			assert.equal(dialog?.querySelector("input[type=file]"), null);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});
});
