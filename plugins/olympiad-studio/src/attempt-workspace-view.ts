import type {
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginMarkdownProps,
	PluginSelectProps,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	OBSERVATION_KINDS,
	OBSERVATION_KIND_LABELS,
	computeTimerSnapshot,
	isObservationKind,
	type AttemptAttachment,
	type AttemptObservation,
	type AttemptRecord,
	type ObservationKind,
	type SubpartAnswerPatch,
} from "./attempts.ts";
import { isCritiqueTrackId } from "./critique.ts";
import { contestAllocationMs, contestDeadlineMs, contestMembers } from "./contest.ts";
import { mountContestReview } from "./contest-workspace-view.ts";
import { mountCritiqueReview } from "./critique-postmortem-view.ts";
import type { TrackId } from "./domain.ts";
import { HINT_LADDER } from "./hints.ts";
import { mountHintPanel } from "./hint-panel-view.ts";
import { checkIcon, pauseIcon, penIcon, playIcon, uploadIcon } from "./icon.ts";
import { mountIaioWorkspace, type IaioFields } from "./iaio-workspace-view.ts";
import type { IoiDraft } from "./ioi.ts";
import { mountIoiWorkspace } from "./ioi-workspace-view.ts";
import { ALLOWED_DIAGRAM_MIME_TYPES, isValidCspImageSrc } from "./media.ts";
import type {
	AddAttemptAttachmentOutput,
	AddAttemptObservationOutput,
	AttemptMutationOutput,
	CompleteAttemptOutput,
	ContestOutput,
	StudioState,
	SubmitAttemptCritiqueOutput,
} from "./protocol.ts";
import { openSketchPadDialog } from "./sketch-pad.ts";
import { startPendingVerificationWatch } from "./verification-approval-dialog.ts";
import { TASK_PROVENANCE_LABELS, type PublicTaskView, type TaskSubpart } from "./tasks.ts";
import {
	createClientRequestId,
	el,
	errorMessage,
	formatDurationMs,
	lifetime,
	mountButton,
	mountMarkdownBlock,
	openStudioDialog,
	readImageFileAsDataUrl,
	setSelectValue,
	widget,
	wrapField,
	type ButtonController,
} from "./ui-helpers.ts";

export interface AttemptWorkspaceDeps {
	ctx: PluginFrontendContext;
	getSnapshot: () => StudioState | null;
	publish: (next: StudioState) => void;
	signal: AbortSignal;
	onBrowseTasks: () => void;
}

export interface AttemptWorkspaceController {
	readonly element: HTMLElement;
	update(state: StudioState): void;
	openAttempt(attemptId: string): void;
	flushDirtyDrafts(rethrow?: boolean): Promise<void>;
	setVisible(visible: boolean): void;
}

interface ScratchpadDraft {
	value: string;
	dirty: boolean;
	localRev: number;
}

interface SubpartDraft {
	derivation: string;
	finalAnswer: string;
	units: string;
	dirty: boolean;
	localRev: number;
}

interface ContestWorkspaceDraft {
	partId?: string;
	scratchpadMode?: "split" | "write" | "preview";
	observation?: { kind: string; text: string; subpartId?: string };
	attachment?: { caption: string; subpartId?: string };
	iaio?: IaioFields;
}

interface ActiveShellHandles {
	readonly attemptId: string;
	readonly taskId: string;
	readonly readOnly: boolean;
	readonly status: AttemptRecord["status"];
	readonly hasCritique: boolean;
	readonly subpartsKey: string;
	readonly scope: AbortController;
	readonly setDraftStatus: (text: string) => void;
	readonly sync: (attempt: AttemptRecord, task: PublicTaskView) => void;
	readonly updateTimer: (attempt: AttemptRecord) => void;
}

const AUTOSAVE_DEBOUNCE_MS = 1000;
const TIMER_TICK_MS = 1000;
const PHOTO_ACCEPT = ALLOWED_DIAGRAM_MIME_TYPES.join(",");

function mediaHeadingForTrack(trackId: TrackId): string {
	switch (trackId) {
		case "IMO":
			return "Handwritten proof & geometry sketches";
		case "IPhO":
			return "Derivations, diagrams & sketches";
		default:
			return "Images & sketches";
	}
}

function formatAttemptStageBadge(attempt: AttemptRecord): string {
	if (attempt.contest?.status === "active") return "Mock Contest";
	if (attempt.contest?.status === "aborted") return "Contest aborted";
	if (attempt.status === "in_progress") {
		switch (attempt.stage) {
			case "solo":
				return "Solo Attempt";
			case "hinting":
				return "Hinting";
			case "critique":
				return "Critique";
			case "postmortem":
				return "Post-mortem";
		}
	}
	if (attempt.status === "completed") {
		return attempt.outcome === "solved" ? "Completed · Solved" : "Completed · Partial";
	}
	return "Abandoned";
}

function formatAttemptProvenanceBadge(attempt: AttemptRecord): string {
	return attempt.provenance === "blind_solo" ? "Blind solo" : "Re-attempt (after solution)";
}

function formatAttemptOutcomeLabel(outcome: AttemptRecord["outcome"]): string {
	switch (outcome) {
		case "in_progress":
			return "In progress";
		case "solved":
			return "Solved";
		case "partial":
			return "Partial";
		case "abandoned":
			return "Abandoned";
	}
}

function subpartSignature(subparts: readonly TaskSubpart[]): string {
	return subparts.map((part) => `${part.id}:${part.label}:${part.maxPoints ?? ""}`).join("|");
}

function observationsSignature(observations: readonly AttemptObservation[]): string {
	return observations
		.map((obs) => `${obs.id}:${obs.kind}:${obs.subpartId ?? ""}:${obs.activeTimeMsAtLog}:${obs.text}`)
		.join("\u001f");
}

function attachmentsSignature(attachments: readonly AttemptAttachment[]): string {
	return attachments
		.map((att) => `${att.id}:${att.kind}:${att.mimeType}:${att.subpartId ?? ""}:${att.caption}:${att.src.length}`)
		.join("\u001f");
}

function referenceDiagramsSignature(diagrams: PublicTaskView["diagrams"]): string {
	return diagrams
		.map((d) => `${d.id}:${d.mimeType}:${d.caption}:${d.src.length}`)
		.join("\u001f");
}

function sortAttemptsForSwitcher(attempts: readonly AttemptRecord[]): AttemptRecord[] {
	return [...attempts].sort((a, b) => {
		if (a.status === "in_progress" && b.status !== "in_progress") return -1;
		if (a.status !== "in_progress" && b.status === "in_progress") return 1;
		return b.updatedAt.localeCompare(a.updatedAt);
	});
}

function pickDefaultAttemptId(attempts: readonly AttemptRecord[]): string | null {
	const sorted = sortAttemptsForSwitcher(attempts);
	return sorted[0]?.id ?? null;
}

function createSubpartSelect(
	name: string,
	ariaLabel: string,
	subparts: readonly TaskSubpart[],
): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = name;
	select.setAttribute("aria-label", ariaLabel);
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

function findSubpartLabel(subparts: readonly TaskSubpart[], subpartId: string | undefined): string | null {
	if (!subpartId) return null;
	const found = subparts.find((part) => part.id === subpartId);
	return found ? found.label : subpartId;
}

export function mountAttemptWorkspaceView(deps: AttemptWorkspaceDeps): AttemptWorkspaceController {
	const { ctx, getSnapshot, publish, signal, onBrowseTasks } = deps;

	const root = el("div", "os-attempt-workspace");

	const switcherBar = el("div", "os-attempt-switcher");
	switcherBar.hidden = true;
	const switcherLabel = el("label", "os-attempt-switcher-field");
	const switcherTitle = el("span", "os-label", "Attempt");
	switcherLabel.append(switcherTitle);
	const switcherSelect = el("select", "os-input os-attempt-switcher-select");
	switcherSelect.name = "attemptSwitcher";
	switcherSelect.setAttribute("aria-label", "Switch attempt");
	switcherLabel.append(switcherSelect);
	switcherBar.append(switcherLabel);

	const workspaceError = el("p", "os-error");
	const contentHost = el("div", "os-attempt-content");

	const contestReview = mountContestReview(deps, openAttempt);
	root.append(switcherBar, workspaceError, contestReview.element, contentHost);

	let currentState: StudioState | null = null;
	let selectedAttemptId: string | null = null;
	let clockOffsetMs = 0;
	let isVisible = false;
	let nextDraftRev = 0;

	let emptyScope = lifetime(signal);
	let activeShell: ActiveShellHandles | null = null;

	let scratchpadDraft: ScratchpadDraft = { value: "", dirty: false, localRev: 0 };
	let dirtyIoiDraft: IoiDraft | undefined;
	const subpartDrafts = new Map<string, SubpartDraft>();
	const contestDrafts = new Map<string, ContestWorkspaceDraft>();
	const pendingPhotos = new Set<Promise<unknown>>();

	let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
	let tickInterval: ReturnType<typeof setInterval> | null = null;
	let mutationTail: Promise<void> = Promise.resolve();
	let lastSwitcherSignature = "";
	let changingContest = false;

	function setWorkspaceError(message: string): void {
		if (signal.aborted) return;
		workspaceError.textContent = message;
		if (message) {
			workspaceError.setAttribute("role", "alert");
		} else {
			workspaceError.removeAttribute("role");
		}
	}

	function publishAttemptResult(result: { state: StudioState }): void {
		const current = getSnapshot();
		if (current && result.state.revisions.attempts < current.revisions.attempts) return;
		publish(result.state);
	}

	function syncClockOffset(serverNow: string | undefined): void {
		if (!serverNow) return;
		const parsed = Date.parse(serverNow);
		if (Number.isFinite(parsed)) {
			clockOffsetMs = parsed - Date.now();
		}
	}

	function effectiveNowMs(): number {
		return Date.now() + clockOffsetMs;
	}

	function clearAutosaveTimer(): void {
		if (autosaveTimer !== null) {
			clearTimeout(autosaveTimer);
			autosaveTimer = null;
		}
	}

	function stopTimerInterval(): void {
		if (tickInterval !== null) {
			clearInterval(tickInterval);
			tickInterval = null;
		}
	}

	function syncTimerInterval(): void {
		if (signal.aborted || !currentState || !activeShell || activeShell.readOnly) {
			stopTimerInterval();
			return;
		}
		if (tickInterval !== null) return;
		tickInterval = setInterval(() => {
			if (signal.aborted || !currentState || !activeShell || activeShell.readOnly) {
				stopTimerInterval();
				return;
			}
			const liveAttempt = currentState.attempts.find((entry) => entry.id === activeShell?.attemptId);
			if (!liveAttempt || liveAttempt.status !== "in_progress" || (!isVisible && !liveAttempt.contest)) {
				stopTimerInterval();
				return;
			}
			activeShell.updateTimer(liveAttempt);
			if (liveAttempt.contest?.status === "active" && effectiveNowMs() >= contestDeadlineMs(liveAttempt)) {
				void changeContest(liveAttempt, "expire");
			}
		}, TIMER_TICK_MS);
	}

	function setVisible(visible: boolean): void {
		const justOpened = visible && !isVisible;
		isVisible = visible;
		if (signal.aborted) {
			stopTimerInterval();
			return;
		}
		if (isVisible && currentState && activeShell) {
			const liveAttempt = currentState.attempts.find((entry) => entry.id === activeShell?.attemptId);
			if (liveAttempt) {
				activeShell.updateTimer(liveAttempt);
				if (justOpened) contestReview.update(currentState, liveAttempt, true);
			}
		}
		syncTimerInterval();
	}

	signal.addEventListener(
		"abort",
		() => {
			clearAutosaveTimer();
			stopTimerInterval();
		},
		{ once: true },
	);

	function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
		const run = mutationTail.then(() => task());
		mutationTail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	function hasDirtyEdits(): boolean {
		if (scratchpadDraft.dirty || dirtyIoiDraft) return true;
		for (const draft of subpartDrafts.values()) {
			if (draft.dirty) return true;
		}
		return false;
	}

	function scheduleAutosave(): void {
		if (signal.aborted || !activeShell || activeShell.readOnly) return;
		const contest = currentState?.attempts.find(a => a.id === activeShell?.attemptId)?.contest;
		if (contest?.status === "active" && autosaveTimer !== null) return;
		clearAutosaveTimer();
		autosaveTimer = setTimeout(() => {
			autosaveTimer = null;
			void flushDirtyDraftsInternal(false);
		}, contest?.status === "active" ? 0 : AUTOSAVE_DEBOUNCE_MS);
	}

	function flushDirtyDraftsInternal(rethrow: boolean): Promise<void> {
		clearAutosaveTimer();
		if (ctx.signal.aborted) {
			return Promise.resolve();
		}
		if (!activeShell || activeShell.readOnly) {
			return mutationTail;
		}

		const capturedShell = activeShell;
		const targetAttemptId = capturedShell.attemptId;
		const ioiSnap = dirtyIoiDraft;
		const scratchSnap = scratchpadDraft.dirty
			? { value: scratchpadDraft.value, rev: scratchpadDraft.localRev }
			: null;
		const subpartSnaps: Array<{
			subpartId: string;
			derivation: string;
			finalAnswer: string;
			units: string;
			rev: number;
		}> = [];
		for (const [subpartId, draft] of subpartDrafts.entries()) {
			if (draft.dirty) {
				subpartSnaps.push({
					subpartId,
					derivation: draft.derivation,
					finalAnswer: draft.finalAnswer,
					units: draft.units,
					rev: draft.localRev,
				});
			}
		}

		if (!scratchSnap && !ioiSnap && subpartSnaps.length === 0) {
			if (!signal.aborted && activeShell === capturedShell) {
				activeShell.setDraftStatus("Saved");
			}
			return mutationTail;
		}

		if (!signal.aborted) {
			capturedShell.setDraftStatus("Saving...");
		}

		const operation = enqueueMutation(async () => {
			if (ctx.signal.aborted) return;
			const effectiveScratch =
				activeShell === capturedShell && !scratchpadDraft.dirty ? null : scratchSnap;
			const effectiveSubparts =
				activeShell === capturedShell
					? subpartSnaps.filter((snap) => subpartDrafts.get(snap.subpartId)?.dirty)
					: subpartSnaps;
			const ioiDraft = activeShell === capturedShell && !dirtyIoiDraft ? undefined : ioiSnap;
			if (!effectiveScratch && !ioiDraft && effectiveSubparts.length === 0) {
				return;
			}

			const latest = getSnapshot();
			if (!latest) throw new Error("Olympiad Studio state is not loaded.");
			const existing = latest.attempts.find((entry) => entry.id === targetAttemptId);
			if (!existing || existing.status !== "in_progress") {
				return;
			}

			const subpartPatches: SubpartAnswerPatch[] = effectiveSubparts.map(
				({ subpartId, derivation, finalAnswer, units }) => ({
					subpartId,
					derivation,
					finalAnswer,
					units,
				}),
			);

			const result = await ctx.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: targetAttemptId,
				...(ioiDraft ? { ioiDraft } : {}),
				...(effectiveScratch ? { scratchpad: effectiveScratch.value } : {}),
				...(subpartPatches.length > 0 ? { subpartAnswers: subpartPatches } : {}),
				expectedRevision: latest.revisions.attempts,
			});

			if (activeShell === capturedShell) {
				if (dirtyIoiDraft === ioiDraft) dirtyIoiDraft = undefined;
				if (effectiveScratch && scratchpadDraft.localRev === effectiveScratch.rev) {
					scratchpadDraft.dirty = false;
				}
				for (const snap of effectiveSubparts) {
					const current = subpartDrafts.get(snap.subpartId);
					if (current && current.localRev === snap.rev) {
						current.dirty = false;
					}
				}
				if (!signal.aborted) {
					if (hasDirtyEdits()) {
						activeShell.setDraftStatus("Unsaved changes");
						scheduleAutosave();
					} else {
						activeShell.setDraftStatus("Saved");
					}
				}
			}

			if (signal.aborted) return;
			publishAttemptResult(result);
		});

		return operation.catch((cause) => {
			if (!signal.aborted) {
				setWorkspaceError(errorMessage(cause));
				if (activeShell === capturedShell) {
					activeShell.setDraftStatus("Save failed");
				}
			}
			if (rethrow) {
				throw cause;
			}
		});
	}

	async function flushDirtyDrafts(rethrow = false): Promise<void> {
		const save = flushDirtyDraftsInternal(rethrow);
		if (rethrow) {
			await Promise.all([save, ...pendingPhotos]);
			if (hasDirtyEdits()) throw new Error("Your work changed during save. Try again.");
		} else {
			await save;
		}
	}

	function teardownActiveShell(): void {
		clearAutosaveTimer();
		stopTimerInterval();
		if (activeShell) {
			activeShell.scope.abort();
			activeShell = null;
		}
		scratchpadDraft = { value: "", dirty: false, localRev: 0 };
		dirtyIoiDraft = undefined;
		subpartDrafts.clear();
	}

	function renderSwitcher(state: StudioState): void {
		if (state.attempts.length <= 1) {
			switcherBar.hidden = true;
			lastSwitcherSignature = "";
			return;
		}
		switcherBar.hidden = false;
		const active = state.attempts.find(a => a.contest?.status === "active")?.contest;
		const sorted = active ? contestMembers(state.attempts, active.id) : sortAttemptsForSwitcher(state.attempts);
		switcherTitle.textContent = active ? "Contest task" : "Attempt";
		switcherSelect.setAttribute("aria-label", active ? "Switch contest task" : "Switch attempt");
		const sig = sorted
			.map((att) => `${att.id}:${att.status}:${att.outcome}:${att.timer.state}`)
			.join("|") + `::${selectedAttemptId ?? ""}`;
		if (sig === lastSwitcherSignature) return;
		lastSwitcherSignature = sig;

		const taskTitleById = new Map<string, string>();
		for (const task of state.tasks) {
			taskTitleById.set(task.id, task.title);
		}

		switcherSelect.replaceChildren();
		for (const attempt of sorted) {
			const title = taskTitleById.get(attempt.taskId) ?? attempt.taskId;
			const statusText = attempt.stage === "postmortem"
				? "Post-mortem"
				: attempt.timer.state === "paused" ? "Paused" : formatAttemptOutcomeLabel(attempt.outcome);
			const label = attempt.contest?.status === "active"
				? `${attempt.contest.position + 1}. ${title}`
				: `${title} (${attempt.trackId} · ${attempt.contest ? "Mock Contest · " : ""}${statusText})`;
			const option = el("option", undefined, label);
			option.value = attempt.id;
			if (attempt.id === selectedAttemptId) {
				option.selected = true;
			}
			switcherSelect.append(option);
		}
		if (selectedAttemptId) {
			setSelectValue(switcherSelect, selectedAttemptId);
		}
	}

	switcherSelect.addEventListener(
		"change",
		() => {
			if (signal.aborted || !switcherSelect.value) return;
			openAttempt(switcherSelect.value);
		},
		{ signal },
	);

	function renderEmptyState(): void {
		teardownActiveShell();
		emptyScope.abort();
		emptyScope = lifetime(signal);
		const emptySignal = emptyScope.signal;
		contentHost.replaceChildren();

		const box = el("section", "os-attempt-empty");
		box.append(
			el("h3", "os-attempt-empty-title", "No Solo Attempt selected"),
			el(
				"p",
				"os-muted",
				"Open the Task Bank and launch a Solo Attempt to work in a silent workspace with a persistent timer, LaTeX scratchpad, observations log, and media capture.",
			),
		);
		const actions = el("div", "os-actions");
		mountButton(ctx.ui, actions, "Browse Task Bank", onBrowseTasks, emptySignal, {
			variant: "default",
		});
		box.append(actions);
		contentHost.append(box);
	}

	function openInspectAttachmentDialog(
		attachment: AttemptAttachment,
		subparts: readonly TaskSubpart[],
		parentScopeSignal: AbortSignal,
	): void {
		if (parentScopeSignal.aborted || signal.aborted) return;
		openStudioDialog(
			ctx.ui,
			ctx.signal,
			attachment.caption || (attachment.kind === "sketch" ? "Captured sketch" : "Attached photo"),
			parentScopeSignal,
			({ body, actions, signal: dialogSignal, close }) => {
				const meta = el("div", "os-attempt-media-meta");
				meta.append(
					el("span", "os-pill", attachment.kind === "sketch" ? "Sketch" : "Photo"),
				);
				const subpartLabel = findSubpartLabel(subparts, attachment.subpartId);
				if (subpartLabel) {
					meta.append(el("span", "os-pill", subpartLabel));
				}
				body.append(meta);

				if (isValidCspImageSrc(attachment.src, attachment.mimeType)) {
					const img = el("img", "os-attempt-media-full");
					img.src = attachment.src;
					img.alt =
						attachment.caption ||
						(attachment.kind === "sketch" ? "Captured sketch" : "Attached photo");
					body.append(img);
				} else {
					const blocked = el("p", "os-error", "Blocked attachment with disallowed image source.");
					blocked.setAttribute("role", "alert");
					body.append(blocked);
				}
				if (attachment.caption) {
					body.append(el("p", "os-muted", attachment.caption));
				}
				mountButton(ctx.ui, actions, "Close", close, dialogSignal, { variant: "outline" });
			},
			{ hideDefaultCancel: true, dialogClassName: "os-media-inspect-dialog" },
		);
	}

	function openCompleteAttemptDialog(
		attempt: AttemptRecord,
		task: PublicTaskView,
		parentScopeSignal: AbortSignal,
	): void {
		if (parentScopeSignal.aborted || signal.aborted) return;
		openStudioDialog(
			ctx.ui,
			ctx.signal,
			"Complete attempt",
			parentScopeSignal,
			({ body, actions, signal: dialogSignal, run, close }) => {
				const outcomeSelect = el("select", "os-input");
				outcomeSelect.name = "completionOutcome";
				const outcomes: Array<{ value: "solved" | "partial" | "abandoned"; label: string }> = [
					{ value: "solved", label: "Solved" },
					{ value: "partial", label: "Partial progress" },
					{ value: "abandoned", label: "Abandoned" },
				];
				for (const item of outcomes) {
					const opt = el("option", undefined, item.label);
					opt.value = item.value;
					outcomeSelect.append(opt);
				}
				wrapField(body, "Outcome", outcomeSelect);

				const notesInput = el("textarea", "os-input");
				notesInput.name = "completionNotes";
				notesInput.placeholder = "Optional summary, key insight, or remaining gaps...";
				notesInput.value = attempt.notes;
				wrapField(body, "Summary notes (optional)", notesInput);

				body.append(
					el(
						"p",
						"os-muted",
						"Completing stops the timer permanently and saves your current work.",
					),
				);

				mountButton(
					ctx.ui,
					actions,
					"Complete attempt",
					run(async () => {
						const rawOutcome = outcomeSelect.value;
						if (
							rawOutcome !== "solved" &&
							rawOutcome !== "partial" &&
							rawOutcome !== "abandoned"
						) {
							throw new Error("Choose a valid completion outcome.");
						}
						clearAutosaveTimer();
						const finalNotes = notesInput.value;

						try {
							await enqueueMutation(async () => {
								if (signal.aborted) return;
								const latest = getSnapshot();
								if (!latest) throw new Error("Olympiad Studio state is not loaded.");
								const capturedShell = activeShell;
								const scratchpadPatch = scratchpadDraft.dirty ? scratchpadDraft.value : undefined;
								const subpartPatches: SubpartAnswerPatch[] = [];
								for (const [subpartId, draft] of subpartDrafts.entries()) {
									if (draft.dirty) {
										subpartPatches.push({
											subpartId,
											derivation: draft.derivation,
											finalAnswer: draft.finalAnswer,
											units: draft.units,
										});
									}
								}
								const result = await ctx.call<CompleteAttemptOutput>("complete-attempt", {
									attemptId: attempt.id,
									outcome: rawOutcome,
									...(dirtyIoiDraft ? { ioiDraft: dirtyIoiDraft } : {}),
									...(scratchpadPatch !== undefined ? { scratchpad: scratchpadPatch } : {}),
									notes: finalNotes,
									...(subpartPatches.length > 0 ? { subpartAnswers: subpartPatches } : {}),
									expectedRevision: latest.revisions.attempts,
								});
								if (signal.aborted) return;
								if (activeShell === capturedShell) {
									scratchpadDraft.dirty = false;
									dirtyIoiDraft = undefined;
									subpartDrafts.clear();
								}
								publishAttemptResult(result);
							});
						} catch (cause) {
							if (!signal.aborted && hasDirtyEdits()) {
								scheduleAutosave();
							}
							throw cause;
						}

						if (!dialogSignal.aborted) {
							close();
						}
					}),
					dialogSignal,
					{ variant: "default", icon: checkIcon },
				);
			},
			{ dialogClassName: "os-complete-dialog" },
		);
	}

	function mountAttemptShell(initialAttempt: AttemptRecord, initialTask: PublicTaskView): ActiveShellHandles {
		teardownActiveShell();
		emptyScope.abort();
		contentHost.replaceChildren();

		const shellScope = lifetime(signal);
		const shellSignal = shellScope.signal;
		const readOnly = initialAttempt.timer.state === "stopped";
		const inContest = initialAttempt.contest?.status === "active";
		const localDraft = inContest ? contestDrafts.get(initialAttempt.id) ?? {} : undefined;
		if (localDraft) contestDrafts.set(initialAttempt.id, localDraft);
		const showUnits = initialTask.trackId === "IPhO";

		scratchpadDraft = { value: initialAttempt.scratchpad, dirty: false, localRev: 0 };
		subpartDrafts.clear();
		for (const entry of initialAttempt.subpartAnswers) {
			subpartDrafts.set(entry.subpartId, {
				derivation: entry.derivation,
				finalAnswer: entry.finalAnswer,
				units: showUnits ? entry.units : "",
				dirty: false,
				localRev: 0,
			});
		}

		let latestAttempt = initialAttempt;
		let latestTask = initialTask;

		function runAttemptMutation<T extends AttemptMutationOutput>(
			operation: string,
			buildInput: (expectedRevision: number) => Record<string, unknown>,
			onSuccess?: (result: T) => void,
		): Promise<T | undefined> {
			return enqueueMutation(async () => {
				if (shellSignal.aborted) return undefined;
				const latest = getSnapshot();
				if (!latest) throw new Error("Olympiad Studio state is not loaded.");
				const res = await ctx.call<T>(operation, buildInput(latest.revisions.attempts));
				if (shellSignal.aborted) return undefined;
				onSuccess?.(res);
				publishAttemptResult(res);
				return res;
			});
		}

		const headerCard = el("section", "os-attempt-header");
		const headerTop = el("div", "os-attempt-header-top");
		const titleEl = el("h3", "os-attempt-title", initialTask.title);
		const badgesRow = el("div", "os-attempt-badges");
		headerTop.append(titleEl, badgesRow);

		let badgesScope = lifetime(shellSignal);
		let lastBadgesKey = "";
		const renderBadges = (attempt: AttemptRecord, task: PublicTaskView): void => {
			const texts = [
				`${task.trackId} · ${task.tier}`,
				formatAttemptStageBadge(attempt),
				formatAttemptProvenanceBadge(attempt),
				attempt.timer.strictTimed ? "Strict Timed" : "Flexible",
			];
			if (attempt.contest && task.provenance === "ungrounded") texts.push(TASK_PROVENANCE_LABELS[task.provenance]);
			const key = texts.join("|");
			if (key === lastBadgesKey) return;
			lastBadgesKey = key;
			badgesScope.abort();
			badgesScope = lifetime(shellSignal);
			badgesRow.replaceChildren();
			for (const text of texts) {
				const slot = el("span");
				badgesRow.append(slot);
				widget(ctx.ui.mountBadge(slot, { text }, { signal: badgesScope.signal }), badgesScope.signal);
			}
		};

		const soloBanner = el(
			"p",
			"os-solo-banner",
			"Solo mode — AI coach remains silent until you explicitly request a hint or submit for critique.",
		);

		const timerBar = el("div", inContest ? "os-timer-bar os-contest-clock" : "os-timer-bar");
		const timerMetrics = el("div", "os-timer-metrics");

		const createMetric = (labelText: string, key: string): { labelEl: HTMLElement; valueEl: HTMLElement } => {
			const cell = el("div", "os-timer-metric");
			const labelEl = el("span", "os-timer-label", labelText);
			const valueEl = el("span", "os-timer-value", "00:00:00");
			valueEl.dataset.osTimer = key;
			cell.append(labelEl, valueEl);
			timerMetrics.append(cell);
			return { labelEl, valueEl };
		};

		const activeMetric = createMetric(inContest ? "On this task" : "Active", "active");
		const wallMetric = inContest ? null : createMetric("Wall", "wall");
		const budgetMetric = inContest ? null : createMetric("Budget", "budget");
		const remainingMetric = createMetric(inContest ? "Time remaining" : "Remaining", "remaining");
		if (inContest) {
			timerMetrics.prepend(el("strong", "os-section-heading", "Mock Contest"));
			remainingMetric.valueEl.setAttribute("role", "timer");
		}

		const timerControls = el("div", "os-timer-controls");
		const timerModeSlot = el("div", "os-actions");
		const attemptActionsSlot = el("div", "os-actions");
		const draftStatusEl = el("span", "os-muted os-draft-status", readOnly ? "Read-only" : "Saved");
		timerControls.append(timerModeSlot, attemptActionsSlot, draftStatusEl);
		timerBar.append(timerMetrics, timerControls);

		const strictAlertBanner = el("div", "os-budget-alert");
		strictAlertBanner.hidden = true;
		const strictAlertText = el("span", "os-budget-alert-text");
		const strictAlertOvertime = el("span", "os-budget-overtime");
		strictAlertBanner.append(strictAlertText, strictAlertOvertime);
		let strictAlertShown = false;

		const pausedBanner = el("p", "os-paused-banner", "Timer paused — active time is frozen while wall clock continues.");
		pausedBanner.hidden = true;

		const overtimeNotice = el("p", "os-overtime-notice");
		overtimeNotice.hidden = true;

		const completedSummary = el("div", "os-attempt-completed-banner");
		completedSummary.hidden = !readOnly;

		headerCard.append(
			headerTop,
			soloBanner,
			timerBar,
			strictAlertBanner,
			pausedBanner,
			overtimeNotice,
			completedSummary,
		);

		let timerButtonScope = lifetime(shellSignal);
		let lastTimerButtonState: string | null = null;

		const syncTimerModeControls = (attempt: AttemptRecord): void => {
			if (attempt.contest) return;
			if (readOnly) {
				if (lastTimerButtonState !== "readonly") {
					lastTimerButtonState = "readonly";
					timerButtonScope.abort();
					timerModeSlot.replaceChildren();
				}
				return;
			}
			const nextState = attempt.timer.strictTimed
				? "strict"
				: attempt.timer.state === "paused"
					? "paused"
					: "running";
			if (nextState === lastTimerButtonState) return;
			lastTimerButtonState = nextState;
			timerButtonScope.abort();
			timerButtonScope = lifetime(shellSignal);
			const btnSignal = timerButtonScope.signal;
			timerModeSlot.replaceChildren();

			if (nextState === "strict") {
				mountButton(ctx.ui, timerModeSlot, "Pause", () => {}, btnSignal, {
					variant: "outline",
					icon: pauseIcon,
					disabled: true,
					title: "Pause is disabled in Strict Timed mode",
				});
				timerModeSlot.append(el("span", "os-strict-note", "Strict Timed — pause disabled"));
			} else if (nextState === "running") {
				mountButton(
					ctx.ui,
					timerModeSlot,
					"Pause",
					async () => {
						setWorkspaceError("");
						try {
							await flushDirtyDraftsInternal(true);
							await runAttemptMutation<AttemptMutationOutput>(
								"pause-attempt",
								(expectedRevision) => ({
									attemptId: attempt.id,
									expectedRevision,
								}),
							);
						} catch (cause) {
							if (!shellSignal.aborted) {
								setWorkspaceError(errorMessage(cause));
							}
						}
					},
					btnSignal,
					{ variant: "outline", icon: pauseIcon },
				);
			} else {
				mountButton(
					ctx.ui,
					timerModeSlot,
					"Resume",
					async () => {
						setWorkspaceError("");
						try {
							await runAttemptMutation<AttemptMutationOutput>(
								"resume-attempt",
								(expectedRevision) => ({
									attemptId: attempt.id,
									expectedRevision,
								}),
							);
						} catch (cause) {
							if (!shellSignal.aborted) {
								setWorkspaceError(errorMessage(cause));
							}
						}
					},
					btnSignal,
					{ variant: "default", icon: playIcon },
				);
			}
		};

		if (!readOnly) {
			mountButton(
				ctx.ui,
				attemptActionsSlot,
				"Save draft",
				async () => {
					setWorkspaceError("");
					await flushDirtyDraftsInternal(false);
				},
				shellSignal,
				{ variant: "outline" },
			);
		}
		if (inContest) {
			mountButton(ctx.ui, attemptActionsSlot, "Submit contest", () => changeContest(latestAttempt, "submit"),
				shellSignal, { variant: "default", icon: checkIcon });
			mountButton(ctx.ui, attemptActionsSlot, "Abort contest", () => changeContest(latestAttempt, "abort"),
				shellSignal, { variant: "ghost" });
		} else if (!readOnly) {
			mountButton(
				ctx.ui,
				attemptActionsSlot,
				"Complete attempt...",
				() => {
					setWorkspaceError("");
					openCompleteAttemptDialog(latestAttempt, latestTask, shellSignal);
				},
				shellSignal,
				{ variant: isCritiqueTrackId(initialTask.trackId) ? "outline" : "default", icon: checkIcon },
			);
		}

		const updateCompletedSummary = (attempt: AttemptRecord): void => {
			if (attempt.status === "in_progress") {
				completedSummary.hidden = true;
				return;
			}
			completedSummary.hidden = false;
			completedSummary.replaceChildren();
			completedSummary.append(
				el(
					"p",
					"os-attempt-completed-line",
					`Attempt ${formatAttemptOutcomeLabel(attempt.outcome)} · Active time ${formatDurationMs(attempt.timer.activeTimeMs)} · Wall time ${formatDurationMs(attempt.timer.wallTimeMs)} · Hints used: ${attempt.hintsUsed}`,
				),
			);
			if (attempt.completedAt) {
				completedSummary.append(el("p", "os-muted", `Completed at: ${attempt.completedAt}`));
			}
			if (attempt.notes.trim().length > 0) {
				completedSummary.append(el("p", "os-notes-body", `Notes: ${attempt.notes}`));
			}
		};

		const updateTimer = (attempt: AttemptRecord): void => {
			if (attempt.contest) {
				timerBar.hidden = !inContest;
				const now = effectiveNowMs();
				activeMetric.valueEl.textContent = formatDurationMs(contestAllocationMs(attempt, now));
				remainingMetric.valueEl.textContent = formatDurationMs(Math.ceil((contestDeadlineMs(attempt) - now) / 1000) * 1000);
				return;
			}
			const snap = computeTimerSnapshot(attempt.timer, effectiveNowMs());
			activeMetric.valueEl.textContent = formatDurationMs(snap.activeTimeMs);
			if (wallMetric) wallMetric.valueEl.textContent = formatDurationMs(snap.wallTimeMs);
			if (budgetMetric) budgetMetric.valueEl.textContent = formatDurationMs(snap.budgetMs);
			if (snap.budgetElapsed) {
				remainingMetric.labelEl.textContent = "Overtime";
				remainingMetric.valueEl.textContent = `+${formatDurationMs(snap.overtimeMs)}`;
			} else {
				remainingMetric.labelEl.textContent = "Remaining";
				remainingMetric.valueEl.textContent = formatDurationMs(snap.remainingMs);
			}

			pausedBanner.hidden = readOnly || !snap.paused;

			if (attempt.timer.strictTimed && snap.budgetElapsed) {
				if (!strictAlertShown) {
					strictAlertShown = true;
					strictAlertText.setAttribute("role", "alert");
					strictAlertText.textContent = "Target Tier time budget elapsed.";
					strictAlertBanner.hidden = false;
				}
				const nextOvertime = ` (+${formatDurationMs(snap.overtimeMs)} overtime)`;
				if (strictAlertOvertime.textContent !== nextOvertime) {
					strictAlertOvertime.textContent = nextOvertime;
				}
				overtimeNotice.hidden = true;
			} else {
				if (strictAlertShown || !strictAlertBanner.hidden) {
					strictAlertShown = false;
					strictAlertBanner.hidden = true;
					strictAlertText.removeAttribute("role");
					strictAlertText.textContent = "";
					strictAlertOvertime.textContent = "";
				}
				if (!attempt.timer.strictTimed && !readOnly && snap.budgetElapsed) {
					overtimeNotice.textContent = `Target Tier time budget reached (+${formatDurationMs(snap.overtimeMs)} overtime). Flexible mode continues without blocking.`;
					overtimeNotice.hidden = false;
				} else {
					overtimeNotice.hidden = true;
					overtimeNotice.textContent = "";
				}
			}
		};

		const referenceDetails = el("details", "os-attempt-reference");
		referenceDetails.open = true;
		referenceDetails.setAttribute("open", "");
		const referenceSummary = el("summary", "os-attempt-reference-summary", "Task statement & reference");
		const referenceBody = el("div", "os-attempt-reference-body");
		const statementPreview = mountMarkdownBlock(
			ctx.ui,
			referenceBody,
			initialTask.statement,
			shellSignal,
		);
		let lastStatementText = initialTask.statement;
		const refDiagramsHost = el("div", "os-diagrams-grid");
		let lastRefDiagramsSig: string | null = null;
		const renderReferenceDiagrams = (task: PublicTaskView): void => {
			const sig = referenceDiagramsSignature(task.diagrams);
			if (sig === lastRefDiagramsSig) return;
			lastRefDiagramsSig = sig;
			refDiagramsHost.replaceChildren();
			if (task.diagrams.length === 0) {
				refDiagramsHost.hidden = true;
				return;
			}
			refDiagramsHost.hidden = false;
			for (const diagram of task.diagrams) {
				if (isValidCspImageSrc(diagram.src, diagram.mimeType)) {
					const figure = el("figure", "os-diagram-card");
					const img = el("img", "os-diagram-img");
					img.src = diagram.src;
					img.alt = diagram.caption || "Task diagram";
					figure.append(img);
					if (diagram.caption) {
						figure.append(el("figcaption", "os-diagram-caption", diagram.caption));
					}
					refDiagramsHost.append(figure);
				} else {
					const blocked = el("div", "os-diagram-card");
					blocked.append(el("p", "os-error", "Blocked diagram with disallowed image source."));
					refDiagramsHost.append(blocked);
				}
			}
		};
		renderReferenceDiagrams(initialTask);
		referenceBody.append(refDiagramsHost);
		referenceDetails.append(referenceSummary, referenceBody);

		let activeSubpartId: string | null = localDraft?.partId ?? initialTask.subparts[0]?.id ?? null;
		let syncSubpartsFromAttempt: ((attempt: AttemptRecord, task: PublicTaskView) => void) | null = null;
		let subpartsSection: HTMLElement | null = null;

		if (initialTask.subparts.length > 0) {
			subpartsSection = el("section", "os-attempt-section os-subparts-workspace");
			const subpartsHeader = el("div", "os-attempt-section-header");
			subpartsHeader.append(el("h4", "os-section-heading", "Sub-parts"));
			const navControls = el("div", "os-actions");
			subpartsHeader.append(navControls);

			const tablist = el("div", "os-subpart-tabs");
			tablist.setAttribute("role", "tablist");
			tablist.setAttribute("aria-label", "Task sub-parts");

			const tabButtons = new Map<string, { button: HTMLButtonElement; dot: HTMLElement }>();
			const panel = el("div", "os-subpart-panel");
			panel.setAttribute("role", "tabpanel");

			const partHeaderRow = el("div", "os-subpart-panel-header");
			const partTitleEl = el("strong", "os-subpart-panel-title");
			const partPointsEl = el("span", "os-muted");
			partHeaderRow.append(partTitleEl, partPointsEl);

			const promptContainer = el("div", "os-subpart-prompt");
			let lastSubpartPromptText = initialTask.subparts[0]?.prompt ?? "";
			const subpartPromptPreview = mountMarkdownBlock(
				ctx.ui,
				promptContainer,
				lastSubpartPromptText,
				shellSignal,
			);

			const derivationGrid = el("div", "os-subpart-derivation-grid");
			const derivationWritePane = el("div", "os-editor-pane");
			const derivationTextarea = el("textarea", "os-input os-editor-textarea");
			derivationTextarea.name = "subpartDerivation";
			derivationTextarea.placeholder = "Write your derivation with Markdown and LaTeX ($...$, $$...$$)...";
			derivationTextarea.disabled = readOnly;
			derivationTextarea.readOnly = readOnly;
			wrapField(derivationWritePane, "Derivation (Markdown + LaTeX)", derivationTextarea);

			const derivationPreviewPane = el("div", "os-editor-pane");
			derivationPreviewPane.append(el("span", "os-label", "Live LaTeX preview"));
			const derivationPreviewBox = el("div", "os-markdown-preview");
			let lastSubpartDerivationText = "";
			const subpartDerivationPreview = mountMarkdownBlock(
				ctx.ui,
				derivationPreviewBox,
				lastSubpartDerivationText,
				shellSignal,
			);
			const updateSubpartDerivationPreview = (text: string): void => {
				if (text === lastSubpartDerivationText) return;
				lastSubpartDerivationText = text;
				subpartDerivationPreview.update({ text });
			};
			derivationPreviewPane.append(derivationPreviewBox);
			derivationGrid.append(derivationWritePane, derivationPreviewPane);

			const answerRow = el("div", "os-subpart-answer-row");
			const finalAnswerInput = el("input", "os-input");
			finalAnswerInput.type = "text";
			finalAnswerInput.name = "subpartFinalAnswer";
			finalAnswerInput.placeholder = "Symbolic or numerical expression";
			finalAnswerInput.disabled = readOnly;
			finalAnswerInput.readOnly = readOnly;
			wrapField(answerRow, "Final answer / expression", finalAnswerInput);

			let unitsInput: HTMLInputElement | null = null;
			if (showUnits) {
				unitsInput = el("input", "os-input");
				unitsInput.type = "text";
				unitsInput.name = "subpartUnits";
				unitsInput.placeholder = "m/s^2, J, N·m";
				unitsInput.disabled = readOnly;
				unitsInput.readOnly = readOnly;
				wrapField(answerRow, "Units", unitsInput);
			}

			panel.append(partHeaderRow, promptContainer, derivationGrid, answerRow);

			const getEffectiveSubpart = (subpartId: string, attempt: AttemptRecord): SubpartDraft => {
				const existing = subpartDrafts.get(subpartId);
				if (existing) return existing;
				const saved = attempt.subpartAnswers.find((entry) => entry.subpartId === subpartId);
				const created: SubpartDraft = {
					derivation: saved?.derivation ?? "",
					finalAnswer: saved?.finalAnswer ?? "",
					units: showUnits ? (saved?.units ?? "") : "",
					dirty: false,
					localRev: 0,
				};
				subpartDrafts.set(subpartId, created);
				return created;
			};

			const isSubpartDrafted = (subpartId: string, attempt: AttemptRecord): boolean => {
				const draft = getEffectiveSubpart(subpartId, attempt);
				return (
					draft.derivation.trim().length > 0 ||
					draft.finalAnswer.trim().length > 0 ||
					(showUnits && draft.units.trim().length > 0)
				);
			};

			const refreshSubpartDots = (attempt: AttemptRecord, task: PublicTaskView): void => {
				for (const part of task.subparts) {
					const ref = tabButtons.get(part.id);
					if (!ref) continue;
					const drafted = isSubpartDrafted(part.id, attempt);
					ref.dot.dataset.drafted = drafted ? "true" : "false";
					ref.dot.title = drafted ? "Drafted" : "Not yet started";
				}
			};

			let prevPartBtn: ButtonController | null = null;
			let nextPartBtn: ButtonController | null = null;

			const selectSubpart = (partId: string, forceFields = true): void => {
				const parts = latestTask.subparts;
				const index = parts.findIndex((p) => p.id === partId);
				const activePart = index >= 0 ? parts[index] : parts[0];
				if (!activePart) return;
				const effectiveIndex = index >= 0 ? index : 0;
				activeSubpartId = activePart.id;
				if (localDraft) localDraft.partId = activePart.id;

				for (const [id, ref] of tabButtons.entries()) {
					const selected = id === activePart.id;
					ref.button.setAttribute("aria-selected", selected ? "true" : "false");
					ref.button.dataset.selected = selected ? "true" : "false";
				}

				prevPartBtn?.update({ disabled: effectiveIndex <= 0 });
				nextPartBtn?.update({ disabled: effectiveIndex >= parts.length - 1 });

				partTitleEl.textContent = activePart.label;
				partPointsEl.textContent =
					activePart.maxPoints !== undefined ? `${activePart.maxPoints} pts` : "";
				if (activePart.prompt !== lastSubpartPromptText) {
					lastSubpartPromptText = activePart.prompt;
					subpartPromptPreview.update({ text: activePart.prompt });
				}

				const draft = getEffectiveSubpart(activePart.id, latestAttempt);
				if (forceFields || !draft.dirty) {
					if (derivationTextarea.value !== draft.derivation) {
						derivationTextarea.value = draft.derivation;
					}
					if (finalAnswerInput.value !== draft.finalAnswer) {
						finalAnswerInput.value = draft.finalAnswer;
					}
					if (unitsInput && unitsInput.value !== draft.units) {
						unitsInput.value = draft.units;
					}
					updateSubpartDerivationPreview(draft.derivation);
				}
				refreshSubpartDots(latestAttempt, latestTask);
			};

			prevPartBtn = mountButton(
				ctx.ui,
				navControls,
				"Previous part",
				() => {
					const parts = latestTask.subparts;
					const idx = parts.findIndex((p) => p.id === activeSubpartId);
					const prev = idx > 0 ? parts[idx - 1] : undefined;
					if (prev) selectSubpart(prev.id, true);
				},
				shellSignal,
				{ variant: "outline", disabled: true },
			);

			nextPartBtn = mountButton(
				ctx.ui,
				navControls,
				"Next part",
				() => {
					const parts = latestTask.subparts;
					const idx = parts.findIndex((p) => p.id === activeSubpartId);
					const next = idx >= 0 && idx < parts.length - 1 ? parts[idx + 1] : undefined;
					if (next) selectSubpart(next.id, true);
				},
				shellSignal,
				{ variant: "outline", disabled: initialTask.subparts.length <= 1 },
			);

			for (const part of initialTask.subparts) {
				const tabBtn = el("button", "os-subpart-tab");
				tabBtn.type = "button";
				tabBtn.setAttribute("role", "tab");
				tabBtn.dataset.osSubpartId = part.id;
				const dot = el("span", "os-subpart-dot");
				dot.setAttribute("aria-hidden", "true");
				const labelSpan = el("span", undefined, part.label);
				tabBtn.append(dot, labelSpan);
				if (part.maxPoints !== undefined) {
					tabBtn.append(el("span", "os-subpart-tab-pts", `${part.maxPoints} pts`));
				}
				tabBtn.addEventListener(
					"click",
					() => {
						if (shellSignal.aborted) return;
						selectSubpart(part.id, true);
					},
					{ signal: shellSignal },
				);
				tabButtons.set(part.id, { button: tabBtn, dot });
				tablist.append(tabBtn);
			}

			const onSubpartEdit = (field: "derivation" | "finalAnswer" | "units", value: string): void => {
				if (readOnly || !activeSubpartId || shellSignal.aborted) return;
				const draft = getEffectiveSubpart(activeSubpartId, latestAttempt);
				draft[field] = value;
				draft.dirty = true;
				nextDraftRev += 1;
				draft.localRev = nextDraftRev;
				if (field === "derivation") {
					updateSubpartDerivationPreview(value);
				}
				refreshSubpartDots(latestAttempt, latestTask);
				draftStatusEl.textContent = "Unsaved changes";
				scheduleAutosave();
			};

			derivationTextarea.addEventListener(
				"input",
				() => onSubpartEdit("derivation", derivationTextarea.value),
				{ signal: shellSignal },
			);
			finalAnswerInput.addEventListener(
				"input",
				() => onSubpartEdit("finalAnswer", finalAnswerInput.value),
				{ signal: shellSignal },
			);
			if (unitsInput) {
				const unitsField = unitsInput;
				unitsField.addEventListener(
					"input",
					() => onSubpartEdit("units", unitsField.value),
					{ signal: shellSignal },
				);
			}

			syncSubpartsFromAttempt = (attempt: AttemptRecord, task: PublicTaskView): void => {
				for (const part of task.subparts) {
					const existing = subpartDrafts.get(part.id);
					if (existing?.dirty) continue;
					const saved = attempt.subpartAnswers.find((entry) => entry.subpartId === part.id);
					subpartDrafts.set(part.id, {
						derivation: saved?.derivation ?? "",
						finalAnswer: saved?.finalAnswer ?? "",
						units: showUnits ? (saved?.units ?? "") : "",
						dirty: false,
						localRev: existing?.localRev ?? 0,
					});
				}
				if (activeSubpartId) {
					selectSubpart(activeSubpartId, false);
				}
			};

			subpartsSection.append(subpartsHeader, tablist, panel);
			if (activeSubpartId) {
				selectSubpart(activeSubpartId, true);
			}
		}

		const scratchpadSection = el("section", "os-attempt-section os-scratchpad-section");
		const scratchpadHeader = el("div", "os-attempt-section-header");
		const scratchpadTitle = initialTask.trackId === "IAIO"
			? "ML theory and experiment notes (Markdown + LaTeX)" : "Scratchpad (Markdown + LaTeX)";
		scratchpadHeader.append(el("h4", "os-section-heading", scratchpadTitle));
		const scratchpadModeSlot = el("div", "os-scratchpad-mode");
		scratchpadHeader.append(scratchpadModeSlot);

		let scratchpadViewMode = localDraft?.scratchpadMode ?? "split";
		const scratchpadGrid = el("div", "os-scratchpad-grid");
		scratchpadGrid.dataset.viewMode = scratchpadViewMode;

		const scratchpadWritePane = el("div", "os-editor-pane");
		const scratchpadTextarea = el("textarea", "os-input os-editor-textarea");
		scratchpadTextarea.name = "attemptScratchpad";
		scratchpadTextarea.setAttribute("aria-label", scratchpadTitle);
		scratchpadTextarea.placeholder = initialTask.trackId === "IAIO"
			? "Derive the objective, explain model choices, and record validation splits and hyperparameters…"
			: "Work through proofs, algebraic reductions ($...$, $$...$$), and key lemmas...";
		scratchpadTextarea.value = initialAttempt.scratchpad;
		scratchpadTextarea.disabled = readOnly;
		scratchpadTextarea.readOnly = readOnly;
		scratchpadWritePane.append(scratchpadTextarea);

		const scratchpadPreviewPane = el("div", "os-editor-pane");
		const scratchpadPreviewBox = el("div", "os-markdown-preview os-scratchpad-preview");
		let lastScratchpadPreviewText = initialAttempt.scratchpad;
		const scratchpadPreview: PluginWidgetHandle<PluginMarkdownProps> = mountMarkdownBlock(
			ctx.ui,
			scratchpadPreviewBox,
			lastScratchpadPreviewText,
			shellSignal,
		);
		const updateScratchpadPreview = (text: string): void => {
			if (text === lastScratchpadPreviewText) return;
			lastScratchpadPreviewText = text;
			scratchpadPreview.update({ text });
		};
		scratchpadPreviewPane.append(scratchpadPreviewBox);
		scratchpadGrid.append(scratchpadWritePane, scratchpadPreviewPane);

		const applyScratchpadViewMode = (): void => {
			scratchpadGrid.dataset.viewMode = scratchpadViewMode;
			scratchpadWritePane.hidden = scratchpadViewMode === "preview";
			scratchpadPreviewPane.hidden = scratchpadViewMode === "write";
		};

		const modeControl: PluginFocusableWidgetHandle<PluginSelectProps> = widget(
			ctx.ui.mountSegmentedControl(
				scratchpadModeSlot,
				{
					label: "Scratchpad view",
					value: scratchpadViewMode,
					options: [
						{ value: "split", label: "Split" },
						{ value: "write", label: "Write" },
						{ value: "preview", label: "Preview" },
					],
					onChange: (value) => {
						if (shellSignal.aborted) return;
						if (value !== "split" && value !== "write" && value !== "preview") return;
						scratchpadViewMode = value;
						if (localDraft) localDraft.scratchpadMode = value;
						modeControl.update({ value });
						applyScratchpadViewMode();
					},
				},
				{ signal: shellSignal },
			),
			shellSignal,
		);
		applyScratchpadViewMode();

		scratchpadTextarea.addEventListener(
			"input",
			() => {
				if (readOnly || shellSignal.aborted) return;
				scratchpadDraft.value = scratchpadTextarea.value;
				scratchpadDraft.dirty = true;
				nextDraftRev += 1;
				scratchpadDraft.localRev = nextDraftRev;
				updateScratchpadPreview(scratchpadDraft.value);
				draftStatusEl.textContent = "Unsaved changes";
				scheduleAutosave();
			},
			{ signal: shellSignal },
		);

		scratchpadSection.append(scratchpadHeader, scratchpadGrid);

		const observationsSection = el("section", "os-attempt-section os-observations-section");
		observationsSection.append(el("h4", "os-section-heading", "Observations & dead-end log"));
		const verificationSection = el("section", "os-attempt-section os-verification-section");
		verificationSection.append(el("h4", "os-section-heading", "Local verification"));
		const verificationListHost = el("div", "os-verification-list");
		verificationSection.append(verificationListHost);
		const obsError = el("p", "os-error");
		let obsTextarea: HTMLTextAreaElement | null = null;

		if (!readOnly) {
			const obsForm = el("div", "os-observation-form");
			const obsControlsRow = el("div", "os-observation-controls");

			const kindSelect = el("select", "os-input");
			kindSelect.name = "observationKind";
			kindSelect.setAttribute("aria-label", "Observation kind");
			for (const kind of OBSERVATION_KINDS) {
				const opt = el("option", undefined, OBSERVATION_KIND_LABELS[kind]);
				opt.value = kind;
				if (kind === "observation") opt.selected = true;
				kindSelect.append(opt);
			}
			obsControlsRow.append(kindSelect);

			let obsSubpartSelect: HTMLSelectElement | null = null;
			if (initialTask.subparts.length > 0) {
				obsSubpartSelect = createSubpartSelect(
					"observationSubpartId",
					"Observation sub-part",
					initialTask.subparts,
				);
				obsControlsRow.append(obsSubpartSelect);
			}

			const textarea = el("textarea", "os-input os-observation-textarea");
			textarea.name = "observationText";
			textarea.setAttribute("aria-label", "Observation text");
			textarea.placeholder = "Log an invariant, dead end, hypothesis, or intermediate sub-result...";
			obsTextarea = textarea;
			if (localDraft) {
				const prior = localDraft.observation;
				if (prior) {
					textarea.value = prior.text;
					setSelectValue(kindSelect, prior.kind);
					if (obsSubpartSelect && prior.subpartId) setSelectValue(obsSubpartSelect, prior.subpartId);
				}
				shellSignal.addEventListener("abort", () => {
					localDraft.observation = { text: textarea.value, kind: kindSelect.value, subpartId: obsSubpartSelect?.value };
				}, { once: true });
			}

			const obsActions = el("div", "os-actions");
			mountButton(
				ctx.ui,
				obsActions,
				"Log entry",
				async () => {
					obsError.textContent = "";
					obsError.removeAttribute("role");
					const text = textarea.value.trim();
					if (text.length === 0) {
						obsError.textContent = "Enter text before logging an entry.";
						obsError.setAttribute("role", "alert");
						return;
					}
					const kind: ObservationKind = isObservationKind(kindSelect.value)
						? kindSelect.value
						: "observation";
					const subpartId =
						obsSubpartSelect && obsSubpartSelect.value ? obsSubpartSelect.value : undefined;
					try {
						await runAttemptMutation<AddAttemptObservationOutput>(
							"add-attempt-observation",
							(expectedRevision) => ({
								attemptId: latestAttempt.id,
								kind,
								text,
								...(subpartId ? { subpartId } : {}),
								expectedRevision,
							}),
							() => {
								textarea.value = "";
							},
						);
					} catch (cause) {
						if (!shellSignal.aborted) {
							obsError.textContent = errorMessage(cause);
							obsError.setAttribute("role", "alert");
						}
					}
				},
				shellSignal,
				{ variant: "default" },
			);

			obsForm.append(obsControlsRow, textarea, obsError, obsActions);
			observationsSection.append(obsForm);
		}

		const obsListHost = el("div", "os-observation-list");
		observationsSection.append(obsListHost);

		let obsListScope = lifetime(shellSignal);
		let lastObsSig: string | null = null;
		const renderObservations = (attempt: AttemptRecord, task: PublicTaskView): void => {
			const sig = observationsSignature(attempt.observations);
			if (sig === lastObsSig) return;
			lastObsSig = sig;
			obsListScope.abort();
			obsListScope = lifetime(shellSignal);
			const listSignal = obsListScope.signal;
			obsListHost.replaceChildren();

			if (attempt.observations.length === 0) {
				obsListHost.append(el("p", "os-muted", "No observations or dead ends logged yet."));
				return;
			}

			for (const obs of attempt.observations) {
				const row = el("div", "os-observation-item");
				row.dataset.osObservationId = obs.id;

				const rowHeader = el("div", "os-observation-item-header");
				const pills = el("div", "os-observation-pills");
				pills.append(
					el("span", `os-pill os-pill-obs-${obs.kind}`, OBSERVATION_KIND_LABELS[obs.kind]),
				);
				const partLabel = findSubpartLabel(task.subparts, obs.subpartId);
				if (partLabel) {
					pills.append(el("span", "os-pill", partLabel));
				}
				pills.append(
					el("span", "os-pill os-timer-pill", formatDurationMs(obs.activeTimeMsAtLog)),
				);
				rowHeader.append(pills);

				if (!readOnly) {
					const removeSlot = el("div", "os-actions");
					mountButton(
						ctx.ui,
						removeSlot,
						"Remove",
						async () => {
							setWorkspaceError("");
							try {
								await runAttemptMutation<AttemptMutationOutput>(
									"remove-attempt-observation",
									(expectedRevision) => ({
										attemptId: latestAttempt.id,
										observationId: obs.id,
										expectedRevision,
									}),
								);
							} catch (cause) {
								if (!shellSignal.aborted) {
									setWorkspaceError(errorMessage(cause));
								}
							}
						},
						listSignal,
						{ variant: "ghost" },
					);
					rowHeader.append(removeSlot);
				}

				row.append(rowHeader, el("p", "os-observation-text", obs.text));
				obsListHost.append(row);
			}
		};

		const renderVerificationObservations = (attempt: AttemptRecord): void => {
			verificationListHost.replaceChildren();
			const runs = attempt.verificationObservations ?? [];
			if (runs.length === 0) {
				verificationListHost.append(el("p", "os-muted", "No local verification runs recorded yet."));
				return;
			}
			for (const run of runs) {
				const row = el("div", "os-verification-item");
				row.dataset.osVerificationId = run.id;
				row.append(
					el("p", "os-verification-purpose", `${run.phase} · ${run.runtime} · ${run.approval}`),
					el("pre", "os-verification-command", `${run.executable} ${run.args.join(" ")}`.trim()),
				);
				if (run.process) {
					row.append(
						el(
							"p",
							"os-muted",
							`status ${run.process.status}${run.process.exitCode !== null ? ` · exit ${run.process.exitCode}` : ""}`,
						),
					);
					if (run.process.stdout) row.append(el("pre", "os-verification-stdout", run.process.stdout));
					if (run.process.stderr) row.append(el("pre", "os-verification-stderr", run.process.stderr));
				} else if (run.approval === "denied") {
					row.append(el("p", "os-muted", "Learner denied this script. No process was spawned."));
				} else if (run.approval === "refused_off") {
					row.append(el("p", "os-muted", "Verifier was OFF. No process was spawned."));
				}
				verificationListHost.append(row);
			}
		};

		const mediaSection = el("section", "os-attempt-section os-attempt-media-section");
		mediaSection.append(el("h4", "os-section-heading", mediaHeadingForTrack(initialTask.trackId)));
		const mediaError = el("p", "os-error");

		if (!readOnly) {
			const mediaControls = el("div", "os-attempt-media-controls");
			const captionInput = el("input", "os-input");
			captionInput.type = "text";
			captionInput.name = "attachmentCaption";
			captionInput.setAttribute("aria-label", "Attachment caption");
			captionInput.placeholder = "Optional caption for photo or sketch";

			let mediaSubpartSelect: HTMLSelectElement | null = null;
			if (initialTask.subparts.length > 0) {
				mediaSubpartSelect = createSubpartSelect(
					"attachmentSubpartId",
					"Attachment sub-part",
					initialTask.subparts,
				);
			}

			if (localDraft) {
				const prior = localDraft.attachment;
				captionInput.value = prior?.caption ?? "";
				if (mediaSubpartSelect && prior?.subpartId) setSelectValue(mediaSubpartSelect, prior.subpartId);
				shellSignal.addEventListener("abort", () => {
					localDraft.attachment = { caption: captionInput.value, subpartId: mediaSubpartSelect?.value };
				}, { once: true });
			}
			const photoInput = el("input", "os-file-input");
			photoInput.type = "file";
			photoInput.name = "attemptPhotoFile";
			photoInput.accept = PHOTO_ACCEPT;

			photoInput.addEventListener(
				"change",
				() => {
					const file = photoInput.files?.[0];
					photoInput.value = "";
					if (!file || shellSignal.aborted) return;
					mediaError.textContent = "";
					mediaError.removeAttribute("role");
					const caption = captionInput.value.trim();
					const subpartId =
						mediaSubpartSelect && mediaSubpartSelect.value ? mediaSubpartSelect.value : undefined;
					const upload = readImageFileAsDataUrl(file, shellSignal, "Attachment")
						.then(({ mimeType, dataUrl }) =>
							runAttemptMutation<AddAttemptAttachmentOutput>(
								"add-attempt-attachment",
								(expectedRevision) => ({
									attemptId: latestAttempt.id,
									kind: "photo",
									src: dataUrl,
									mimeType,
									caption,
									...(subpartId ? { subpartId } : {}),
									expectedRevision,
								}),
								() => {
									captionInput.value = "";
								},
							),
						);
					pendingPhotos.add(upload);
					void upload.catch((cause) => {
						if (!shellSignal.aborted) {
							mediaError.textContent = errorMessage(cause);
							mediaError.setAttribute("role", "alert");
						}
					}).finally(() => pendingPhotos.delete(upload));
				},
				{ signal: shellSignal },
			);

			const mediaInputsRow = el("div", "os-attempt-media-inputs");
			mediaInputsRow.append(captionInput);
			if (mediaSubpartSelect) {
				mediaInputsRow.append(mediaSubpartSelect);
			}

			const mediaButtonsRow = el("div", "os-actions");
			mountButton(
				ctx.ui,
				mediaButtonsRow,
				"Attach photo / diagram...",
				() => {
					photoInput.click();
				},
				shellSignal,
				{ variant: "outline", icon: uploadIcon },
			);

			mountButton(
				ctx.ui,
				mediaButtonsRow,
				"Capture sketch...",
				() => {
					mediaError.textContent = "";
					mediaError.removeAttribute("role");
					const initialPart =
						(mediaSubpartSelect && mediaSubpartSelect.value) || activeSubpartId || undefined;
					openSketchPadDialog({
						ctx,
						parentSignal: shellSignal,
						subparts: latestTask.subparts,
						initialCaption: captionInput.value.trim(),
						...(initialPart ? { initialSubpartId: initialPart } : {}),
						onSave: async (payload) => {
							await runAttemptMutation<AddAttemptAttachmentOutput>(
								"add-attempt-attachment",
								(expectedRevision) => ({
									attemptId: latestAttempt.id,
									kind: "sketch",
									src: payload.dataUrl,
									mimeType: payload.mimeType,
									caption: payload.caption,
									...(payload.subpartId ? { subpartId: payload.subpartId } : {}),
									expectedRevision,
								}),
								() => {
									captionInput.value = "";
								},
							);
						},
					});
				},
				shellSignal,
				{ variant: "outline", icon: penIcon },
			);

			mediaControls.append(mediaInputsRow, photoInput, mediaButtonsRow, mediaError);
			mediaSection.append(mediaControls);
		}

		const galleryHost = el("div", "os-attempt-media-gallery");
		mediaSection.append(galleryHost);

		let galleryScope = lifetime(shellSignal);
		let lastAttSig: string | null = null;
		const renderAttachments = (attempt: AttemptRecord, task: PublicTaskView): void => {
			const sig = attachmentsSignature(attempt.attachments);
			if (sig === lastAttSig) return;
			lastAttSig = sig;
			galleryScope.abort();
			galleryScope = lifetime(shellSignal);
			const galSignal = galleryScope.signal;
			galleryHost.replaceChildren();

			if (attempt.attachments.length === 0) {
				galleryHost.append(el("p", "os-muted", "No photos or sketches attached yet."));
				return;
			}

			for (const att of attempt.attachments) {
				const card = el("figure", "os-attempt-media-card");
				card.dataset.osAttachmentId = att.id;

				const validSrc = isValidCspImageSrc(att.src, att.mimeType);
				if (validSrc) {
					const img = el("img", "os-attempt-media-img");
					img.src = att.src;
					img.alt = att.caption || (att.kind === "sketch" ? "Captured sketch" : "Attached photo");
					card.append(img);
				} else {
					const blocked = el("p", "os-error", "Blocked attachment with disallowed image source.");
					blocked.setAttribute("role", "alert");
					card.append(blocked);
				}

				const meta = el("div", "os-attempt-media-meta");
				meta.append(el("span", "os-pill", att.kind === "sketch" ? "Sketch" : "Photo"));
				const partLabel = findSubpartLabel(task.subparts, att.subpartId);
				if (partLabel) {
					meta.append(el("span", "os-pill", partLabel));
				}
				card.append(meta);

				if (att.caption) {
					card.append(el("figcaption", "os-diagram-caption", att.caption));
				}

				const cardActions = el("div", "os-actions");
				if (validSrc) {
					mountButton(
						ctx.ui,
						cardActions,
						"Inspect",
						() => openInspectAttachmentDialog(att, task.subparts, shellSignal),
						galSignal,
						{ variant: "outline" },
					);
				}
				if (!readOnly) {
					mountButton(
						ctx.ui,
						cardActions,
						"Remove",
						async () => {
							setWorkspaceError("");
							try {
								await runAttemptMutation<AttemptMutationOutput>(
									"remove-attempt-attachment",
									(expectedRevision) => ({
										attemptId: latestAttempt.id,
										attachmentId: att.id,
										expectedRevision,
									}),
								);
							} catch (cause) {
								if (!shellSignal.aborted) {
									setWorkspaceError(errorMessage(cause));
								}
							}
						},
						galSignal,
						{ variant: "ghost" },
					);
				}
				card.append(cardActions);
				galleryHost.append(card);
			}
		};

		const hintPanel = initialAttempt.contest ? null : mountHintPanel({
			ctx,
			signal: shellSignal,
			readOnly,
			initialAttempt,
			initialTask,
			getSnapshot,
			publish,
			flushBeforeRequest: () => flushDirtyDraftsInternal(true),
			focusObservationInput: () => {
				if (!obsTextarea || shellSignal.aborted) return;
				obsTextarea.scrollIntoView?.({ block: "nearest" });
				obsTextarea.focus?.();
			},
			syncClockOffset,
		});

		const shellRoot = el("div", "os-attempt-shell");
		shellRoot.append(headerCard);
		const iaio = initialTask.trackId === "IAIO" ? mountIaioWorkspace({
			ctx, signal: shellSignal, initialAttempt, readOnly, getSnapshot,
			defaultDirectory: initialTask.workspaceLinks?.iaioWorkspacePath,
			localDraft,
			flush: () => flushDirtyDraftsInternal(true),
			publish: publishAttemptResult,
		}) : null;
		const ioi = initialTask.trackId === "IOI" ? mountIoiWorkspace({
			ctx, signal: shellSignal, initialAttempt, readOnly,
			onChange: (draft) => {
				dirtyIoiDraft = draft;
				draftStatusEl.textContent = "Unsaved changes";
				scheduleAutosave();
			},
			async run(mode, requestId, beginDispatch) {
				await flushDirtyDraftsInternal(true);
				if (shellSignal.aborted || !beginDispatch()) return;
				if (dirtyIoiDraft) throw new Error("Your code changed during save. Run it again.");
				const state = getSnapshot();
				if (!state) throw new Error("Olympiad Studio state is not loaded.");
				const result = await ctx.call<AttemptMutationOutput>("run-ioi-tests", {
					attemptId: initialAttempt.id, expectedRevision: state.revisions.attempts, mode, requestId,
					expectedTasksRevision: state.revisions.tasks,
				});
				if (shellSignal.aborted) return;
				publishAttemptResult(result);
			},
		}) : null;
		if (!readOnly && !inContest && isCritiqueTrackId(initialTask.trackId)) {
			const pending = el("div", "os-actions");
			pending.hidden = true;
			const message = el("p", "os-muted");
			message.setAttribute("role", "status");
			pending.append(message);
			contentHost.append(pending);
			let cancelled = false;
			let dispatched = false;
			const cancel = async (): Promise<void> => {
				cancelled = true;
				message.textContent = "Cancelling critique…";
				if (!dispatched || ctx.signal.aborted) return;
				try {
					await ctx.call("cancel-attempt-critique", { attemptId: initialAttempt.id });
				} catch (cause) {
					if (!shellSignal.aborted) setWorkspaceError(errorMessage(cause));
				}
			};
			mountButton(ctx.ui, pending, "Cancel critique", cancel, shellSignal, { variant: "ghost" });
			shellSignal.addEventListener("abort", () => {
				if (dispatched && !getSnapshot()?.attempts.find((a) => a.id === initialAttempt.id)?.critique) {
					void cancel();
				}
			}, { once: true });
			mountButton(ctx.ui, attemptActionsSlot, "Submit for critique", async () => {
				if (ioi?.running || iaio?.running) {
					setWorkspaceError("Wait for the local run or cancel it before submitting.");
					return;
				}
				if (iaio?.unboundChanges) {
					setWorkspaceError("Bind the updated workspace before submitting.");
					return;
				}
				if (hintPanel?.pending) {
					setWorkspaceError("Wait for the current hint or cancel it before submitting.");
					return;
				}
				setWorkspaceError("");
				cancelled = false;
				shellRoot.inert = true;
				pending.hidden = false;
				message.textContent = "Saving your work…";
				try {
					await flushDirtyDraftsInternal(true);
					if (shellSignal.aborted || cancelled) return;
					const state = getSnapshot();
					if (!state) throw new Error("Olympiad Studio state is not loaded.");
					message.textContent = latestTask.spoilerLock.state === "none"
						? "Checking the AI pre-solve and grading your work…"
						: "Grading your work against the rubric…";
					dispatched = true;
					const stopWatch = startPendingVerificationWatch({
						ctx,
						signal: shellSignal,
						getSnapshot,
						publish,
						onCancel: cancel,
					});
					let result: SubmitAttemptCritiqueOutput;
					try {
						result = await ctx.call<SubmitAttemptCritiqueOutput>("submit-attempt-critique", {
							attemptId: initialAttempt.id,
							expectedRevision: state.revisions.attempts,
							requestId: createClientRequestId("critique"),
						});
					} finally {
						stopWatch();
					}
					dispatched = false;
					if (!shellSignal.aborted) publish(result.state);
				} catch (cause) {
					if (!shellSignal.aborted && !cancelled) setWorkspaceError(errorMessage(cause));
				} finally {
					dispatched = false;
					shellRoot.inert = false;
					pending.hidden = true;
					if (!shellSignal.aborted && cancelled) setWorkspaceError("Critique cancelled.");
				}
			}, shellSignal, { variant: "default" });
		}
		const syncReview = mountCritiqueReview(shellRoot, initialAttempt, initialTask, deps, shellSignal);
		shellRoot.append(referenceDetails);
		if (subpartsSection) {
			shellRoot.append(subpartsSection);
		}
		if (ioi) shellRoot.append(ioi.element);
		if (iaio) shellRoot.append(iaio.element);
		shellRoot.append(scratchpadSection, observationsSection, verificationSection);
		if (hintPanel) shellRoot.append(hintPanel.element);
		shellRoot.append(mediaSection);
		contentHost.append(shellRoot);

		const sync = (attempt: AttemptRecord, task: PublicTaskView): void => {
			latestAttempt = attempt;
			latestTask = task;
			if (currentState) syncReview?.(currentState, task);
			titleEl.textContent = task.title;
			renderBadges(attempt, task);
			if (readOnly) {
				soloBanner.textContent = "";
				soloBanner.hidden = true;
			} else if (inContest) {
				soloBanner.textContent = "The shared clock keeps running when you switch tasks or leave. Hints and solutions are locked. Grading starts on submission or expiry.";
			} else {
				soloBanner.hidden = false;
				const nextSoloBanner =
					attempt.hints.length === 0
						? "Solo mode — AI coach remains silent until you explicitly request a hint or submit for critique."
						: attempt.hints.length >= HINT_LADDER.length
							? "All 4 staged hints (H1-H4) have been dispensed for this attempt."
							: `Hinting active (${attempt.hints.length}/4 staged hints used) — log a new observation or dead end before unlocking the next rung.`;
				if (soloBanner.textContent !== nextSoloBanner) {
					soloBanner.textContent = nextSoloBanner;
				}
			}
			syncTimerModeControls(attempt);
			updateCompletedSummary(attempt);
			updateTimer(attempt);
			if (task.statement !== lastStatementText) {
				lastStatementText = task.statement;
				statementPreview.update({ text: task.statement });
			}
			renderReferenceDiagrams(task);
			ioi?.sync(attempt, task.workspaceLinks?.ioiTestdataPath, dirtyIoiDraft);
			iaio?.sync(attempt);

			if (!scratchpadDraft.dirty && scratchpadTextarea.value !== attempt.scratchpad) {
				scratchpadDraft.value = attempt.scratchpad;
				scratchpadTextarea.value = attempt.scratchpad;
				updateScratchpadPreview(attempt.scratchpad);
			}

			syncSubpartsFromAttempt?.(attempt, task);
			renderObservations(attempt, task);
			renderVerificationObservations(attempt);
			hintPanel?.update(attempt, task);
			renderAttachments(attempt, task);
		};

		sync(initialAttempt, initialTask);

		return {
			attemptId: initialAttempt.id,
			taskId: initialTask.id,
			status: initialAttempt.status,
			hasCritique: !!initialAttempt.critique,
			readOnly,
			subpartsKey: subpartSignature(initialTask.subparts),
			scope: shellScope,
			setDraftStatus(text: string) {
				if (!shellSignal.aborted) {
					draftStatusEl.textContent = text;
				}
			},
			sync,
			updateTimer,
		};
	}

	function renderWorkspace(contestEnded = false): void {
		if (signal.aborted || !currentState) return;
		const state = currentState;

		const focused = state.attempts.find(a => a.contest?.status === "active" && a.contest.selectedAt !== null);
		if (focused) selectedAttemptId = focused.id;
		if (
			!selectedAttemptId ||
			!state.attempts.some((entry) => entry.id === selectedAttemptId)
		) {
			selectedAttemptId = pickDefaultAttemptId(state.attempts);
		}

		renderSwitcher(state);

		if (!selectedAttemptId) {
			renderEmptyState();
			return;
		}

		const attempt = state.attempts.find((entry) => entry.id === selectedAttemptId);
		const task = attempt ? state.tasks.find((entry) => entry.id === attempt.taskId) : undefined;
		if (!attempt || !task) {
			renderEmptyState();
			return;
		}

		const readOnly = attempt.timer.state === "stopped";
		const subpartsKey = subpartSignature(task.subparts);
		const canReuseShell =
			activeShell !== null &&
			activeShell.attemptId === attempt.id &&
			activeShell.taskId === task.id &&
			activeShell.status === attempt.status &&
			activeShell.hasCritique === !!attempt.critique &&
			activeShell.readOnly === readOnly &&
			activeShell.subpartsKey === subpartsKey;

		if (canReuseShell && activeShell) {
			activeShell.sync(attempt, task);
		} else {
			activeShell = mountAttemptShell(attempt, task);
		}

		syncTimerInterval();
		contestReview.update(state, attempt, isVisible || contestEnded);
	}

	async function changeContest(attempt: AttemptRecord, action: "submit" | "abort" | "expire" | { attemptId: string }) {
		const contest = attempt.contest;
		if (changingContest || signal.aborted || contest?.status !== "active") return;
		changingContest = true;
		contentHost.inert = true;
		switcherSelect.disabled = true;
		setWorkspaceError("");
		try {
			if (action === "expire") {
				const state = await ctx.call<StudioState>("get-state");
				if (!signal.aborted) publishAttemptResult({ state });
				return;
			}
			await flushDirtyDrafts(true);
			const state = getSnapshot();
			if (!state || signal.aborted || activeShell?.attemptId !== attempt.id || activeShell.readOnly) return;
			const current = { contestId: contest.id, expectedRevision: state.revisions.attempts };
			const result = typeof action === "object"
				? await ctx.call<ContestOutput>("switch-contest-task", { ...current, attemptId: action.attemptId })
				: await ctx.call<ContestOutput>("finish-contest", { ...current, action });
			if (!signal.aborted) publishAttemptResult(result);
		} catch (cause) {
			setWorkspaceError(errorMessage(cause));
		} finally {
			contentHost.inert = false;
			switcherSelect.disabled = false;
			changingContest = false;
		}
	}

	async function openAttempt(attemptId: string): Promise<void> {
		if (signal.aborted) return;
		const focused = currentState?.attempts.find(a => a.contest?.status === "active" && a.contest.selectedAt !== null);
		if (focused && focused.id !== attemptId) {
			setSelectValue(switcherSelect, focused.id);
			const target = currentState?.attempts.find(a => a.id === attemptId);
			if (target?.contest?.id === focused.contest?.id) await changeContest(focused, { attemptId });
			return;
		}
		if (activeShell && activeShell.attemptId !== attemptId && !activeShell.readOnly && hasDirtyEdits()) {
			const previous = activeShell;
			setSelectValue(switcherSelect, previous.attemptId);
			await flushDirtyDraftsInternal(false);
			if (signal.aborted || activeShell !== previous || hasDirtyEdits()) return;
		}
		setWorkspaceError("");
		selectedAttemptId = attemptId;
		if (!currentState) {
			currentState = getSnapshot();
			if (currentState) {
				syncClockOffset(currentState.serverNow);
			}
		}
		renderWorkspace();
	}

	return {
		element: root,
		update(state: StudioState): void {
			if (signal.aborted) return;
			const running = currentState?.attempts.find(a => a.contest?.status === "active")?.contest;
			const contestEnded = !!running && !state.attempts.some(a => a.contest?.id === running.id && a.contest.status === "active");
			if (contestEnded) contestDrafts.clear();
			currentState = state;
			syncClockOffset(state.serverNow);
			renderWorkspace(contestEnded);
		},
		openAttempt,
		flushDirtyDrafts,
		setVisible,
	};
}
