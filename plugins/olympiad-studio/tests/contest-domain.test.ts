import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	completeAttemptRecord, createAttemptRecord, recordAttemptCritique,
	recordAttemptPostmortem, recordAttemptVerificationObservation, type AttemptRecord,
} from "../src/attempts.ts";
import { finishContest } from "../src/contest.ts";
import type { ImoAttemptCritiqueRecord } from "../src/critique.ts";
import { createOlympiadStores } from "../src/storage.ts";

const start = "2026-12-22T10:00:00.000Z";

function participant(position: number) {
	const task = { id: `task-${position}`, trackId: "IMO" as const, soloMinutes: 270, solutionViewedAt: null };
	const attempt = createAttemptRecord(task, { id: `a-${position}`, createdAt: start, strictTimed: true });
	return {
		...attempt,
		contest: {
			id: "contest-1", position, allocatedMs: 0, status: "active" as const,
			selectedAt: position === 0 ? start : null,
		},
	};
}

test("the attempt store preserves one shared clock and rejects incomplete or contradictory contest records", t => {
	const dir = mkdtempSync(join(tmpdir(), "olympiad-contest-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const stores = createOlympiadStores(dir);
	const first = participant(0);
	const second = participant(1);
	const { revision } = stores.attempts.write(0, [first, second]);
	const invalid: AttemptRecord[][] = [
		[first],
		[first, { ...second, taskId: first.taskId }],
		[first, { ...second, trackId: "IOI" }],
		[first, { ...second, timer: { ...second.timer, budgetMinutes: 300 } }],
		[first, { ...second, contest: { ...second.contest, position: 0 } }],
		[first, { ...second, contest: { ...second.contest, selectedAt: start } }],
		[first, { ...second, contest: { ...second.contest, allocatedMs: 30_000 } }],
	];
	for (const ledger of invalid) {
		assert.throws(() => stores.attempts.write(revision, ledger), /invalid data/);
	}
	assert.deepEqual(createOlympiadStores(dir).loadAll().attempts.value, [first, second]);
});

test("a delayed review keeps the submitted work, clock and provenance frozen through Stage 4", t => {
	const dir = mkdtempSync(join(tmpdir(), "olympiad-contest-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const stores = createOlympiadStores(dir);
	const submittedAt = "2026-12-22T10:03:00.000Z";
	const reviewedAt = "2026-12-22T10:25:00.000Z";
	const first = participant(0);
	const task = { id: first.taskId, trackId: first.trackId, solutionViewedAt: reviewedAt, subparts: [] };
	const critique: ImoAttemptCritiqueRecord = {
		id: "critique", requestId: "review", trackId: "IMO", rubricKind: "imo_0_7",
		submittedAt, activeTimeMsAtSubmit: 0, groundingSource: "official_reference",
		localVerification: "disabled", uncertaintyNotices: [], summary: "Unanswered.",
		score: 0, maxScore: 7, alternativeStrategyAccepted: false, logicalGaps: [],
		milestones: [{ id: "proof", title: "Proof", awardedPoints: 0, maxPoints: 7, status: "missed", evidence: "Blank." }],
		suggestedOutcome: "partial", suggestedErrorTags: ["time_management"],
		visionMode: "none", inspectedAttachmentIds: [], model: { provider: "test", id: "coach" },
	};
	assert.throws(() => completeAttemptRecord(task, first, {
		outcome: "abandoned", completedAt: submittedAt,
	}), /contest/i);
	assert.throws(() => recordAttemptCritique(task, first, { critique, scratchpad: "Early" }), /contest/i);
	const pending = finishContest([first, participant(1)], first.contest.id, "submitted", submittedAt);
	assert.throws(() => recordAttemptCritique(task, pending[0]!, { critique, scratchpad: "Late" }), /frozen/i);
	pending[0] = recordAttemptVerificationObservation(pending[0]!, {
		id: "check", phase: "critique", approval: "denied", runtime: "python", executable: "python",
		args: [], script: "", purpose: "Check proof", requestedAt: reviewedAt, completedAt: reviewedAt,
		spawned: false, process: null,
	}, reviewedAt);
	const { revision } = stores.attempts.write(0, pending);
	const frozen = createOlympiadStores(dir).loadAll().attempts.value[0]!;
	const reviewed = recordAttemptCritique(task, frozen, { critique });
	assert.equal(reviewed.verificationObservations[0]?.id, "check");
	assert.equal(reviewed.critique.activeTimeMsAtSubmit, 180_000);
	for (const changed of [{ activeTimeMsAtSubmit: 0 }, { submittedAt: reviewedAt }]) {
		const invalid = { ...reviewed, critique: { ...reviewed.critique, ...changed } };
		assert.throws(() => stores.attempts.write(revision, [invalid, pending[1]!]), /invalid data/);
	}
	const aborted = finishContest([first, participant(1)], first.contest.id, "aborted", submittedAt);
	assert.throws(() => stores.attempts.write(revision, [{ ...aborted[0]!, critique }, aborted[1]!]), /invalid data/);
	const review = { errorTags: [], finalize: true, updatedAt: reviewedAt };
	assert.throws(() => recordAttemptPostmortem(task, reviewed, { ...review, outcome: "solved" }), /unanswered/i);
	const completed = recordAttemptPostmortem(task, reviewed, review);
	stores.attempts.write(revision, [completed, pending[1]!]);
	assert.equal(completed.outcome, "partial");
	assert.equal(completed.provenance, "blind_solo");
	assert.deepEqual(completed.timer, frozen.timer);
	assert.equal(completed.completedAt, submittedAt);
	assert.equal(completed.postmortem?.updatedAt, reviewedAt);
});
