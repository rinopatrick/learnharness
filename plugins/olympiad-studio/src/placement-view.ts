import type { PluginFrontendContext } from "learnharness-plugin-api";
import { flattenSyllabusNodes, type TrackId } from "./domain.ts";
import {
	preferredImportTier,
	type PublicAwaitingPlacementRun,
	type PublicCompletedPlacementRun,
	type PublicPlacementRun,
} from "./placement.ts";
import type {
	CancelPlacementOutput,
	StartAttemptOutput,
	StartPlacementOutput,
	StudioState,
	SubmitPlacementAnswerOutput,
} from "./protocol.ts";
import {
	el,
	errorMessage,
	mountButton,
	mountMarkdownBlock,
	openStudioDialog,
	wrapField,
} from "./ui-helpers.ts";

export interface PlacementViewDeps {
	readonly ctx: PluginFrontendContext;
	readonly getState: () => StudioState | null;
	readonly publish: (next: StudioState) => void;
	readonly parentSignal: AbortSignal;
	readonly openImport: (trackId: TrackId, preferredTier: "T1" | "T2") => void;
	readonly openAttempt: (attemptId: string) => void;
	readonly onError: (message: string) => void;
}

export interface PlacementViewHandle {
	openTrackPlacement(trackId: TrackId): void;
	openBranchPlacement(trackId: TrackId, branchNodeId: string): Promise<void>;
	resumeIfActive(state: StudioState, trackId: TrackId): void;
}

function isAwaiting(run: PublicPlacementRun): run is PublicAwaitingPlacementRun {
	return run.status === "awaiting_answer";
}

function isCompleted(run: PublicPlacementRun): run is PublicCompletedPlacementRun {
	return run.status === "completed";
}

export function mountPlacementView(deps: PlacementViewDeps): PlacementViewHandle {
	let dialogOpen = false;
	let resumedTrack: TrackId | null = null;

	function currentRevision(): number {
		return deps.getState()?.revisions.placement ?? 0;
	}

	function openPicker(trackId: TrackId): void {
		const state = deps.getState();
		if (!state || deps.parentSignal.aborted || dialogOpen) return;
		dialogOpen = true;
		openStudioDialog(
			deps.ctx.ui,
			deps.ctx.signal,
			"Diagnostic Placement",
			deps.parentSignal,
			({ body, actions, signal, close, setError }) => {
				body.append(
					el(
						"p",
						"os-muted",
						"Choose one syllabus branch. Diagnostic Placement starts at T1 and uses 3-5 checks.",
					),
				);
				const list = el("div", "os-placement-picker");
				for (const node of flattenSyllabusNodes(state.syllabi[trackId])) {
					mountButton(
						deps.ctx.ui,
						list,
						node.title,
						() => {
							close();
							dialogOpen = false;
							void startBranch(trackId, node.id);
						},
						signal,
					);
				}
				body.append(list);
				mountButton(deps.ctx.ui, actions, "Close", () => {
					close();
					dialogOpen = false;
				}, signal, { variant: "ghost" });
				void setError;
			},
			{
				hideDefaultCancel: true,
				onClose: () => {
					dialogOpen = false;
				},
				dialogClassName: "os-placement-dialog",
			},
		);
	}

	async function startBranch(trackId: TrackId, branchNodeId: string): Promise<void> {
		if (deps.parentSignal.aborted) return;
		dialogOpen = true;
		try {
			const started = await deps.ctx.call<StartPlacementOutput>("start-placement", {
				trackId,
				branchNodeId,
				expectedRevision: currentRevision(),
			});
			deps.publish(started.state);
			openRunDialog(started.run);
		} catch (cause) {
			dialogOpen = false;
			deps.onError(errorMessage(cause));
		}
	}

	function openRunDialog(run: PublicPlacementRun): void {
		if (deps.parentSignal.aborted) return;
		dialogOpen = true;
		openStudioDialog(
			deps.ctx.ui,
			deps.ctx.signal,
			"Diagnostic Placement",
			deps.parentSignal,
			({ body, actions, signal, close, setError, run: runAction }) => {
				const render = (next: PublicPlacementRun): void => {
					body.replaceChildren();
					actions.replaceChildren();
					if (isAwaiting(next)) {
						renderAwaiting(next, body, actions, signal, setError, runAction, render, close);
						return;
					}
					if (isCompleted(next)) {
						renderSummary(next, body, actions, signal, setError, runAction, close);
					}
				};
				render(run);
			},
			{
				hideDefaultCancel: true,
				onClose: () => {
					dialogOpen = false;
				},
				dialogClassName: "os-placement-dialog",
			},
		);
	}

	function renderAwaiting(
		run: PublicAwaitingPlacementRun,
		body: HTMLElement,
		actions: HTMLElement,
		signal: AbortSignal,
		setError: (message: string) => void,
		runAction: (action: () => Promise<void>) => () => Promise<void>,
		rerender: (run: PublicPlacementRun) => void,
		close: () => void,
	): void {
		body.append(
			el("p", "os-muted", `${run.trackId} · ${run.branchTitle}`),
			el(
				"p",
				"os-placement-progress",
				`Check ${run.openCheck.index} · ${run.openCheck.probeTier} · ${run.openCheck.checksCompleted} completed · ${run.openCheck.minChecks}-${run.openCheck.maxChecks} checks`,
			),
		);
		mountMarkdownBlock(deps.ctx.ui, body, run.openCheck.prompt, signal);
		const answer = el("textarea", "os-textarea");
		answer.name = "placementAnswer";
		answer.rows = 6;
		wrapField(body, "Your answer", answer);
		mountButton(
			deps.ctx.ui,
			actions,
			"Submit answer",
			runAction(async () => {
				const text = answer.value.trim();
				if (text.length === 0) {
					setError("Write an answer before submitting this Diagnostic Placement check.");
					return;
				}
				const stepped = await deps.ctx.call<SubmitPlacementAnswerOutput>("submit-placement-answer", {
					runId: run.id,
					checkId: run.openCheck.id,
					answer: text,
					expectedRevision: currentRevision(),
				});
				deps.publish(stepped.state);
				rerender(stepped.run);
			}),
			signal,
			{ variant: "default" },
		);
		mountButton(
			deps.ctx.ui,
			actions,
			"Cancel Diagnostic Placement",
			runAction(async () => {
				const cancelled = await deps.ctx.call<CancelPlacementOutput>("cancel-placement", {
					runId: run.id,
					expectedRevision: currentRevision(),
				});
				deps.publish(cancelled.state);
				close();
				dialogOpen = false;
			}),
			signal,
			{ variant: "ghost" },
		);
	}

	function renderSummary(
		run: PublicCompletedPlacementRun,
		body: HTMLElement,
		actions: HTMLElement,
		signal: AbortSignal,
		setError: (message: string) => void,
		runAction: (action: () => Promise<void>) => () => Promise<void>,
		close: () => void,
	): void {
		body.append(
			el("p", "os-placement-tier", `Placed Tier: ${run.placement.tier}`),
			el("p", "os-muted", `${run.trackId} · ${run.branchTitle} · ${run.placement.checkCount} checks`),
		);
		if (run.summary.foundationalGaps.length > 0) {
			const gaps = el("ul", "os-placement-gaps");
			for (const gap of run.summary.foundationalGaps) {
				gaps.append(el("li", undefined, `${gap.skillFocus} (${gap.probeTier}): ${gap.evidence}`));
			}
			body.append(el("h3", "os-section-heading", "Foundational gaps"), gaps);
		}
		if (run.summary.teachDraft) {
			mountButton(
				deps.ctx.ui,
				actions,
				"Start in Teach",
				() => {
					deps.ctx.app.openDraft(run.summary.teachDraft!);
				},
				signal,
				{ variant: "default" },
			);
		}
		mountButton(
			deps.ctx.ui,
			actions,
			"Start Recommended Task",
			runAction(async () => {
				const recommended = run.summary.recommended;
				if (recommended.kind === "import") {
					close();
					dialogOpen = false;
					deps.openImport(recommended.trackId, preferredImportTier(run.placement.tier));
					return;
				}
				const state = deps.getState();
				const inProgress = state?.attempts.find(
					(attempt) => attempt.taskId === recommended.taskId && attempt.status === "in_progress",
				);
				if (inProgress) {
					close();
					dialogOpen = false;
					deps.openAttempt(inProgress.id);
					return;
				}
				if (!state) return;
				try {
					const launched = await deps.ctx.call<StartAttemptOutput>("start-attempt", {
						taskId: recommended.taskId,
						expectedRevision: state.revisions.attempts,
					});
					deps.publish(launched.state);
					close();
					dialogOpen = false;
					deps.openAttempt(launched.attempt.id);
				} catch (cause) {
					setError(errorMessage(cause));
				}
			}),
			signal,
			{ variant: "default" },
		);
		mountButton(
			deps.ctx.ui,
			actions,
			"Close",
			() => {
				close();
				dialogOpen = false;
			},
			signal,
			{ variant: "ghost" },
		);
	}

	return {
		openTrackPlacement(trackId) {
			const state = deps.getState();
			const active = state?.activePlacementRuns[trackId];
			if (active) {
				openRunDialog(active);
				return;
			}
			openPicker(trackId);
		},
		async openBranchPlacement(trackId, branchNodeId) {
			await startBranch(trackId, branchNodeId);
		},
		resumeIfActive(state, trackId) {
			const active = state.activePlacementRuns[trackId];
			if (!active) {
				if (resumedTrack === trackId) resumedTrack = null;
				return;
			}
			if (dialogOpen || resumedTrack === trackId) return;
			resumedTrack = trackId;
			openRunDialog(active);
		},
	};
}
