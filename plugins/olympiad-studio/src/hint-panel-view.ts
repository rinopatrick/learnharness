import type { PluginFrontendContext } from "learnharness-plugin-api";
import { OBSERVATION_KIND_LABELS, type AttemptRecord } from "./attempts.ts";
import {
	HINT_LADDER,
	HINT_RUNG_SPECS,
	computeHintGateState,
	type AttemptHintRecord,
	type HintGateState,
	type HintRung,
} from "./hints.ts";
import { hintIcon } from "./icon.ts";
import type {
	CancelStagedHintOutput,
	RequestStagedHintOutput,
	StudioState,
} from "./protocol.ts";
import type { PublicTaskView, TaskSubpart } from "./tasks.ts";
import {
	createClientRequestId,
	el,
	errorMessage,
	formatCount,
	formatDurationMs,
	lifetime,
	mountButton,
	mountMarkdownBlock,
	wrapField,
	type ButtonController,
} from "./ui-helpers.ts";
import { startPendingVerificationWatch } from "./verification-approval-dialog.ts";

export interface HintPanelDeps {
	readonly ctx: PluginFrontendContext;
	readonly signal: AbortSignal;
	readonly readOnly: boolean;
	readonly initialAttempt: AttemptRecord;
	readonly initialTask: PublicTaskView;
	readonly getSnapshot: () => StudioState | null;
	readonly publish: (next: StudioState) => void;
	readonly flushBeforeRequest: () => Promise<void>;
	readonly focusObservationInput: () => void;
	readonly syncClockOffset: (serverNow: string | undefined) => void;
}

export interface HintPanelController {
	readonly element: HTMLElement;
	readonly pending: boolean;
	update(attempt: AttemptRecord, task: PublicTaskView): void;
}

const UNGROUNDED_PROVENANCE_TEXT =
	"Ungrounded (AI-derived) task: requesting H1 runs and commits a confidential AI-derived pre-solve first. Hints in this stream are AI-derived and do not modify Spoiler Lock.";
const PRIOR_PRESOLVE_PROVENANCE_TEXT =
	"Earlier hints in this attempt were grounded in an AI-derived pre-solve before a reference solution was attached.";

function findSubpartLabel(
	subparts: readonly TaskSubpart[],
	subpartId: string | undefined,
): string | null {
	if (!subpartId) return null;
	const found = subparts.find((part) => part.id === subpartId);
	return found ? found.label : subpartId;
}

function createHintSubpartSelect(subparts: readonly TaskSubpart[]): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = "hintSubpartId";
	select.setAttribute("aria-label", "Hint target sub-part");
	const wholeOption = el("option", undefined, "Whole task");
	wholeOption.value = "";
	wholeOption.selected = true;
	select.append(wholeOption);
	for (const part of subparts) {
		const option = el("option", undefined, part.label);
		option.value = part.id;
		select.append(option);
	}
	return select;
}

function hintsSignature(
	hints: readonly AttemptHintRecord[],
	subparts: readonly TaskSubpart[],
): string {
	const partsKey = subparts.map((part) => `${part.id}:${part.label}`).join("|");
	const hintsKey = hints
		.map((hint) => {
			const triggers = hint.triggeringObservations
				.map(
					(obs) =>
						`${obs.id}:${obs.kind}:${obs.subpartId ?? ""}:${obs.createdAt}:${obs.activeTimeMsAtLog}:${obs.text}`,
				)
				.join("\u001e");
			const warnings = hint.warnings ? hint.warnings.join("\u001e") : "";
			return [
				hint.id,
				hint.rung,
				hint.groundingSource,
				hint.deliveredAt,
				String(hint.activeTimeMsAtHint),
				hint.subpartId ?? "",
				hint.visionMode,
				hint.inspectedAttachmentIds.join(","),
				warnings,
				triggers,
				hint.text,
			].join("\u001f");
		})
		.join("\u001d");
	return `${partsKey}\u001c${hintsKey}`;
}

function gateAttributeValue(gate: HintGateState): "ready" | "locked" | "exhausted" | "closed" {
	switch (gate.status) {
		case "ready":
			return "ready";
		case "locked_needs_observation":
			return "locked";
		case "exhausted":
			return "exhausted";
		case "attempt_closed":
			return "closed";
	}
}

export function mountHintPanel(deps: HintPanelDeps): HintPanelController {
	const {
		ctx,
		signal,
		readOnly,
		initialAttempt,
		initialTask,
		getSnapshot,
		publish,
		flushBeforeRequest,
		focusObservationInput,
		syncClockOffset,
	} = deps;

	const section = el("section", "os-attempt-section os-hints-section");
	section.setAttribute("aria-label", "Staged hints");

	const header = el("div", "os-attempt-section-header");
	header.append(el("h4", "os-section-heading", "Staged Hints (H1-H4)"));
	const countPill = el("span", "os-pill os-hints-count", `0 / ${HINT_LADDER.length} used`);
	countPill.dataset.osHintsCount = "0";
	header.append(countPill);

	const provenanceBanner = el("p", "os-hint-provenance-banner", UNGROUNDED_PROVENANCE_TEXT);
	provenanceBanner.hidden = true;

	const ladderEl = el("ol", "os-hint-ladder");
	ladderEl.setAttribute("aria-label", "Staged hint progression");
	const rungItems = new Map<HintRung, HTMLLIElement>();
	for (const spec of HINT_LADDER) {
		const item = el("li", "os-hint-rung");
		item.dataset.osHintRung = spec.rung;
		item.dataset.rungState = "upcoming";
		item.title = spec.summary;
		item.append(
			el("span", "os-hint-rung-id", spec.rung),
			el("span", "os-hint-rung-label", spec.label),
		);
		rungItems.set(spec.rung, item);
		ladderEl.append(item);
	}

	section.append(header, provenanceBanner, ladderEl);

	let latestAttempt = initialAttempt;
	let latestTask = initialTask;
	let inFlight = false;
	let cancelRequested = false;
	let backendRequestDispatched = false;
	let lastErrorFromLock = false;

	const exhaustedNotice = el(
		"p",
		"os-muted os-hint-exhausted-note",
		"All 4 staged hints (H1-H4) have been dispensed for this attempt.",
	);
	exhaustedNotice.hidden = true;

	let controlsEl: HTMLElement | null = null;
	let gateStatusEl: HTMLElement | null = null;
	let subpartSelect: HTMLSelectElement | null = null;
	let requestBtn: ButtonController | null = null;
	let lastRequestBtnLabel = "";
	let jumpSlot: HTMLElement | null = null;
	let pendingBar: HTMLElement | null = null;
	let pendingTextEl: HTMLElement | null = null;
	let cancelBtn: ButtonController | null = null;
	let hintErrorEl: HTMLElement | null = null;

	const setHintError = (message: string, fromLock = false): void => {
		if (!hintErrorEl || signal.aborted) return;
		lastErrorFromLock = message.length > 0 && fromLock;
		hintErrorEl.textContent = message;
		if (message) {
			hintErrorEl.setAttribute("role", "alert");
		} else {
			hintErrorEl.removeAttribute("role");
		}
	};

	const setPendingUi = (active: boolean, statusText = ""): void => {
		if (!pendingBar || !pendingTextEl || signal.aborted) return;
		pendingBar.hidden = !active;
		pendingTextEl.textContent = active ? statusText : "";
		if (active) {
			pendingTextEl.setAttribute("role", "status");
		} else {
			pendingTextEl.removeAttribute("role");
		}
		if (subpartSelect) {
			subpartSelect.disabled = active;
		}
		if (jumpSlot && active) {
			jumpSlot.hidden = true;
		}
		cancelBtn?.update({ disabled: !active });
	};

	if (!readOnly) {
		controlsEl = el("div", "os-hint-controls");
		gateStatusEl = el("p", "os-hint-gate-status");
		gateStatusEl.dataset.osHintGateStatus = "";
		controlsEl.append(gateStatusEl);

		if (initialTask.subparts.length > 0) {
			const subpartRow = el("div", "os-hint-subpart-row");
			subpartSelect = createHintSubpartSelect(initialTask.subparts);
			wrapField(subpartRow, "Target sub-part (optional)", subpartSelect);
			controlsEl.append(subpartRow);
		}

		const actionsRow = el("div", "os-actions");
		lastRequestBtnLabel = "Request H1 hint";
		requestBtn = mountButton(
			ctx.ui,
			actionsRow,
			lastRequestBtnLabel,
			async () => {
				if (signal.aborted || inFlight) return;
				const gate = computeHintGateState(latestAttempt);
				if (gate.status !== "ready") {
					const message =
						gate.status === "locked_needs_observation"
							? gate.reason
							: "No further hints available for this attempt.";
					setHintError(message, gate.status === "locked_needs_observation");
					if (gate.status === "locked_needs_observation") {
						focusObservationInput();
					}
					return;
				}

				inFlight = true;
				cancelRequested = false;
				backendRequestDispatched = false;
				setHintError("");
				const statusLine =
					latestTask.spoilerLock.state === "none" && latestAttempt.hints.length === 0
						? "Running AI pre-solve and generating H1 hint..."
						: `Generating ${gate.nextRung} hint...`;
				setPendingUi(true, statusLine);

				try {
					await flushBeforeRequest();
					if (signal.aborted) return;
					if (cancelRequested) {
						setHintError("Staged hint request was cancelled.");
						return;
					}

					const latest = getSnapshot();
					if (!latest) {
						throw new Error("Olympiad Studio state is not loaded.");
					}
					const freshAttempt =
						latest.attempts.find((entry) => entry.id === latestAttempt.id) ?? latestAttempt;
					const freshGate = computeHintGateState(freshAttempt);
					if (freshGate.status !== "ready") {
						const reason =
							freshGate.status === "locked_needs_observation"
								? freshGate.reason
								: "No further hints available for this attempt.";
						throw new Error(reason);
					}

					const requestId = createClientRequestId("hint")
						.replace(/[^A-Za-z0-9_-]/g, "")
						.slice(0, 96);
					const selectedSubpartId =
						subpartSelect && subpartSelect.value ? subpartSelect.value : undefined;

					backendRequestDispatched = true;
					const stopWatch = startPendingVerificationWatch({
						ctx,
						signal,
						getSnapshot,
						publish,
						onCancel: async () => {
							cancelRequested = true;
							await ctx.call("cancel-staged-hint", { attemptId: latestAttempt.id });
						},
					});
					let result: RequestStagedHintOutput;
					try {
						result = await ctx.call<RequestStagedHintOutput>("request-staged-hint", {
							attemptId: freshAttempt.id,
							rung: freshGate.nextRung,
							...(selectedSubpartId ? { subpartId: selectedSubpartId } : {}),
							requestId,
							expectedRevision: latest.revisions.attempts,
						});
					} finally {
						stopWatch();
					}
					if (signal.aborted) return;
					syncClockOffset(result.serverNow);
					publish(result.state);
				} catch (cause) {
					if (!signal.aborted) {
						setHintError(cancelRequested ? "Staged hint request was cancelled." : errorMessage(cause));
					}
				} finally {
					inFlight = false;
					cancelRequested = false;
					backendRequestDispatched = false;
					if (!signal.aborted) {
						setPendingUi(false);
						syncControls(latestAttempt);
					}
				}
			},
			signal,
			{ variant: "default", icon: hintIcon },
		);

		jumpSlot = el("span", "os-hint-jump-slot");
		mountButton(
			ctx.ui,
			jumpSlot,
			"Jump to Observations log",
			() => {
				if (signal.aborted) return;
				focusObservationInput();
			},
			signal,
			{ variant: "outline" },
		);
		actionsRow.append(jumpSlot);
		controlsEl.append(actionsRow);

		pendingBar = el("div", "os-hint-pending");
		pendingBar.hidden = true;
		pendingTextEl = el("p", "os-hint-pending-text");
		const pendingActions = el("div", "os-actions");
		cancelBtn = mountButton(
			ctx.ui,
			pendingActions,
			"Cancel hint",
			async () => {
				if (!inFlight || signal.aborted) return;
				cancelRequested = true;
				if (pendingTextEl) {
					pendingTextEl.textContent = "Cancelling hint request...";
				}
				if (!backendRequestDispatched) {
					return;
				}
				try {
					await ctx.call<CancelStagedHintOutput>("cancel-staged-hint", {
						attemptId: latestAttempt.id,
					});
				} catch (cause) {
					if (!signal.aborted) {
						setHintError(errorMessage(cause));
					}
				}
			},
			signal,
			{ variant: "ghost", disabled: true },
		);
		pendingBar.append(pendingTextEl, pendingActions);
		controlsEl.append(pendingBar);

		hintErrorEl = el("p", "os-error");
		controlsEl.append(hintErrorEl);

		section.append(controlsEl, exhaustedNotice);
	}

	const hintListHost = el("div", "os-hint-list");
	section.append(hintListHost);

	let listScope = lifetime(signal);
	let lastHintsSig: string | null = null;

	const renderHintsList = (attempt: AttemptRecord, task: PublicTaskView): void => {
		const sig = hintsSignature(attempt.hints, task.subparts);
		if (sig === lastHintsSig) return;
		lastHintsSig = sig;

		listScope.abort();
		listScope = lifetime(signal);
		const listSignal = listScope.signal;
		hintListHost.replaceChildren();

		if (attempt.hints.length === 0) {
			hintListHost.append(
				el(
					"p",
					"os-muted",
					readOnly
						? "No staged hints were requested during this attempt."
						: "No staged hints requested yet. Log an observation or dead end above to unlock H1.",
				),
			);
			return;
		}

		for (const hint of attempt.hints) {
			const card = el("article", "os-hint-card");
			card.dataset.osHintId = hint.id;
			card.dataset.osHintRung = hint.rung;
			card.dataset.osHintGrounding = hint.groundingSource;

			const cardHeader = el("div", "os-hint-card-header");
			const pills = el("div", "os-hint-card-pills");
			pills.append(
				el("span", "os-pill os-pill-hint-rung", hint.rung),
				el("span", "os-hint-card-rung-label", HINT_RUNG_SPECS[hint.rung].label),
				el(
					"span",
					hint.groundingSource === "ai_presolve"
						? "os-pill os-pill-ungrounded"
						: hint.groundingSource === "generated_reference"
							? "os-pill os-pill-ai"
							: "os-pill os-pill-official",
					hint.groundingSource === "ai_presolve"
						? "AI-derived"
						: hint.groundingSource === "generated_reference"
							? "AI-generated reference"
							: "Official reference",
				),
			);

			const timestampPill = el("span", "os-pill os-hint-timestamp", hint.deliveredAt);
			timestampPill.dataset.osHintTimestamp = hint.deliveredAt;
			pills.append(
				timestampPill,
				el("span", "os-pill os-timer-pill", formatDurationMs(hint.activeTimeMsAtHint)),
			);

			const partLabel = findSubpartLabel(task.subparts, hint.subpartId);
			if (partLabel) {
				pills.append(el("span", "os-pill", partLabel));
			}

			if (hint.inspectedAttachmentIds.length > 0) {
				const visualBadge = el(
					"span",
					"os-pill os-pill-hint-visual",
					`Inspected ${hint.inspectedAttachmentIds.length} visual(s)`,
				);
				visualBadge.dataset.osHintVision = hint.visionMode;
				pills.append(visualBadge);
			} else if (hint.visionMode === "unavailable_fallback") {
				const fallbackBadge = el("span", "os-pill os-pill-hint-visual-fallback", "Vision fallback");
				fallbackBadge.dataset.osHintVision = hint.visionMode;
				pills.append(fallbackBadge);
			}

			cardHeader.append(pills);
			card.append(cardHeader);

			mountMarkdownBlock(ctx.ui, card, hint.text, listSignal, "os-markdown os-hint-body");

			if (hint.warnings && hint.warnings.length > 0) {
				const warningsBox = el("div", "os-hint-warnings");
				warningsBox.append(el("span", "os-label", "Coach notices"));
				const warningList = el("ul", "os-hint-warning-list");
				for (const warning of hint.warnings) {
					warningList.append(el("li", undefined, warning));
				}
				warningsBox.append(warningList);
				card.append(warningsBox);
			}

			const triggersBox = el("div", "os-hint-triggers");
			triggersBox.append(el("span", "os-hint-triggers-heading", "Triggering learner observations"));
			const triggerList = el("ul", "os-hint-trigger-list");
			for (const snap of hint.triggeringObservations) {
				const item = el("li", "os-hint-trigger-item");
				item.dataset.osTriggerObservationId = snap.id;
				const meta = el("div", "os-hint-trigger-meta");
				meta.append(
					el("span", `os-pill os-pill-obs-${snap.kind}`, OBSERVATION_KIND_LABELS[snap.kind]),
					el("span", "os-pill os-timer-pill", formatDurationMs(snap.activeTimeMsAtLog)),
					el("span", "os-muted os-hint-trigger-timestamp", snap.createdAt),
				);
				const snapPartLabel = findSubpartLabel(task.subparts, snap.subpartId);
				if (snapPartLabel) {
					meta.append(el("span", "os-pill", snapPartLabel));
				}
				item.append(meta, el("p", "os-hint-trigger-text", snap.text));
				triggerList.append(item);
			}
			triggersBox.append(triggerList);
			card.append(triggersBox);

			hintListHost.append(card);
		}
	};

	const syncControls = (attempt: AttemptRecord): void => {
		const gate = computeHintGateState(attempt);
		section.dataset.osHintGate = gateAttributeValue(gate);

		const deliveredSet = new Set<HintRung>(gate.deliveredRungs);
		for (const spec of HINT_LADDER) {
			const item = rungItems.get(spec.rung);
			if (!item) continue;
			let state: "delivered" | "next-ready" | "next-locked" | "upcoming" | "closed";
			if (deliveredSet.has(spec.rung)) {
				state = "delivered";
			} else if (readOnly || gate.status === "attempt_closed") {
				state = "closed";
			} else if (gate.status === "ready" && gate.nextRung === spec.rung) {
				state = "next-ready";
			} else if (gate.status === "locked_needs_observation" && gate.nextRung === spec.rung) {
				state = "next-locked";
			} else {
				state = "upcoming";
			}
			if (item.dataset.rungState !== state) {
				item.dataset.rungState = state;
			}
		}

		if (readOnly || !controlsEl || !gateStatusEl) return;

		if (gate.status === "exhausted") {
			controlsEl.hidden = true;
			exhaustedNotice.hidden = false;
			if (lastErrorFromLock) {
				setHintError("");
			}
			return;
		}
		if (gate.status === "attempt_closed") {
			controlsEl.hidden = true;
			exhaustedNotice.hidden = true;
			return;
		}

		controlsEl.hidden = false;
		exhaustedNotice.hidden = true;

		if (gate.status === "ready") {
			if (lastErrorFromLock) {
				setHintError("");
			}
			const spec = HINT_RUNG_SPECS[gate.nextRung];
			const nextStatus = `Ready for ${gate.nextRung} (${spec.label}) using ${formatCount(gate.triggeringObservations.length, "new observation", "new observations")}.`;
			if (gateStatusEl.textContent !== nextStatus) {
				gateStatusEl.textContent = nextStatus;
			}
			gateStatusEl.dataset.osHintGateStatus = "ready";
			if (jumpSlot) {
				jumpSlot.hidden = true;
			}
		} else {
			if (gateStatusEl.textContent !== gate.reason) {
				gateStatusEl.textContent = gate.reason;
			}
			gateStatusEl.dataset.osHintGateStatus = "locked";
			if (jumpSlot) {
				jumpSlot.hidden = inFlight;
			}
		}

		const nextBtnLabel = `Request ${gate.nextRung} hint`;
		if (requestBtn && nextBtnLabel !== lastRequestBtnLabel) {
			lastRequestBtnLabel = nextBtnLabel;
			requestBtn.update({ label: nextBtnLabel });
		}
	};

	const update = (attempt: AttemptRecord, task: PublicTaskView): void => {
		if (signal.aborted) return;
		latestAttempt = attempt;
		latestTask = task;

		const countText = `${attempt.hints.length} / ${HINT_LADDER.length} used`;
		if (countPill.textContent !== countText) {
			countPill.textContent = countText;
		}
		countPill.dataset.osHintsCount = String(attempt.hints.length);

		const needsPresolve = !readOnly && task.spoilerLock.state === "none";
		if (needsPresolve) {
			if (provenanceBanner.textContent !== UNGROUNDED_PROVENANCE_TEXT) {
				provenanceBanner.textContent = UNGROUNDED_PROVENANCE_TEXT;
			}
			provenanceBanner.hidden = false;
		} else if (task.spoilerLock.state !== "none" && attempt.hints.some((hint) => hint.groundingSource === "ai_presolve")) {
			if (provenanceBanner.textContent !== PRIOR_PRESOLVE_PROVENANCE_TEXT) {
				provenanceBanner.textContent = PRIOR_PRESOLVE_PROVENANCE_TEXT;
			}
			provenanceBanner.hidden = false;
		} else {
			provenanceBanner.hidden = true;
		}

		syncControls(attempt);
		renderHintsList(attempt, task);
	};

	update(initialAttempt, initialTask);

	return {
		element: section,
		get pending() {
			return inFlight;
		},
		update,
	};
}
