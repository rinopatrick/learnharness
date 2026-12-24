import type { AttemptRecord, StoredAttemptRecord, StoppedAttemptTimer } from "./attempts.ts";
import { isPlainObject, isValidNodeId } from "./domain.ts";
import { hasExactKeys, isValidIsoTimestamp } from "./media.ts";

type ContestEnd = "submitted" | "expired" | "aborted";

export type ContestEntry = {
	id: string;
	position: number;
	allocatedMs: number;
} & (
	| { status: "active"; selectedAt: string | null }
	| { status: ContestEnd; endedAt: string }
);

export function contestDeadlineMs(attempt: AttemptRecord): number {
	return Date.parse(attempt.timer.wallStartAt) + attempt.timer.budgetMinutes * 60_000;
}

export function contestAllocationMs(attempt: AttemptRecord, nowMs: number): number {
	const entry = attempt.contest;
	if (!entry) return 0;
	if (entry.status !== "active" || entry.selectedAt === null) return entry.allocatedMs;
	const until = Math.min(nowMs, contestDeadlineMs(attempt));
	return entry.allocatedMs + Math.max(0, until - Date.parse(entry.selectedAt));
}

export function contestMembers(attempts: readonly AttemptRecord[], contestId: string): AttemptRecord[] {
	return attempts.filter(a => a.contest?.id === contestId).sort((a, b) => a.contest!.position - b.contest!.position);
}

export function isValidContestEntry(value: unknown): value is ContestEntry {
	if (!isPlainObject(value) || !isValidNodeId(value.id)) return false;
	const { position, allocatedMs, status } = value;
	if (typeof position !== "number" || !Number.isInteger(position) || position < 0 || position >= 4 ||
		typeof allocatedMs !== "number" || !Number.isSafeInteger(allocatedMs) || allocatedMs < 0) return false;
	const common = ["id", "position", "allocatedMs", "status"];
	if (status === "active") {
		return hasExactKeys(value, [...common, "selectedAt"]) &&
			(value.selectedAt === null || isValidIsoTimestamp(value.selectedAt));
	}
	return (status === "submitted" || status === "expired" || status === "aborted") &&
		hasExactKeys(value, [...common, "endedAt"]) && isValidIsoTimestamp(value.endedAt);
}

export function isValidContestLedger(attempts: readonly StoredAttemptRecord[]): boolean {
	const groups = new Map<string, AttemptRecord[]>();
	for (const attempt of attempts) {
		if (!("contest" in attempt) || !attempt.contest) continue;
		const group = groups.get(attempt.contest.id);
		if (group) group.push(attempt);
		else groups.set(attempt.contest.id, [attempt]);
	}
	let hasActive = false;
	for (const members of groups.values()) {
		if (members.length < 2 || members.length > 4) return false;
		const first = members[0]!;
		const contest = first.contest!;
		if (contest.status === "active") {
			if (hasActive) return false;
			hasActive = true;
		}
		const tasks = new Set<string>();
		const positions = new Set<number>();
		let selectedAt: string | null = null;
		let allocated = 0;
		for (const member of members) {
			const entry = member.contest!;
			if (member.trackId !== first.trackId || member.createdAt !== first.createdAt ||
				member.timer.budgetMinutes !== first.timer.budgetMinutes || entry.status !== contest.status ||
				tasks.has(member.taskId) || entry.position >= members.length || positions.has(entry.position)) return false;
			if (member.critique && (entry.status === "active" || entry.status === "aborted" ||
				member.critique.submittedAt !== entry.endedAt ||
				member.critique.activeTimeMsAtSubmit !== entry.allocatedMs)) return false;
			tasks.add(member.taskId);
			positions.add(entry.position);
			allocated += entry.allocatedMs;
			if (entry.status === "active") {
				if (entry.selectedAt === null) continue;
				if (selectedAt !== null) return false;
				selectedAt = entry.selectedAt;
			} else if (contest.status === "active" || entry.endedAt !== contest.endedAt) return false;
		}
		const accountedUntil = contest.status === "active" ? selectedAt : contest.endedAt;
		if (!accountedUntil || allocated !== Date.parse(accountedUntil) - Date.parse(first.createdAt)) return false;
		const deadline = contestDeadlineMs(first);
		if (contest.status === "expired" ? Date.parse(accountedUntil) !== deadline : Date.parse(accountedUntil) >= deadline) return false;
	}
	return true;
}

function selectedTask(attempts: readonly AttemptRecord[], contestId: string, at: string): AttemptRecord {
	const selected = attempts.find(a =>
		a.contest?.id === contestId && a.contest.status === "active" && a.contest.selectedAt !== null,
	);
	if (!selected || selected.contest?.status !== "active" || !selected.contest.selectedAt) {
		throw new Error("No active task for this contest.");
	}
	if (!isValidIsoTimestamp(at) || Date.parse(at) < Date.parse(selected.contest.selectedAt)) {
		throw new Error("The clock moved behind the last contest switch.");
	}
	return selected;
}

export function switchContestTask(
	attempts: readonly AttemptRecord[], contestId: string, attemptId: string, nowIso: string,
): AttemptRecord[] {
	const selected = selectedTask(attempts, contestId, nowIso);
	const nowMs = Date.parse(nowIso);
	if (nowMs >= contestDeadlineMs(selected)) throw new Error("The contest has expired.");
	if (!attempts.some(a => a.id === attemptId && a.contest?.id === contestId)) {
		throw new Error("The requested task does not belong to this contest.");
	}
	return attempts.map(attempt => {
		const entry = attempt.contest;
		if (attempt.stage !== "solo" || entry?.id !== contestId || entry.status !== "active" ||
			(attempt !== selected && attempt.id !== attemptId)) return attempt;
		return {
			...attempt,
			contest: {
				...entry, allocatedMs: contestAllocationMs(attempt, nowMs),
				selectedAt: attempt.id === attemptId ? nowIso : null,
			},
			updatedAt: nowIso,
		};
	});
}

export function finishContest(
	attempts: readonly AttemptRecord[], contestId: string, status: ContestEnd, endedAt: string,
): AttemptRecord[] {
	const selected = selectedTask(attempts, contestId, endedAt);
	const deadline = contestDeadlineMs(selected);
	if (Date.parse(endedAt) >= deadline) {
		endedAt = new Date(deadline).toISOString();
		status = "expired";
	}
	const endMs = Date.parse(endedAt);
	return attempts.map((attempt): AttemptRecord => {
		const entry = attempt.contest;
		if (entry?.id !== contestId) return attempt;
		const allocatedMs = contestAllocationMs(attempt, endMs);
		const timer: StoppedAttemptTimer = {
			strictTimed: true, state: "stopped", budgetMinutes: attempt.timer.budgetMinutes,
			wallStartAt: attempt.timer.wallStartAt, activeTimeMs: allocatedMs,
			wallTimeMs: endMs - Date.parse(attempt.timer.wallStartAt),
			lastResumedAt: null, pausedAt: null, wallEndAt: endedAt,
		};
		const base = { ...attempt, timer, updatedAt: endedAt };
		const contest = { id: contestId, position: entry.position, allocatedMs, endedAt };
		if (status === "aborted") {
			return {
				...base, contest: { ...contest, status }, stage: "abandoned",
				status: "abandoned", outcome: "abandoned", completedAt: endedAt,
			};
		}
		return {
			...base, contest: { ...contest, status }, stage: "critique",
			status: "in_progress", outcome: "in_progress", completedAt: null,
		};
	});
}
