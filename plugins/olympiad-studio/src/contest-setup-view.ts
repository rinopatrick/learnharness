import {
	MAX_NODE_SOLO_MINUTES, MIN_NODE_SOLO_MINUTES, isValidNodeSoloMinutes, type TrackId,
} from "./domain.ts";
import type { ContestOutput } from "./protocol.ts";
import { TASK_PROVENANCE_LABELS } from "./tasks.ts";
import type { TaskBankViewDeps } from "./task-bank-view.ts";
import { createTrackSelect, el, mountButton, openStudioDialog, wrapField } from "./ui-helpers.ts";

export function openContestSetup(deps: TaskBankViewDeps, initialTrack: TrackId): void {
	const { ctx, getSnapshot, publish, beforeStartAttempt, onOpenAttempt } = deps;
	const state = getSnapshot();
	if (!state) return;
	openStudioDialog(ctx.ui, ctx.signal, "Mock Contest", deps.signal, ({ body, actions, signal, run, close }) => {
		const track = createTrackSelect(initialTrack, "contestTrack");
		const duration = el("input", "os-input");
		duration.type = "number";
		duration.name = "contestDuration";
		duration.min = String(MIN_NODE_SOLO_MINUTES);
		duration.max = String(MAX_NODE_SOLO_MINUTES);
		wrapField(body, "Track", track);
		wrapField(body, `Duration in minutes (${duration.min} to ${duration.max})`, duration);
		const tasks = el("fieldset", "os-contest-tasks");
		const count = el("p", "os-muted");
		count.setAttribute("role", "status");
		body.append(tasks, count,
			el("p", "os-notice-text", "The clock runs even when you close the app. You cannot pause, request hints or reveal solutions. The coach grades every task when you submit or time runs out."),
		);

		let choices: HTMLInputElement[] = [];
		const selected = () => choices.filter(input => input.checked).map(input => input.value);
		const start = mountButton(ctx.ui, actions, "Start contest", run(async () => {
			const taskIds = selected();
			const durationMinutes = Number(duration.value);
			await beforeStartAttempt?.();
			const latest = getSnapshot();
			if (!latest || signal.aborted) return;
			const result = await ctx.call<ContestOutput>("start-contest", {
				taskIds, durationMinutes, expectedRevision: latest.revisions.attempts,
				expectedTasksRevision: state.revisions.tasks,
			});
			if (deps.signal.aborted) return;
			publish(result.state);
			close();
			const first = result.state.attempts.find(a => a.contest?.id === result.contestId && a.contest.position === 0);
			if (first) onOpenAttempt(first.id);
		}), signal, { variant: "default" });

		function update() {
			const size = selected().length;
			for (const input of choices) input.disabled = !input.checked && size >= 4;
			count.textContent = choices.length < 2
				? "You need at least two imported tasks with no attempt in progress. Try a different track or import more tasks."
				: `${size} of 4 selected`;
			start.update({ disabled: size < 2 || size > 4 || !isValidNodeSoloMinutes(Number(duration.value)) });
		}

		const renderTasks = () => {
			duration.value = track.value === "IMO" ? "270" : "300";
			tasks.replaceChildren(el("legend", "os-label", "Choose 2 to 4 imported tasks"));
			choices = [];
			for (const task of state.tasks) {
				if (task.trackId !== track.value || task.sourceKind === "ai_generated" || task.status === "in_progress") continue;
				const input = el("input");
				input.type = "checkbox";
				input.name = "contestTask";
				input.value = task.id;
				const row = el("label", "os-checkbox-label");
				row.append(input, el("span", undefined, task.title), el("span", "os-muted",
					task.solutionViewedAt ? `${task.tier} · Solution viewed` : task.tier));
				if (task.provenance === "ungrounded") {
					row.append(el("span", "os-pill os-pill-ungrounded", TASK_PROVENANCE_LABELS[task.provenance]));
				}
				tasks.append(row);
				choices.push(input);
			}
			update();
		};
		track.addEventListener("change", renderTasks, { signal });
		duration.addEventListener("input", update, { signal });
		tasks.addEventListener("change", update, { signal });
		renderTasks();
	});
}
