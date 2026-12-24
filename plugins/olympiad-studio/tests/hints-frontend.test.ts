import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type {
	AddAttemptAttachmentOutput,
	CreateTaskOutput,
	StateMutationOutput,
	StudioState,
} from "../src/protocol.ts";
import { PRESOLVER_AGENT_PREFIX, SEARCH_COACH_AGENT_PREFIX } from "../src/search-coach.ts";
import {
	T0_ISO,
	PNG_RAW,
	PNG_DATA_URI,
	JPEG_RAW,
	JPEG_DATA_URI,
	SECRET_REF_SOLUTION,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_PROOF,
	buildFrontendBundle,
	FakeClock,
	makeTempDir,
	cleanupDir,
	FakePluginAgentService,
	flush,
	settleUi,
	waitFor,
	createHintsUiHarness,
	clickButton,
	setFieldValue,
	switchSection,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
	assertNoSecretsInDomOrRpc,
} from "./coach-ui-fixture.ts";

describe("Olympiad Studio Staged Hints (H1-H4) frontend UI", () => {
	test("keeps Solo Attempt zero-AI, rejects H1 and H2 via UI friction-gate validation without RPCs, steps H1-H4 cleanly, and persists full history across reload", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const observedScratchpads: string[] = [];

		const agentService = new FakePluginAgentService(async (turn) => {
			assert.ok(turn.definition.id.startsWith(`${SEARCH_COACH_AGENT_PREFIX}_`));
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			const workRes = await turn.callTool("read_learner_work", { attemptId });
			const workJson = JSON.parse(
				(workRes.content[0] as { type: "text"; text: string }).text,
			) as { requestedRung: string; scratchpad: string };
			observedScratchpads.push(workJson.scratchpad);
			return `Guided **${workJson.requestedRung}** hint: check $a^3 + b^3 \\ge ab(a+b)$ against your notes.`;
		});

		const deliveredTimestamps: Record<string, string> = {};
		const first = await createHintsUiHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "IMO Cyclic Inequality Hints Flow",
				statement: "For positive reals $a,b,c$ with $abc=1$, prove $\\sum \\frac{1}{a^3+b^3+1} \\le 1$.",
				subparts: [
					{ id: "part-a", label: "Part A", prompt: "Bound the denominator.", maxPoints: 3 },
					{ id: "part-b", label: "Part B", prompt: "Sum cyclically.", maxPoints: 4 },
				],
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: {
					referenceSolution: SECRET_REF_SOLUTION,
					markingScheme: SECRET_MARKING_SCHEME,
				},
				expectedRevision: initial.revisions.tasks,
			});

			await first.mountStudio();
			switchSection(first.app, "tasks");
			await settleUi();
			clickButton(first.app, "Start Solo Attempt");
			await settleUi();

			assert.equal(first.agents.registeredHistory.length, 0, "Solo Attempt must not register agents");
			assert.equal(first.catalogCalls.length, 0, "Solo Attempt must not call inference.catalog");
			assert.equal(first.visionRequests.length, 0, "Solo Attempt must not call inference.complete");

			const attemptSection = first.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			assert.ok(hintsSection);
			assert.equal(hintsSection.dataset.osHintGate, "locked");
			assert.equal(
				hintsSection.querySelector("[data-os-hints-count]")?.textContent?.trim(),
				"0 / 4 used",
			);
			assert.equal(
				(hintsSection.querySelector(".os-hint-provenance-banner") as HTMLElement).hidden,
				true,
				"Official task must hide AI-derived provenance banner",
			);
			assert.equal(
				hintsSection.querySelector('[data-os-hint-rung="H1"]')?.getAttribute("data-rung-state"),
				"next-locked",
			);

			const obsTextarea = attemptSection.querySelector(
				'textarea[name="observationText"]',
			) as HTMLTextAreaElement;
			let focusCalls = 0;
			obsTextarea.focus = () => {
				focusCalls += 1;
			};

			clickButton(hintsSection, "Request H1 hint");
			await settleUi();

			assert.equal(
				first.calls.filter((c) => c.operation === "request-staged-hint").length,
				0,
				"Locked UI validation must reject H1 without issuing request-staged-hint RPC",
			);
			assert.equal(first.agents.registeredHistory.length, 0);
			assert.equal(first.catalogCalls.length, 0);
			assert.equal(focusCalls, 1, "Locked H1 click must focus the Observations textarea");
			assert.match(
				hintsSection.querySelector('[role="alert"]')?.textContent ?? "",
				/Log at least one observation/i,
			);

			clickButton(hintsSection, "Jump to Observations log");
			await flush();
			assert.equal(focusCalls, 2);

			const dirtyScratchpad = "Unsaved dirty scratchpad: checked $a=b=c=1$ equality case.";
			setFieldValue(
				attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement,
				dirtyScratchpad,
			);

			clock.advanceMinutes(4);
			const obs1Text = "Equality holds at a = b = c = 1.";
			setFieldValue(obsTextarea, obs1Text);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clock.advanceMinutes(2);
			const obs2Text = "Direct Cauchy-Schwarz on denominators was too loose.";
			setFieldValue(
				attemptSection.querySelector('select[name="observationKind"]') as HTMLSelectElement,
				"dead_end",
			);
			setFieldValue(obsTextarea, obs2Text);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			assert.equal(hintsSection.dataset.osHintGate, "ready");
			assert.equal(
				hintsSection.querySelector('[data-os-hint-rung="H1"]')?.getAttribute("data-rung-state"),
				"next-ready",
			);
			assert.match(
				hintsSection.querySelector("[data-os-hint-gate-status]")?.textContent ?? "",
				/Ready for H1 \(Observational question\) using 2 new observations\./,
			);

			setFieldValue(
				hintsSection.querySelector('select[name="hintSubpartId"]') as HTMLSelectElement,
				"part-a",
			);
			clock.advanceMinutes(3);
			const h1Timestamp = clock.nowIso();

			clickButton(hintsSection, "Request H1 hint");
			await waitFor(
				() => hintsSection.querySelectorAll(".os-hint-card").length === 1,
				"H1 hint card rendered",
			);
			await settleUi();

			assert.equal(
				observedScratchpads[0],
				dirtyScratchpad,
				"flushBeforeRequest must persist dirty scratchpad before search coach reads learner work",
			);
			assert.ok(attemptSection.textContent?.includes("Hinting"));
			assert.ok(
				attemptSection.textContent?.includes(
					"Hinting active (1/4 staged hints used) — log a new observation or dead end before unlocking the next rung.",
				),
			);

			const h1Card = hintsSection.querySelector('[data-os-hint-rung="H1"].os-hint-card') as HTMLElement;
			assert.ok(h1Card);
			assert.equal(h1Card.dataset.osHintGrounding, "official_reference");
			assert.ok(h1Card.textContent?.includes("Official reference"));
			assert.ok(h1Card.textContent?.includes("Part A"));
			assert.equal(
				h1Card.querySelector("[data-os-hint-timestamp]")?.textContent?.trim(),
				h1Timestamp,
			);
			assert.ok(h1Card.textContent?.includes("00:09:00"));
			assert.ok(
				h1Card
					.querySelector(".os-hint-body [data-host-markdown]")
					?.textContent?.includes("Guided **H1** hint"),
			);
			assert.ok(h1Card.querySelector(".os-hint-triggers")?.textContent?.includes(obs1Text));
			assert.ok(h1Card.querySelector(".os-hint-triggers")?.textContent?.includes(obs2Text));

			const stateAfterH1 = await first.callBackend<StudioState>("get-state");
			assert.equal(stateAfterH1.tasks[0]?.spoilerLock.state, "locked");
			assert.equal(stateAfterH1.tasks[0]?.solutionViewedAt, null);
			assertNoSecretsInDomOrRpc(first.document, first.calls);

			assert.equal(hintsSection.dataset.osHintGate, "locked");
			assert.equal(
				hintsSection.querySelector('[data-os-hint-rung="H1"]')?.getAttribute("data-rung-state"),
				"delivered",
			);
			assert.equal(
				hintsSection.querySelector('[data-os-hint-rung="H2"]')?.getAttribute("data-rung-state"),
				"next-locked",
			);

			const hintRpcCountBeforeLockedH2 = first.calls.filter(
				(c) => c.operation === "request-staged-hint",
			).length;
			const agentSendsBeforeLockedH2 = first.agents.sendCalls.length;
			const focusBeforeLockedH2 = focusCalls;

			clickButton(hintsSection, "Request H2 hint");
			await settleUi();

			assert.equal(
				first.calls.filter((c) => c.operation === "request-staged-hint").length,
				hintRpcCountBeforeLockedH2,
				"Locked H2 click after pre-logged observations must be rejected by UI without RPC",
			);
			assert.equal(first.agents.sendCalls.length, agentSendsBeforeLockedH2);
			assert.equal(focusCalls, focusBeforeLockedH2 + 1);
			assert.match(
				hintsSection.querySelector('[role="alert"]')?.textContent ?? "",
				/after H1 before requesting H2/i,
			);

			const rungObsTexts: Record<"H2" | "H3" | "H4", string> = {
				H2: "Factoring a^3 + b^3 = (a+b)(a^2 - ab + b^2) looks promising.",
				H3: "Inequality a^2 - ab + b^2 >= ab yields denominator >= ab(a+b) + abc.",
				H4: "Summing c/(a+b+c) over cyclic permutations closes the bound to 1.",
			};
			deliveredTimestamps.H1 = h1Timestamp;

			for (const rung of ["H2", "H3", "H4"] as const) {
				clock.advanceMinutes(3);
				setFieldValue(
					attemptSection.querySelector('select[name="observationKind"]') as HTMLSelectElement,
					rung === "H3" ? "hypothesis" : "sub_result",
				);
				setFieldValue(obsTextarea, rungObsTexts[rung]);
				clickButton(attemptSection, "Log entry");
				await settleUi();

				assert.equal(hintsSection.dataset.osHintGate, "ready");
				clock.advanceMinutes(2);
				deliveredTimestamps[rung] = clock.nowIso();

				const expectedCards = Number(rung.slice(1));
				clickButton(hintsSection, `Request ${rung} hint`);
				await waitFor(
					() => hintsSection.querySelectorAll(".os-hint-card").length === expectedCards,
					`${rung} hint card rendered`,
				);
				await settleUi();
			}

			assert.equal(
				hintsSection.querySelector("[data-os-hints-count]")?.textContent?.trim(),
				"4 / 4 used",
			);
			assert.equal(hintsSection.dataset.osHintGate, "exhausted");
			assert.equal((hintsSection.querySelector(".os-hint-controls") as HTMLElement).hidden, true);
			const exhaustedSoloBanner = attemptSection.querySelector(".os-solo-banner") as HTMLElement;
			assert.equal(exhaustedSoloBanner.hidden, false);
			assert.equal(
				exhaustedSoloBanner.textContent?.trim(),
				"All 4 staged hints (H1-H4) have been dispensed for this attempt.",
			);
			for (const rung of ["H1", "H2", "H3", "H4"]) {
				assert.equal(
					hintsSection.querySelector(`[data-os-hint-rung="${rung}"]`)?.getAttribute("data-rung-state"),
					"delivered",
				);
			}
			assertNoSecretsInDomOrRpc(first.document, first.calls);
		} finally {
			await first.disposeAll();
		}

		const second = await createHintsUiHarness({ dataDirectory: dataDir, clock });
		try {
			await second.mountStudio();
			switchSection(second.app, "attempt");
			await settleUi();

			const attemptSection = second.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			assert.equal(
				hintsSection.querySelector("[data-os-hints-count]")?.textContent?.trim(),
				"4 / 4 used",
			);
			const cards = [...hintsSection.querySelectorAll<HTMLElement>(".os-hint-card")];
			assert.equal(cards.length, 4);
			assert.deepEqual(
				cards.map((c) => c.dataset.osHintRung),
				["H1", "H2", "H3", "H4"],
			);
			for (const card of cards) {
				const rung = card.dataset.osHintRung ?? "";
				assert.equal(
					card.querySelector("[data-os-hint-timestamp]")?.textContent?.trim(),
					deliveredTimestamps[rung],
					`Reloaded ${rung} timestamp must match delivered timestamp exactly`,
				);
				assert.ok((card.querySelector(".os-hint-body [data-host-markdown]")?.textContent ?? "").length > 0);
			}
			assert.ok(cards[0]?.textContent?.includes("Equality holds at a = b = c = 1."));
			assert.ok(cards[0]?.textContent?.includes("Direct Cauchy-Schwarz on denominators was too loose."));
			assert.ok(cards[1]?.textContent?.includes("Factoring a^3 + b^3 = (a+b)(a^2 - ab + b^2) looks promising."));
			assert.ok(cards[2]?.textContent?.includes("Inequality a^2 - ab + b^2 >= ab yields denominator >= ab(a+b) + abc."));
			assert.ok(cards[3]?.textContent?.includes("Summing c/(a+b+c) over cyclic permutations closes the bound to 1."));

			clickButton(attemptSection, "Complete attempt...");
			await settleUi();
			const dialog = second.document.querySelector("[role=dialog]") as HTMLElement;
			setFieldValue(dialog.querySelector('select[name="completionOutcome"]') as HTMLSelectElement, "solved");
			clickButton(dialog, "Complete attempt");
			await settleUi();

			assert.equal(
				(attemptSection.querySelector(".os-solo-banner") as HTMLElement).hidden,
				true,
				"Completed attempt must hide soloBanner",
			);
			assert.ok(attemptSection.textContent?.includes("Hints used: 4"));
			assert.equal(attemptSection.querySelectorAll(".os-hint-card").length, 4);
			assert.equal(attemptSection.querySelector(".os-hint-controls"), null);
			assertNoSecretsInDomOrRpc(second.document, second.calls);
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("shows AI-derived provenance banner for Ungrounded tasks, runs mandatory pre-solve before H1, marks hints AI-derived, and never touches Spoiler Lock", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		let presolveCalls = 0;
		let presolveEntered!: () => void;
		const presolveStarted = new Promise<void>((resolve) => {
			presolveEntered = resolve;
		});
		let releasePresolve!: () => void;

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				presolveCalls += 1;
				presolveEntered();
				await new Promise<void>((resolve) => {
					releasePresolve = resolve;
				});
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_for_presolve", { taskId });
				return [
					"Confidence: high",
					"Caveats:",
					"- Verified symbolically without official marking scheme.",
					"",
					"### Worked Proof",
					SECRET_PRESOLVE_PROOF,
				].join("\n");
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			return "Notice how $4p_1\\cdots p_k - 1 \\equiv 3 \\pmod 4$ behaves under prime factorization.";
		});

		const h = await createHintsUiHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Primes 3 mod 4 (Ungrounded)",
				statement: "Prove infinitely many primes satisfy $p \\equiv 3 \\pmod 4$.",
				sourceKind: "curated_external",
				originFormat: "manual",
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			const banner = hintsSection.querySelector(".os-hint-provenance-banner") as HTMLElement;
			assert.equal(banner.hidden, false);
			assert.match(banner.textContent ?? "", /Ungrounded \(AI-derived\) task/i);
			assert.match(banner.textContent ?? "", /confidential AI-derived pre-solve/i);

			setFieldValue(
				attemptSection.querySelector('textarea[name="observationText"]') as HTMLTextAreaElement,
				"Product of primes congruent to 1 mod 4 stays 1 mod 4.",
			);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clickButton(hintsSection, "Request H1 hint");
			await presolveStarted;
			await settleUi();

			assert.match(
				hintsSection.querySelector('.os-hint-pending [role="status"]')?.textContent ?? "",
				/Running AI pre-solve and generating H1 hint/i,
			);
			releasePresolve();

			await waitFor(
				() => hintsSection.querySelectorAll(".os-hint-card").length === 1,
				"AI-derived H1 hint card rendered",
			);
			await settleUi();

			assert.equal(presolveCalls, 1);
			const card = hintsSection.querySelector(".os-hint-card") as HTMLElement;
			assert.equal(card.dataset.osHintGrounding, "ai_presolve");
			assert.ok(card.textContent?.includes("AI-derived"));
			assert.ok(
				card
					.querySelector(".os-hint-body [data-host-markdown]")
					?.textContent?.includes("4p_1\\cdots p_k - 1"),
			);

			const latestState = await h.callBackend<StudioState>("get-state");
			assert.equal(latestState.tasks[0]?.provenance, "ungrounded");
			assert.equal(latestState.tasks[0]?.spoilerLock.state, "none");
			assert.equal(latestState.tasks[0]?.solutionViewedAt, null);
			assertNoSecretsInDomOrRpc(h.document, h.calls);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("delivers attached handwritten photo & diagram through both native image tool blocks and vision slot override with visual badge and zero blob: URLs", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const nativeImageBlocksSeen: Array<{ data: string; mimeType: string }> = [];

		const agentService = new FakePluginAgentService(async (turn) => {
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			const workRes = await turn.callTool("read_learner_work", { attemptId });
			const workJson = JSON.parse(
				(workRes.content[0] as { type: "text"; text: string }).text,
			) as { requestedRung: string };
			const visRes = await turn.callTool("inspect_visual_attachments", { attemptId });
			for (const block of visRes.content) {
				if (block.type === "image") {
					nativeImageBlocksSeen.push({ data: block.data, mimeType: block.mimeType });
				}
			}
			return `Visual-grounded ${workJson.requestedRung} hint using your handwritten sketch.`;
		});

		const h = await createHintsUiHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "Prism Optics Visual Hint Test",
				statement: "Trace the refracted ray through the glass prism.",
				diagrams: [
					{
						id: "diag-prism",
						src: PNG_DATA_URI,
						mimeType: "image/png",
						caption: "Prism geometry figure",
					},
				],
				sourceKind: "curated_external",
				originFormat: "pdf",
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const stateAfterStart = await h.callBackend<StudioState>("get-state");
			const attemptId = stateAfterStart.attempts[0]!.id;
			await h.callBackend<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId,
				kind: "photo",
				src: JPEG_DATA_URI,
				mimeType: "image/jpeg",
				caption: "Handwritten Snell's law sketch",
				expectedRevision: stateAfterStart.revisions.attempts,
			});
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			const obsTextarea = attemptSection.querySelector(
				'textarea[name="observationText"]',
			) as HTMLTextAreaElement;

			setFieldValue(obsTextarea, "Wrote Snell's law at the entry face in my uploaded photo.");
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clickButton(hintsSection, "Request H1 hint");
			await waitFor(
				() => hintsSection.querySelectorAll(".os-hint-card").length === 1,
				"H1 visual hint rendered",
			);
			await settleUi();

			assert.equal(nativeImageBlocksSeen.length, 2);
			assert.equal(nativeImageBlocksSeen[0]?.data, PNG_RAW);
			assert.equal(nativeImageBlocksSeen[1]?.data, JPEG_RAW);
			assert.equal(h.visionRequests.length, 0);

			const h1Card = hintsSection.querySelector('[data-os-hint-rung="H1"].os-hint-card') as HTMLElement;
			const h1VisualBadge = h1Card.querySelector("[data-os-hint-vision]") as HTMLElement;
			assert.ok(h1VisualBadge);
			assert.equal(h1VisualBadge.dataset.osHintVision, "native_tool_images");
			assert.equal(h1VisualBadge.textContent?.trim(), "Inspected 2 visual(s)");

			const beforeVisionOverride = await h.callBackend<StudioState>("get-state");
			await h.callBackend<StateMutationOutput>("save-settings", {
				modelOverrides: {
					vision: { provider: "openai", id: "gpt-4.1-vision" },
				},
				expectedRevision: beforeVisionOverride.revisions.settings,
			});
			await settleUi();

			setFieldValue(obsTextarea, "Checking symmetric internal ray path for minimum deviation.");
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clickButton(hintsSection, "Request H2 hint");
			await waitFor(
				() => hintsSection.querySelectorAll(".os-hint-card").length === 2,
				"H2 vision-slot hint rendered",
			);
			await settleUi();

			assert.equal(h.visionRequests.length, 1);
			assert.deepEqual(h.visionRequests[0]?.model, {
				provider: "openai",
				id: "gpt-4.1-vision",
			});
			const h2Card = hintsSection.querySelector('[data-os-hint-rung="H2"].os-hint-card') as HTMLElement;
			const h2VisualBadge = h2Card.querySelector("[data-os-hint-vision]") as HTMLElement;
			assert.ok(h2VisualBadge);
			assert.equal(h2VisualBadge.dataset.osHintVision, "vision_slot_summary");
			assert.equal(h2VisualBadge.textContent?.trim(), "Inspected 2 visual(s)");

			assert.equal(h.document.documentElement.outerHTML.includes("blob:"), false);
			assert.equal(h.createObjectUrlCalls, 0);
			const bundle = buildFrontendBundle();
			assert.equal(bundle.includes("blob:"), false);
			assert.equal(bundle.includes("createObjectURL"), false);
			assertNoSecretsInDomOrRpc(h.document, h.calls);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("preserves dirty scratchpad edits across live hint updates, cancels in-flight hint cleanly, avoids Markdown churn on unchanged syncs, and disposes every widget handle on disable", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		let firstTurnEntered!: () => void;
		const firstTurnReady = new Promise<void>((resolve) => {
			firstTurnEntered = resolve;
		});

		const agentService = new FakePluginAgentService(async (turn) => {
			firstTurnEntered();
			await new Promise<void>((_resolve, reject) => {
				turn.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
					once: true,
				});
			});
			return "Should never resolve";
		});

		const h = await createHintsUiHarness({ dataDirectory: dataDir, clock, agentService });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Cancel & Dirty Draft Preservation Task",
				statement: "Prove $n^3 - n$ is divisible by $6$.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			const scratchpad = attemptSection.querySelector(
				'textarea[name="attemptScratchpad"]',
			) as HTMLTextAreaElement;
			const obsTextarea = attemptSection.querySelector(
				'textarea[name="observationText"]',
			) as HTMLTextAreaElement;

			setFieldValue(obsTextarea, "Factor n^3 - n = (n-1)n(n+1).");
			clickButton(attemptSection, "Log entry");
			await settleUi();

			const diskBeforeCancel = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");

			clickButton(hintsSection, "Request H1 hint");
			await firstTurnReady;
			await settleUi();

			const pendingBar = hintsSection.querySelector(".os-hint-pending") as HTMLElement;
			assert.equal(pendingBar.hidden, false);
			assert.match(
				pendingBar.querySelector('[role="status"]')?.textContent ?? "",
				/Generating H1 hint/i,
			);

			clickButton(pendingBar, "Cancel hint");
			await waitFor(() => pendingBar.hidden, "pending bar hidden after cancel");
			await settleUi();

			assert.ok(h.agents.abortedSessionIds.length >= 1);
			assert.match(
				hintsSection.querySelector('[role="alert"]')?.textContent ?? "",
				/cancelled|abort|interrupted/i,
			);
			assert.equal(hintsSection.querySelectorAll(".os-hint-card").length, 0);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeCancel);

			let releaseSecondTurn!: () => void;
			let secondTurnEntered!: () => void;
			const secondTurnReady = new Promise<void>((resolve) => {
				secondTurnEntered = resolve;
			});
			agentService.setTurnHandler(async (turn) => {
				const attemptId = extractAttemptIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_grounding", { attemptId });
				await turn.callTool("read_learner_work", { attemptId });
				secondTurnEntered();
				await new Promise<void>((resolve) => {
					releaseSecondTurn = resolve;
				});
				return "Consider divisibility of three consecutive integers by $2$ and $3$.";
			});

			clickButton(hintsSection, "Request H1 hint");
			await secondTurnReady;
			await settleUi();

			const liveUnsavedText = "Mid-flight scratchpad note typed while coach is thinking.";
			setFieldValue(scratchpad, liveUnsavedText);

			releaseSecondTurn();
			await waitFor(
				() => hintsSection.querySelectorAll(".os-hint-card").length === 1,
				"recovered H1 hint card rendered",
			);
			await settleUi();

			assert.equal(
				scratchpad.value,
				liveUnsavedText,
				"Live hint delivery must not clobber dirty unsaved scratchpad edits.",
			);

			const mdMountsBeforeResync = h.markdownMountCalls;
			const mdUpdatesBeforeResync = h.markdownUpdateCalls;
			h.triggerResync();
			await settleUi();
			assert.equal(
				h.markdownMountCalls,
				mdMountsBeforeResync,
				"Unchanged resync must not re-mount hint Markdown widgets",
			);
			assert.equal(
				h.markdownUpdateCalls,
				mdUpdatesBeforeResync,
				"Unchanged resync must not re-update unchanged Markdown widgets",
			);

			assert.ok(h.handles.some((item) => item.kind === "markdown" && !item.disposed));
			await h.disposeAll();

			assert.equal(h.registeredViews.size, 0);
			assert.equal(h.registeredActions.size, 0);
			assert.equal(h.placedActions.size, 0);
			assert.equal(h.notificationListeners.size, 0);
			assert.equal(h.resyncListeners.size, 0);
			assert.equal(h.appEventListeners.size, 0);
			assert.equal(
				h.handles.every((item) => item.disposed),
				true,
				"Every mounted UI widget handle must be disposed on unmount/disable",
			);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("hides pre-solve banner for ai_generated tasks with spoilerVault, updates banner copy when an ungrounded task attaches an official vault, and cancels cleanly during flushBeforeRequest()", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		let holdDraftSave = false;
		let draftSaveEntered!: () => void;
		let releaseDraftSave!: () => void;

		const agentService = new FakePluginAgentService(async (turn) => {
			if (turn.definition.id.startsWith(`${PRESOLVER_AGENT_PREFIX}_`)) {
				const taskId = extractTaskIdFromPrompt(turn.prompt);
				await turn.callTool("read_task_for_presolve", { taskId });
				return `Confidence: high\n\n${SECRET_PRESOLVE_PROOF}`;
			}
			const attemptId = extractAttemptIdFromPrompt(turn.prompt);
			await turn.callTool("read_task_grounding", { attemptId });
			await turn.callTool("read_learner_work", { attemptId });
			return "Grounded hint response.";
		});

		const h = await createHintsUiHarness({
			dataDirectory: dataDir,
			clock,
			agentService,
			onBeforeCall: async (operation) => {
				if (operation === "save-attempt-draft" && holdDraftSave) {
					draftSaveEntered();
					await new Promise<void>((resolve) => {
						releaseDraftSave = resolve;
					});
				}
			},
		});

		try {
			const s0 = await h.callBackend<StudioState>("get-state");
			const aiVaultTask = await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T2",
				title: "AI Generated Task With Reference Vault",
				statement: "Compute $\\sum_{k=1}^{10} k^2$.",
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: s0.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			const hintsSection = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			const aiBanner = hintsSection.querySelector(".os-hint-provenance-banner") as HTMLElement;
			assert.equal(
				aiBanner.hidden,
				true,
				"ai_generated task WITH spoilerVault must hide ungrounded pre-solve banner",
			);

			setFieldValue(
				attemptSection.querySelector('textarea[name="observationText"]') as HTMLTextAreaElement,
				"Testing small n=1,2,3 values.",
			);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			setFieldValue(
				attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement,
				"Dirty scratchpad to trigger flushBeforeRequest().",
			);

			const draftFlushReady = new Promise<void>((resolve) => {
				draftSaveEntered = resolve;
			});
			holdDraftSave = true;

			clickButton(hintsSection, "Request H1 hint");
			await draftFlushReady;
			await settleUi();

			const pendingBar = hintsSection.querySelector(".os-hint-pending") as HTMLElement;
			assert.equal(pendingBar.hidden, false);
			assert.equal(
				pendingBar.querySelector('[role="status"]')?.textContent?.trim(),
				"Generating H1 hint...",
				"ai_generated task with spoilerVault must not display pre-solve pending copy",
			);

			clickButton(pendingBar, "Cancel hint");
			await flush();
			holdDraftSave = false;
			releaseDraftSave();

			await waitFor(() => pendingBar.hidden, "pending bar hidden after flush-time cancel");
			await settleUi();

			assert.equal(
				h.calls.filter((c) => c.operation === "request-staged-hint").length,
				0,
				"Cancelling during flushBeforeRequest() must NOT dispatch request-staged-hint",
			);
			assert.match(
				hintsSection.querySelector('[role="alert"]')?.textContent ?? "",
				/Staged hint request was cancelled/i,
			);

			const beforeUngrounded = await h.callBackend<StudioState>("get-state");
			const ungroundedTask = await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Upgradable Ungrounded Task",
				statement: "Prove $n(n+1)(2n+1)$ is divisible by $6$.",
				sourceKind: "curated_external",
				originFormat: "manual",
				expectedRevision: beforeUngrounded.revisions.tasks,
			});

			const startedUngrounded = await h.callBackend<{ attempt: { id: string }; state: StudioState }>(
				"start-attempt",
				{
					taskId: ungroundedTask.task.id,
					expectedRevision: ungroundedTask.state.revisions.attempts,
				},
			);
			h.triggerResync();
			await settleUi();

			const switcher = attemptSection.querySelector(
				'select[name="attemptSwitcher"]',
			) as HTMLSelectElement;
			assert.ok(switcher);
			setFieldValue(switcher, startedUngrounded.attempt.id);
			await settleUi();

			const ungroundedHints = attemptSection.querySelector(".os-hints-section") as HTMLElement;
			const ungroundedBanner = ungroundedHints.querySelector(".os-hint-provenance-banner") as HTMLElement;
			assert.equal(ungroundedBanner.hidden, false);
			assert.match(ungroundedBanner.textContent ?? "", /Ungrounded \(AI-derived\) task/i);

			setFieldValue(
				attemptSection.querySelector('textarea[name="observationText"]') as HTMLTextAreaElement,
				"Check divisibility by 2 and 3 separately.",
			);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clickButton(ungroundedHints, "Request H1 hint");
			await waitFor(
				() => ungroundedHints.querySelectorAll(".os-hint-card").length === 1,
				"ungrounded H1 delivered",
			);
			await settleUi();

			const stateBeforeAttach = await h.callBackend<StudioState>("get-state");
			await h.callBackend("update-task", {
				taskId: ungroundedTask.task.id,
				spoilerVault: { referenceSolution: SECRET_REF_SOLUTION },
				expectedRevision: stateBeforeAttach.revisions.tasks,
			});
			h.triggerResync();
			await settleUi();

			assert.equal(ungroundedBanner.hidden, false);
			assert.equal(
				ungroundedBanner.textContent?.trim(),
				"Earlier hints in this attempt were grounded in an AI-derived pre-solve before a reference solution was attached.",
			);
			assert.ok(aiVaultTask.task.id.length > 0);
			assertNoSecretsInDomOrRpc(h.document, h.calls);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});
});
