import { hasSubmittableAttemptWork, type AttemptRecord } from "./attempts.ts";
import { contestMembers } from "./contest.ts";
import type { AttemptCritiqueRecord } from "./critique.ts";
import { ERROR_TAXONOMY_BY_TAG } from "./postmortem.ts";

function points(critique: AttemptCritiqueRecord, outcome: "solved" | "partial") {
	switch (critique.trackId) {
		case "IMO":
			return { score: critique.score, max: critique.maxScore };
		case "IPhO":
			return { score: critique.totalScore, max: critique.maxScore };
		case "IOI":
			return { score: outcome === "solved" ? 1 : 0, max: 1 };
		case "IAIO":
			return {
				score: round(critique.theory.reduce((sum, criterion) => sum + criterion.awardedPoints, 0)),
				max: round(critique.theory.reduce((sum, criterion) => sum + criterion.maxPoints, 0)),
			};
	}
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}

export function contestScorecard(attempts: readonly AttemptRecord[], contestId: string) {
	const members = contestMembers(attempts, contestId);
	const first = members[0];
	if (!first) throw new Error("Contest not found.");
	const track = first.trackId;
	const unit = track === "IOI" ? "solved" : track === "IAIO" ? "theory points" : "points";
	const counts = new Map<string, number>();
	const rows = members.map(attempt => {
		const { critique, postmortem } = attempt;
		if (!critique) throw new Error("Contest grading is incomplete.");
		const tags = postmortem?.errorTags ?? critique.suggestedErrorTags;
		const labels = tags.map(tag => ERROR_TAXONOMY_BY_TAG[tag].label);
		for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
		return {
			attemptId: attempt.id,
			taskId: attempt.taskId,
			spent: attempt.timer.activeTimeMs,
			unanswered: !hasSubmittableAttemptWork(attempt),
			experiments: critique.trackId === "IAIO" ? critique.experiments : undefined,
			gap: [...labels, postmortem?.keyGapSummary].filter(Boolean).join(" · "),
			...points(critique, attempt.status === "completed" ? attempt.outcome : critique.suggestedOutcome),
		};
	});
	return {
		track, unit, rows,
		budget: first.timer.budgetMinutes * 60_000,
		elapsed: rows.reduce((sum, row) => sum + row.spent, 0),
		priorities: [...counts].sort((a, b) => b[1] - a[1]),
		total: round(rows.reduce((sum, row) => sum + row.score, 0)),
		max: round(rows.reduce((sum, row) => sum + row.max, 0)),
	};
}
