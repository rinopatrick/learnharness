import type { PluginFrontendContext } from "learnharness-plugin-api";
import { contestScorecard } from "./contest-score.ts";
import type { StudioState } from "./protocol.ts";
import { el, errorMessage, formatDurationMs, mountButton } from "./ui-helpers.ts";

export function mountContestScorecard({ ctx, signal, state, contestId, openAttempt }: {
	ctx: PluginFrontendContext;
	signal: AbortSignal;
	state: StudioState;
	contestId: string;
	openAttempt: (attemptId: string) => void;
}): HTMLElement {
	const { track, rows, total, max, unit, elapsed, budget, priorities } = contestScorecard(state.attempts, contestId);
	const title = `${track} Mock Contest`;
	const score = `${total} / ${max} ${unit}`;
	const panel = el("section", "os-attempt-section");
	panel.setAttribute("aria-label", "Contest scorecard");
	const header = el("div", "os-attempt-section-header");
	header.append(el("h3", "os-attempt-title", title), el("strong", "os-critique-score", score));
	panel.append(header);

	const lines = [`${title} · ${score}`];
	for (const [index, row] of rows.entries()) {
		const { spent, unanswered, gap } = row;
		const task = state.tasks.find(t => t.id === row.taskId)!;
		const name = `${index + 1}. ${task.title}`;
		const share = elapsed ? ` · ${Math.round(spent / elapsed * 100)}% of time used` : "";
		const result = track === "IOI" ? (row.score ? "Solved" : "Unsolved") : `${row.score} / ${row.max}`;
		const detail = `${result}${unanswered ? " · Unanswered" : ""} · ${formatDurationMs(spent)}${share}`;
		lines.push([name, detail, gap].filter(Boolean).join(" · "));

		const item = el("div", "os-critique-item");
		const heading = el("div", "os-attempt-section-header");
		heading.append(el("strong", undefined, name));
		mountButton(ctx.ui, heading, `Review task ${index + 1}`, () => openAttempt(row.attemptId), signal);
		item.append(heading, el("span", "os-timer-inline", detail));
		if (gap) item.append(el("p", "os-muted", gap));
		if (row.experiments && !unanswered) {
			item.append(el("strong", undefined, "Experiment feedback"), el("p", "os-notes-body", row.experiments));
		}
		panel.append(item);
	}

	const pacing = `${formatDurationMs(elapsed)} used of ${formatDurationMs(budget)} · ${formatDurationMs(budget - elapsed)} remaining`;
	const priority = priorities
		.map(([gap, count]) => `${gap} (${count} of ${rows.length} tasks)`).join(" · ") || "No error tags recorded.";
	const review = el("div", "os-critique-item");
	review.append(
		el("h4", "os-section-heading", "Contest post-mortem"),
		el("strong", undefined, "Pacing"), el("span", "os-timer-inline", pacing),
		el("strong", undefined, "Priority gaps"), el("span", undefined, priority),
	);
	lines.push(`Pacing · ${pacing}`, `Priority gaps · ${priority}`);
	const actions = el("div", "os-actions");
	const error = el("p", "os-error");
	error.setAttribute("role", "alert");
	function openDraft(mode: "teach" | "practice") {
		const request = mode === "teach"
			? "Teach me the concepts behind these gaps and help me plan when to switch tasks."
			: "Give me short timed drills targeting these gaps and help me practise switching tasks.";
		try {
			error.textContent = "";
			ctx.app.openDraft({ mode, text: [request, "Keep the original solutions hidden.", "", ...lines].join("\n") });
		} catch (cause) {
			error.textContent = errorMessage(cause);
		}
	}
	mountButton(ctx.ui, actions, "Review contest in Teach", () => openDraft("teach"), signal);
	mountButton(ctx.ui, actions, "Review contest in Practice", () => openDraft("practice"), signal);
	review.append(actions, error, el("p", "os-muted", "Teach and Practice open an editable draft. Only you can send it."));
	panel.append(review);
	return panel;
}
