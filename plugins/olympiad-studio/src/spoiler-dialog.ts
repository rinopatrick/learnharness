import type { PluginFrontendContext } from "learnharness-plugin-api";
import type {
	ConfirmTaskSpoilerUnlockOutput,
	RequestTaskSpoilerUnlockOutput,
	StudioState,
} from "./protocol.ts";
import { el, lifetime, mountButton, openStudioDialog } from "./ui-helpers.ts";

export interface SpoilerUnlockTaskRef {
	readonly id: string;
	readonly title: string;
	readonly hasReferenceSolution: boolean;
	readonly hasMarkingScheme: boolean;
}

export interface SpoilerUnlockDialogDeps {
	ctx: PluginFrontendContext;
	getSnapshot: () => StudioState | null;
	publish: (next: StudioState) => void;
	parentSignal: AbortSignal;
	task: SpoilerUnlockTaskRef;
	onUnlocked: (taskId: string) => void;
}

interface PendingUnlockHandshake {
	readonly unlockToken: string;
	readonly warning: string;
	readonly expectedRevision: number;
}

function formatStoredItems(task: SpoilerUnlockTaskRef): string {
	const items: string[] = [];
	if (task.hasReferenceSolution) items.push("reference solution");
	if (task.hasMarkingScheme) items.push("marking scheme");
	return items.length > 0 ? items.join(" and ") : "reference solution";
}

export function openSpoilerUnlockDialog(deps: SpoilerUnlockDialogDeps): void {
	const { ctx, getSnapshot, publish, parentSignal, task, onUnlocked } = deps;
	if (parentSignal.aborted || ctx.signal.aborted) return;

	openStudioDialog(
		ctx.ui,
		ctx.signal,
		"Spoiler Lock",
		parentSignal,
		({ body, actions, signal: dialogSignal, run, setError, close }) => {
			let step: 1 | 2 = 1;
			let pending: PendingUnlockHandshake | null = null;
			let stepScope = lifetime(dialogSignal);

			const renderStep = (): void => {
				if (dialogSignal.aborted) return;
				stepScope.abort();
				stepScope = lifetime(dialogSignal);
				const stepSignal = stepScope.signal;
				body.replaceChildren();
				actions.replaceChildren();

				const storedLabel = formatStoredItems(task);

				if (step === 1) {
					body.append(
						el("p", "os-step-indicator", "Step 1 of 2 — Spoiler Lock Warning"),
						el(
							"p",
							"os-spoiler-warning",
							`You are about to unlock the concealed ${storedLabel} for "${task.title}".`,
						),
						el(
							"p",
							"os-muted",
							"Unlocking permanently marks this Task as solution-viewed. All subsequent Attempts will record as re-attempt (after solution) rather than blind solo.",
						),
					);

					mountButton(
						ctx.ui,
						actions,
						"Continue to final confirmation",
						run(async () => {
							const latest = getSnapshot();
							if (!latest) throw new Error("Olympiad Studio state is not loaded.");
							const response = await ctx.call<RequestTaskSpoilerUnlockOutput>(
								"request-task-spoiler-unlock",
								{
									taskId: task.id,
									expectedRevision: latest.revisions.tasks,
								},
							);
							if (dialogSignal.aborted) return;
							pending = {
								unlockToken: response.unlockToken,
								warning: response.warning,
								expectedRevision: response.expectedRevision,
							};
							step = 2;
							renderStep();
						}),
						stepSignal,
						{ variant: "default" },
					);

					mountButton(
						ctx.ui,
						actions,
						"Cancel",
						() => {
							pending = null;
							close();
						},
						stepSignal,
						{ variant: "ghost" },
					);
					return;
				}

				const activePending = pending;
				if (!activePending) {
					step = 1;
					renderStep();
					return;
				}

				body.append(
					el("p", "os-step-indicator", "Step 2 of 2 — Final Confirmation"),
					el("p", "os-spoiler-warning", activePending.warning),
					el(
						"p",
						"os-muted",
						`Confirm permanent unlock for "${task.title}"? This action cannot be undone.`,
					),
				);

				mountButton(
					ctx.ui,
					actions,
					"Reveal solution permanently",
					run(async () => {
						const result = await ctx.call<ConfirmTaskSpoilerUnlockOutput>(
							"confirm-task-spoiler-unlock",
							{
								taskId: task.id,
								unlockToken: activePending.unlockToken,
								acknowledged: true,
								expectedRevision: activePending.expectedRevision,
							},
						);
						if (dialogSignal.aborted) return;
						pending = null;
						publish(result.state);
						onUnlocked(task.id);
						close();
					}),
					stepSignal,
					{ variant: "destructive" },
				);

				mountButton(
					ctx.ui,
					actions,
					"Back",
					() => {
						pending = null;
						setError("");
						step = 1;
						renderStep();
					},
					stepSignal,
					{ variant: "outline" },
				);

				mountButton(
					ctx.ui,
					actions,
					"Cancel",
					() => {
						pending = null;
						close();
					},
					stepSignal,
					{ variant: "ghost" },
				);
			};

			renderStep();
		},
		{
			hideDefaultCancel: true,
			dialogClassName: "os-spoiler-dialog",
		},
	);
}
