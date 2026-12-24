import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	ATTEMPT_ACTIVE_STAGES,
	ATTEMPT_ATTACHMENT_KINDS,
	ATTEMPT_STAGES,
	MAX_ATTEMPT_ATTACHMENTS,
	MAX_ATTEMPT_NOTES_LENGTH,
	MAX_ATTEMPT_OBSERVATIONS,
	MAX_ATTEMPT_SCRATCHPAD_LENGTH,
	MAX_ATTEMPT_TOTAL_ATTACHMENT_BYTES,
	MAX_OBSERVATION_TEXT_LENGTH,
	MAX_SUBPART_DERIVATION_LENGTH,
	MAX_SUBPART_FINAL_ANSWER_LENGTH,
	MAX_SUBPART_UNITS_LENGTH,
	OBSERVATION_KINDS,
	OBSERVATION_KIND_LABELS,
	addAttemptAttachment,
	addAttemptObservation,
	completeAttemptRecord,
	computeTimerSnapshot,
	createAttemptRecord,
	isValidAttemptList,
	isValidAttemptRecord,
	isValidLegacyAttemptRecordV55,
	isValidStoredAttemptList,
	normalizeStoredAttemptList,
	normalizeStoredAttemptRecord,
	pauseAttemptRecord,
	removeAttemptAttachment,
	removeAttemptObservation,
	resumeAttemptRecord,
	saveAttemptDraft,
	type ActiveAttemptRecord,
	type AttemptRecord,
	type LegacyAttemptRecordV55,
} from "../src/attempts.ts";
import { MAX_DIAGRAM_BYTES } from "../src/media.ts";
import { StoreCorruptError, createOlympiadStores } from "../src/storage.ts";
import { createTaskRecord, unlockTaskSpoiler, type StoredTaskRecord } from "../src/tasks.ts";

const T0 = "2026-12-22T10:00:00.000Z";
const T0_MS = Date.parse(T0);

function plusMinutes(minutes: number): string {
	return new Date(T0_MS + minutes * 60_000).toISOString();
}

function plusMs(ms: number): string {
	return new Date(T0_MS + ms).toISOString();
}

const TINY_PNG = "data:image/png;base64,iVBORw0KGgo=";
const TINY_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJ";
const TINY_WEBP = "data:image/webp;base64,UklGRh4AAABX";
const TINY_GIF = "data:image/gif;base64,R0lGODlhAQAB";

function makeIpHoTask(overrides?: { solutionViewed?: boolean }): StoredTaskRecord {
	const base = createTaskRecord({
		id: "task-ipho-pendulum",
		trackId: "IPhO",
		tier: "T4",
		title: "Coupled Magnetic Pendulum",
		statement: "Analyze small oscillations of two coupled magnetic pendulums.",
		subparts: [
			{ id: "part-a1", label: "A.1", prompt: "Find the normal mode frequencies.", maxPoints: 4 },
			{ id: "part-a2", label: "A.2", prompt: "Compute the beat period.", maxPoints: 3 },
		],
		sourceKind: "curated_external",
		originFormat: "manual",
		soloMinutes: 150,
		spoilerVault: { referenceSolution: "Linearize the Lagrangian around equilibrium." },
		createdAt: T0,
	});
	return overrides?.solutionViewed ? unlockTaskSpoiler(base, plusMinutes(5)) : base;
}

describe("attempt creation, silent solo entry, and provenance tagging", () => {
	test("enters silent solo stage with blind_solo vs re_attempt_after_solution and default or custom budgetMinutes", () => {
		assert.deepEqual(ATTEMPT_ACTIVE_STAGES, ["solo", "hinting", "critique", "postmortem"]);
		assert.deepEqual(ATTEMPT_STAGES, ["solo", "hinting", "critique", "postmortem", "completed", "abandoned"]);

		const blindTask = makeIpHoTask();
		const flexible = createAttemptRecord(blindTask, {
			id: "att-flex",
			notes: "Initial plan",
			createdAt: T0,
		});

		assert.equal(flexible.stage, "solo");
		assert.equal(flexible.status, "in_progress");
		assert.equal(flexible.outcome, "in_progress");
		assert.equal(flexible.provenance, "blind_solo");
		assert.equal(flexible.hintsUsed, 0);
		assert.equal(flexible.scratchpad, "");
		assert.equal(flexible.notes, "Initial plan");
		assert.deepEqual(flexible.observations, []);
		assert.deepEqual(flexible.attachments, []);
		assert.deepEqual(flexible.subpartAnswers, []);
		assert.equal(flexible.completedAt, null);
		assert.deepEqual(flexible.timer, {
			strictTimed: false,
			state: "running",
			budgetMinutes: 150,
			wallStartAt: T0,
			activeTimeMs: 0,
			wallTimeMs: 0,
			lastResumedAt: T0,
			pausedAt: null,
			wallEndAt: null,
		});
		assert.equal(isValidAttemptRecord(flexible), true);

		const viewedTask = makeIpHoTask({ solutionViewed: true });
		const strict = createAttemptRecord(viewedTask, {
			id: "att-strict",
			strictTimed: true,
			budgetMinutes: 90,
			createdAt: plusMinutes(10),
		});

		assert.equal(strict.stage, "solo");
		assert.equal(strict.provenance, "re_attempt_after_solution");
		assert.equal(strict.timer.strictTimed, true);
		assert.equal(strict.timer.state, "running");
		assert.equal(strict.timer.budgetMinutes, 90);
		assert.equal(strict.timer.activeTimeMs, 0);
		assert.equal(strict.timer.lastResumedAt, strict.timer.wallStartAt);
		assert.equal(isValidAttemptRecord(strict), true);

		assert.throws(
			() => createAttemptRecord(blindTask, { id: "att-bad-budget", budgetMinutes: 3, createdAt: T0 }),
			/minutes/i,
		);
		assert.throws(
			() => createAttemptRecord(blindTask, { id: "att-bad-budget-hi", budgetMinutes: 601, createdAt: T0 }),
			/minutes/i,
		);
		assert.throws(
			() => createAttemptRecord(blindTask, { id: "bad id with spaces", createdAt: T0 }),
			/attempt ID/i,
		);
		assert.throws(
			() => createAttemptRecord(blindTask, { id: "att-bad-ts", createdAt: "not-a-timestamp" }),
			/ISO-8601/i,
		);
		assert.throws(
			() =>
				createAttemptRecord(blindTask, {
					id: "att-long-notes",
					notes: "x".repeat(MAX_ATTEMPT_NOTES_LENGTH + 1),
					createdAt: T0,
				}),
			/notes/i,
		);
	});
});

describe("persistent timer state machine (Flexible and Strict Timed)", () => {
	test("accumulates active vs wall time across multiple pause/resume cycles and clamps negative clock skew", () => {
		const task = makeIpHoTask();
		const started = createAttemptRecord(task, {
			id: "att-cycle",
			budgetMinutes: 60,
			createdAt: T0,
		});

		const paused1 = pauseAttemptRecord(started, plusMinutes(15));
		assert.equal(started.timer.state, "running", "pauseAttemptRecord must not mutate input");
		assert.equal(paused1.timer.state, "paused");
		assert.equal(paused1.timer.activeTimeMs, 15 * 60_000);
		assert.equal(paused1.timer.wallTimeMs, 15 * 60_000);
		assert.equal(paused1.timer.lastResumedAt, null);
		assert.equal(paused1.timer.pausedAt, plusMinutes(15));

		const snapWhilePaused = computeTimerSnapshot(paused1.timer, Date.parse(plusMinutes(40)));
		assert.equal(snapWhilePaused.state, "paused");
		assert.equal(snapWhilePaused.paused, true);
		assert.equal(snapWhilePaused.canPause, false);
		assert.equal(snapWhilePaused.canResume, true);
		assert.equal(snapWhilePaused.activeTimeMs, 15 * 60_000);
		assert.equal(snapWhilePaused.wallTimeMs, 40 * 60_000);
		assert.equal(snapWhilePaused.remainingMs, 45 * 60_000);
		assert.equal(snapWhilePaused.overtimeMs, 0);
		assert.equal(snapWhilePaused.budgetElapsed, false);

		const resumed1 = resumeAttemptRecord(paused1, plusMinutes(40));
		assert.equal(resumed1.timer.state, "running");
		assert.equal(resumed1.timer.activeTimeMs, 15 * 60_000);
		assert.equal(resumed1.timer.wallTimeMs, 40 * 60_000);
		assert.equal(resumed1.timer.lastResumedAt, plusMinutes(40));
		assert.equal(resumed1.timer.pausedAt, null);

		const paused2 = pauseAttemptRecord(resumed1, plusMinutes(50));
		assert.equal(paused2.timer.activeTimeMs, 25 * 60_000);
		assert.equal(paused2.timer.wallTimeMs, 50 * 60_000);

		const resumed2 = resumeAttemptRecord(paused2, plusMinutes(70));
		assert.equal(resumed2.timer.activeTimeMs, 25 * 60_000);
		assert.equal(resumed2.timer.wallTimeMs, 70 * 60_000);

		const skewedSnapshot = computeTimerSnapshot(resumed2.timer, Date.parse(plusMinutes(60)));
		assert.equal(skewedSnapshot.activeTimeMs, 25 * 60_000);
		assert.equal(skewedSnapshot.wallTimeMs, 70 * 60_000);

		const skewedPause = pauseAttemptRecord(resumed2, plusMinutes(65));
		assert.equal(skewedPause.timer.activeTimeMs, 25 * 60_000);
		assert.equal(skewedPause.timer.wallTimeMs, 70 * 60_000);
		assert.equal(isValidAttemptRecord(skewedPause), true);

		const completedWhilePaused = completeAttemptRecord(task, skewedPause, {
			outcome: "partial",
			completedAt: plusMinutes(90),
		});
		assert.equal(completedWhilePaused.stage, "completed");
		assert.equal(completedWhilePaused.status, "completed");
		assert.equal(completedWhilePaused.timer.state, "stopped");
		assert.equal(completedWhilePaused.timer.activeTimeMs, 25 * 60_000);
		assert.equal(completedWhilePaused.timer.wallTimeMs, 90 * 60_000);
		assert.equal(completedWhilePaused.timer.wallEndAt, plusMinutes(90));
		assert.equal(isValidAttemptRecord(completedWhilePaused), true);

		const stoppedLaterSnap = computeTimerSnapshot(
			completedWhilePaused.timer,
			Date.parse(plusMinutes(500)),
		);
		assert.equal(stoppedLaterSnap.activeTimeMs, 25 * 60_000);
		assert.equal(stoppedLaterSnap.wallTimeMs, 90 * 60_000);
		assert.equal(stoppedLaterSnap.canPause, false);
		assert.equal(stoppedLaterSnap.canResume, false);
	});

	test("enforces Strict Timed timer invariants, exact budgetElapsed threshold, overtime, and illegal transition errors", () => {
		const task = makeIpHoTask();
		const strict = createAttemptRecord(task, {
			id: "att-strict-exam",
			strictTimed: true,
			budgetMinutes: 60,
			createdAt: T0,
		});

		const budgetMs = 60 * 60_000;

		const justBefore = computeTimerSnapshot(strict.timer, T0_MS + budgetMs - 1);
		assert.equal(justBefore.strictTimed, true);
		assert.equal(justBefore.canPause, false);
		assert.equal(justBefore.canResume, false);
		assert.equal(justBefore.activeTimeMs, budgetMs - 1);
		assert.equal(justBefore.remainingMs, 1);
		assert.equal(justBefore.overtimeMs, 0);
		assert.equal(justBefore.budgetElapsed, false);

		const exactThreshold = computeTimerSnapshot(strict.timer, T0_MS + budgetMs);
		assert.equal(exactThreshold.activeTimeMs, budgetMs);
		assert.equal(exactThreshold.remainingMs, 0);
		assert.equal(exactThreshold.overtimeMs, 0);
		assert.equal(exactThreshold.budgetElapsed, true);

		const overtime = computeTimerSnapshot(strict.timer, T0_MS + budgetMs + 12_500);
		assert.equal(overtime.activeTimeMs, budgetMs + 12_500);
		assert.equal(overtime.wallTimeMs, budgetMs + 12_500);
		assert.equal(overtime.remainingMs, 0);
		assert.equal(overtime.overtimeMs, 12_500);
		assert.equal(overtime.budgetElapsed, true);

		assert.throws(() => pauseAttemptRecord(strict, plusMinutes(10)), /Strict Timed/i);
		assert.throws(() => resumeAttemptRecord(strict, plusMinutes(10)), /Strict Timed/i);

		const flex = createAttemptRecord(task, { id: "att-flex-errs", createdAt: T0 });
		assert.throws(() => resumeAttemptRecord(flex, plusMinutes(5)), /not paused/i);
		const flexPaused = pauseAttemptRecord(flex, plusMinutes(5));
		assert.throws(() => pauseAttemptRecord(flexPaused, plusMinutes(6)), /already paused/i);

		const doneStrict = completeAttemptRecord(task, strict, {
			outcome: "solved",
			hintsUsed: 0,
			scratchpad: "Final proof complete.",
			completedAt: plusMs(budgetMs + 12_500),
		});
		assert.equal(doneStrict.timer.state, "stopped");
		assert.equal(doneStrict.timer.strictTimed, true);
		assert.equal(doneStrict.timer.activeTimeMs, budgetMs + 12_500);
		assert.equal(doneStrict.timer.wallTimeMs, budgetMs + 12_500);
		assert.equal(doneStrict.scratchpad, "Final proof complete.");
		assert.equal(isValidAttemptRecord(doneStrict), true);

		assert.throws(() => pauseAttemptRecord(doneStrict, plusMinutes(90)), /already completed/i);
		assert.throws(() => resumeAttemptRecord(doneStrict, plusMinutes(90)), /already completed/i);

		const abandoned = completeAttemptRecord(task, flex, {
			outcome: "abandoned",
			completedAt: plusMinutes(20),
		});
		assert.equal(abandoned.stage, "abandoned");
		assert.equal(abandoned.status, "abandoned");
		assert.equal(abandoned.outcome, "abandoned");
		assert.equal(abandoned.timer.state, "stopped");
		assert.throws(() => pauseAttemptRecord(abandoned, plusMinutes(25)), /already abandoned/i);
	});
});

describe("draft saving and IPhO subpart answer upserts", () => {
	test("saves scratchpad, notes, and per-subpart patches while preserving untouched subparts and timer active state", () => {
		const task = makeIpHoTask();
		const started = createAttemptRecord(task, { id: "att-draft", createdAt: T0 });

		const draft1 = saveAttemptDraft(task, started, {
			scratchpad: "Using small-angle approximation $\\sin\\theta \\approx \\theta$.",
			notes: "Check magnetic dipole coupling sign.",
			subpartAnswers: [
				{
					subpartId: "part-a1",
					derivation: "$\\omega_+ = \\sqrt{g/L + 2k/m}$",
					finalAnswer: "sqrt(g/L + 2k/m)",
					units: "rad/s",
				},
				{
					subpartId: "part-a2",
					derivation: "$T_b = 2\\pi / |\\omega_+ - \\omega_-|$",
					finalAnswer: "4.2",
					units: "s",
				},
			],
			updatedAt: plusMinutes(12),
		});

		assert.equal(started.scratchpad, "", "saveAttemptDraft must not mutate input");
		assert.equal(draft1.subpartAnswers.length, 2);
		assert.equal(draft1.timer.activeTimeMs, 0);
		assert.equal(draft1.timer.lastResumedAt, T0);
		assert.equal(draft1.timer.wallTimeMs, 12 * 60_000);
		assert.equal(draft1.updatedAt, plusMinutes(12));

		const draft2 = saveAttemptDraft(task, draft1, {
			subpartAnswers: [{ subpartId: "part-a1", finalAnswer: "sqrt(g/L + 2k/m), sqrt(g/L)" }],
			updatedAt: plusMinutes(18),
		});

		const partA1 = draft2.subpartAnswers.find((entry) => entry.subpartId === "part-a1")!;
		const partA2 = draft2.subpartAnswers.find((entry) => entry.subpartId === "part-a2")!;
		assert.equal(partA1.derivation, "$\\omega_+ = \\sqrt{g/L + 2k/m}$");
		assert.equal(partA1.finalAnswer, "sqrt(g/L + 2k/m), sqrt(g/L)");
		assert.equal(partA1.units, "rad/s");
		assert.equal(partA1.updatedAt, plusMinutes(18));
		assert.equal(partA2.finalAnswer, "4.2");
		assert.equal(partA2.updatedAt, plusMinutes(12));

		assert.throws(
			() => saveAttemptDraft(task, draft2, { updatedAt: plusMinutes(19) }),
			/at least one/i,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					subpartAnswers: [{ subpartId: "part-unknown", finalAnswer: "0" }],
					updatedAt: plusMinutes(19),
				}),
			/part-unknown/,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					subpartAnswers: [
						{ subpartId: "part-a1", finalAnswer: "1" },
						{ subpartId: "part-a1", finalAnswer: "2" },
					],
					updatedAt: plusMinutes(19),
				}),
			/Duplicate/i,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					scratchpad: "s".repeat(MAX_ATTEMPT_SCRATCHPAD_LENGTH + 1),
					updatedAt: plusMinutes(19),
				}),
			/scratchpad/i,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					subpartAnswers: [
						{ subpartId: "part-a1", derivation: "d".repeat(MAX_SUBPART_DERIVATION_LENGTH + 1) },
					],
					updatedAt: plusMinutes(19),
				}),
			/derivation/i,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					subpartAnswers: [
						{ subpartId: "part-a1", finalAnswer: "a".repeat(MAX_SUBPART_FINAL_ANSWER_LENGTH + 1) },
					],
					updatedAt: plusMinutes(19),
				}),
			/finalAnswer/i,
		);
		assert.throws(
			() =>
				saveAttemptDraft(task, draft2, {
					subpartAnswers: [{ subpartId: "part-a1", units: "u".repeat(MAX_SUBPART_UNITS_LENGTH + 1) }],
					updatedAt: plusMinutes(19),
				}),
			/units/i,
		);

		const unlockedTask = unlockTaskSpoiler(task, plusMinutes(20));
		const finished = completeAttemptRecord(unlockedTask, draft2, {
			outcome: "solved",
			hintsUsed: 0,
			subpartAnswers: [{ subpartId: "part-a2", finalAnswer: "4.18", units: "s" }],
			completedAt: plusMinutes(25),
		});
		assert.equal(finished.provenance, "re_attempt_after_solution");
		assert.equal(finished.subpartAnswers.find((entry) => entry.subpartId === "part-a2")?.finalAnswer, "4.18");
		assert.equal(finished.subpartAnswers.find((entry) => entry.subpartId === "part-a1")?.units, "rad/s");

		assert.throws(
			() => saveAttemptDraft(task, finished, { scratchpad: "late edit", updatedAt: plusMinutes(26) }),
			/already completed/i,
		);
	});
});

describe("structured observation log", () => {
	test("adds and removes observations across all kinds with activeTimeMsAtLog, subpart validation, and bounds", () => {
		assert.deepEqual(OBSERVATION_KINDS, ["observation", "dead_end", "hypothesis", "sub_result"]);
		assert.equal(OBSERVATION_KIND_LABELS.dead_end, "Dead end");
		assert.equal(OBSERVATION_KIND_LABELS.sub_result, "Sub-result");

		const task = makeIpHoTask();
		let attempt: ActiveAttemptRecord = createAttemptRecord(task, { id: "att-obs", createdAt: T0 });

		const r1 = addAttemptObservation(task, attempt, {
			id: "obs-1",
			kind: "hypothesis",
			text: "  Energy splits symmetrically between modes  ",
			subpartId: "part-a1",
			createdAt: plusMinutes(8),
		});
		assert.equal(r1.observation.text, "Energy splits symmetrically between modes");
		assert.equal(r1.observation.subpartId, "part-a1");
		assert.equal(r1.observation.activeTimeMsAtLog, 8 * 60_000);
		assert.equal(attempt.observations.length, 0, "addAttemptObservation must not mutate input");

		attempt = pauseAttemptRecord(r1.attempt, plusMinutes(10));
		const r2 = addAttemptObservation(task, attempt, {
			id: "obs-2",
			kind: "dead_end",
			text: "Small-angle expansion breaks for large dipole tilt.",
			createdAt: plusMinutes(25),
		});
		assert.equal(r2.observation.activeTimeMsAtLog, 10 * 60_000);
		assert.equal(r2.observation.subpartId, undefined);
		assert.equal(r2.attempt.observations.length, 2);

		assert.throws(
			() =>
				addAttemptObservation(task, r2.attempt, {
					id: "obs-bad-kind",
					kind: "guess" as never,
					text: "Invalid kind",
					createdAt: plusMinutes(26),
				}),
			/kind/i,
		);
		assert.throws(
			() =>
				addAttemptObservation(task, r2.attempt, {
					id: "obs-empty",
					kind: "observation",
					text: "   \n\t  ",
					createdAt: plusMinutes(26),
				}),
			/1-/,
		);
		assert.throws(
			() =>
				addAttemptObservation(task, r2.attempt, {
					id: "obs-too-long",
					kind: "observation",
					text: "a".repeat(MAX_OBSERVATION_TEXT_LENGTH + 1),
					createdAt: plusMinutes(26),
				}),
			new RegExp(String(MAX_OBSERVATION_TEXT_LENGTH)),
		);
		assert.throws(
			() =>
				addAttemptObservation(task, r2.attempt, {
					id: "obs-bad-part",
					kind: "sub_result",
					text: "Bad subpart ref",
					subpartId: "part-missing",
					createdAt: plusMinutes(26),
				}),
			/part-missing/,
		);
		assert.throws(
			() =>
				addAttemptObservation(task, r2.attempt, {
					id: "obs-1",
					kind: "observation",
					text: "Duplicate id",
					createdAt: plusMinutes(26),
				}),
			/Duplicate/i,
		);

		const afterRemove = removeAttemptObservation(r2.attempt, "obs-1", plusMinutes(27));
		assert.deepEqual(
			afterRemove.observations.map((obs) => obs.id),
			["obs-2"],
		);
		assert.throws(
			() => removeAttemptObservation(afterRemove, "obs-nonexistent", plusMinutes(28)),
			/not found/i,
		);

		let full = createAttemptRecord(task, { id: "att-obs-full", createdAt: T0 });
		for (let i = 0; i < MAX_ATTEMPT_OBSERVATIONS; i++) {
			full = addAttemptObservation(task, full, {
				id: `o-${i}`,
				kind: OBSERVATION_KINDS[i % OBSERVATION_KINDS.length]!,
				text: `Note ${i}`,
				createdAt: plusMs(i * 1000),
			}).attempt;
		}
		assert.equal(full.observations.length, MAX_ATTEMPT_OBSERVATIONS);
		assert.throws(
			() =>
				addAttemptObservation(task, full, {
					id: "o-overflow",
					kind: "observation",
					text: "One too many",
					createdAt: plusMinutes(5),
				}),
			new RegExp(String(MAX_ATTEMPT_OBSERVATIONS)),
		);
	});
});

describe("IMO/IPhO input media attachments (photo and sketch)", () => {
	test("validates CSP-safe image sources, kinds, subpart refs, single 2 MiB and total 12 MiB caps", () => {
		assert.deepEqual(ATTEMPT_ATTACHMENT_KINDS, ["photo", "sketch"]);

		const task = makeIpHoTask();
		let attempt: ActiveAttemptRecord = createAttemptRecord(task, { id: "att-media", createdAt: T0 });

		const photoRes = addAttemptAttachment(task, attempt, {
			id: "img-photo-1",
			kind: "photo",
			src: TINY_JPEG,
			mimeType: "image/jpeg",
			caption: "  Handwritten page 1  ",
			subpartId: "part-a1",
			createdAt: plusMinutes(3),
		});
		assert.equal(photoRes.attachment.kind, "photo");
		assert.equal(photoRes.attachment.caption, "Handwritten page 1");
		assert.equal(photoRes.attachment.subpartId, "part-a1");

		const sketchRes = addAttemptAttachment(task, photoRes.attempt, {
			id: "img-sketch-1",
			kind: "sketch",
			src: "/sketches/free-body-diagram.png",
			mimeType: "image/png",
			caption: "FBD sketch",
			createdAt: plusMinutes(4),
		});
		assert.equal(sketchRes.attachment.kind, "sketch");
		assert.equal(sketchRes.attempt.attachments.length, 2);

		const webpRes = addAttemptAttachment(task, sketchRes.attempt, {
			id: "img-webp-1",
			kind: "photo",
			src: TINY_WEBP,
			mimeType: "image/webp",
			createdAt: plusMinutes(5),
		});
		assert.equal(webpRes.attachment.caption, "");

		const gifRes = addAttemptAttachment(task, webpRes.attempt, {
			id: "img-gif-1",
			kind: "sketch",
			src: TINY_GIF,
			mimeType: "image/gif",
			createdAt: plusMinutes(6),
		});
		assert.equal(gifRes.attempt.attachments.length, 4);

		for (const badSrc of [
			"blob:https://localhost/abc",
			"http://example.com/proof.png",
			"https://example.com/proof.png",
			"javascript:alert(1)",
			"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			TINY_JPEG,
		]) {
			assert.throws(
				() =>
					addAttemptAttachment(task, gifRes.attempt, {
						id: "img-bad",
						kind: "photo",
						src: badSrc,
						mimeType: "image/png",
						createdAt: plusMinutes(7),
					}),
				/img-src/i,
				`Expected rejection for ${badSrc}`,
			);
		}

		assert.throws(
			() =>
				addAttemptAttachment(task, gifRes.attempt, {
					id: "img-bad-part",
					kind: "photo",
					src: TINY_PNG,
					mimeType: "image/png",
					subpartId: "part-nonexistent",
					createdAt: plusMinutes(7),
				}),
			/part-nonexistent/,
		);

		const afterRemove = removeAttemptAttachment(gifRes.attempt, "img-photo-1", plusMinutes(8));
		assert.equal(afterRemove.attachments.length, 3);
		assert.throws(
			() => removeAttemptAttachment(afterRemove, "img-missing", plusMinutes(9)),
			/not found/i,
		);

		const twoMiB = `data:image/png;base64,${Buffer.alloc(MAX_DIAGRAM_BYTES, 7).toString("base64")}`;
		const overTwoMiB = `data:image/png;base64,${Buffer.alloc(MAX_DIAGRAM_BYTES + 1, 7).toString("base64")}`;

		assert.throws(
			() =>
				addAttemptAttachment(task, attempt, {
					id: "img-over-2m",
					kind: "photo",
					src: overTwoMiB,
					mimeType: "image/png",
					createdAt: plusMinutes(1),
				}),
			/2 MiB/i,
		);

		attempt = createAttemptRecord(task, { id: "att-12mib", createdAt: T0 });
		for (let i = 0; i < 6; i++) {
			attempt = addAttemptAttachment(task, attempt, {
				id: `big-${i}`,
				kind: "photo",
				src: twoMiB,
				mimeType: "image/png",
				createdAt: plusMs(i * 1000),
			}).attempt;
		}
		assert.equal(attempt.attachments.length, 6);
		assert.equal(isValidAttemptRecord(attempt), true);

		assert.throws(
			() =>
				addAttemptAttachment(task, attempt, {
					id: "big-overflow",
					kind: "photo",
					src: TINY_PNG,
					mimeType: "image/png",
					createdAt: plusMinutes(1),
				}),
			/12 MiB/i,
		);

		// Same-origin relative paths do not consume the inline data: byte budget.
		const withSelfPath = addAttemptAttachment(task, attempt, {
			id: "self-ok",
			kind: "sketch",
			src: "/sketches/extra.png",
			mimeType: "image/png",
			createdAt: plusMinutes(2),
		}).attempt;
		assert.equal(withSelfPath.attachments.length, 7);

		let maxCountAttempt = createAttemptRecord(task, { id: "att-12count", createdAt: T0 });
		for (let i = 0; i < MAX_ATTEMPT_ATTACHMENTS; i++) {
			maxCountAttempt = addAttemptAttachment(task, maxCountAttempt, {
				id: `c-${i}`,
				kind: "sketch",
				src: TINY_PNG,
				mimeType: "image/png",
				createdAt: plusMs(i * 1000),
			}).attempt;
		}
		assert.throws(
			() =>
				addAttemptAttachment(task, maxCountAttempt, {
					id: "c-overflow",
					kind: "sketch",
					src: TINY_PNG,
					mimeType: "image/png",
					createdAt: plusMinutes(2),
				}),
			new RegExp(String(MAX_ATTEMPT_ATTACHMENTS)),
		);
	});
});

describe("disk boundary validation and legacy #55 hydration", () => {
	test("hydrates legacy #55 active, completed, and abandoned attempts without phantom active time", () => {
		const task = makeIpHoTask();
		const legacyActive: LegacyAttemptRecordV55 = {
			id: "legacy-active",
			taskId: task.id,
			trackId: "IPhO",
			provenance: "blind_solo",
			status: "in_progress",
			outcome: "in_progress",
			hintsUsed: 0,
			notes: "Legacy in-progress notes",
			createdAt: T0,
			updatedAt: plusMinutes(12),
			completedAt: null,
		};
		const legacyCompleted: LegacyAttemptRecordV55 = {
			id: "legacy-solved",
			taskId: task.id,
			trackId: "IPhO",
			provenance: "blind_solo",
			status: "completed",
			outcome: "solved",
			hintsUsed: 1,
			notes: "Solved with one hint",
			createdAt: T0,
			updatedAt: plusMinutes(45),
			completedAt: plusMinutes(45),
		};
		const legacyAbandoned: LegacyAttemptRecordV55 = {
			id: "legacy-abandoned",
			taskId: "missing-task-id",
			trackId: "IMO",
			provenance: "re_attempt_after_solution",
			status: "abandoned",
			outcome: "abandoned",
			hintsUsed: 0,
			notes: "",
			createdAt: T0,
			updatedAt: plusMinutes(20),
			completedAt: plusMinutes(20),
		};

		assert.equal(isValidLegacyAttemptRecordV55(legacyActive), true);
		assert.equal(isValidAttemptRecord(legacyActive), false);
		assert.equal(isValidStoredAttemptList([legacyActive, legacyCompleted, legacyAbandoned]), true);

		const hydrated = normalizeStoredAttemptList([legacyActive, legacyCompleted, legacyAbandoned], [task]);
		assert.equal(isValidAttemptList(hydrated), true);

		const active = hydrated[0]!;
		assert.equal(active.status, "in_progress");
		assert.equal(active.stage, "solo");
		assert.equal(active.timer.strictTimed, false);
		assert.equal(active.timer.state, "paused");
		assert.equal(active.timer.budgetMinutes, 150);
		assert.equal(active.timer.activeTimeMs, 0);
		assert.equal(active.timer.wallTimeMs, 12 * 60_000);
		assert.equal(active.timer.pausedAt, plusMinutes(12));
		assert.equal(active.scratchpad, "");
		assert.deepEqual(active.verificationObservations, []);

		const daysLaterSnap = computeTimerSnapshot(active.timer, T0_MS + 72 * 3_600_000);
		assert.equal(daysLaterSnap.activeTimeMs, 0, "legacy active hydration must not invent phantom active time");
		assert.equal(daysLaterSnap.canResume, true);

		const solved = hydrated[1]!;
		assert.equal(solved.status, "completed");
		assert.equal(solved.stage, "completed");
		assert.equal(solved.outcome, "solved");
		assert.equal(solved.timer.state, "stopped");
		assert.equal(solved.timer.activeTimeMs, 0, "legacy completed hydration must not invent phantom active time");
		assert.equal(solved.timer.wallTimeMs, 45 * 60_000);
		assert.equal(solved.timer.wallEndAt, plusMinutes(45));

		const abandoned = hydrated[2]!;
		assert.equal(abandoned.status, "abandoned");
		assert.equal(abandoned.stage, "abandoned");
		assert.equal(abandoned.timer.budgetMinutes, 60);
		assert.equal(abandoned.timer.activeTimeMs, 0);
		assert.equal(abandoned.timer.wallTimeMs, 20 * 60_000);

		const canonical = createAttemptRecord(task, { id: "canonical-1", createdAt: T0 });
		const clonedCanonical = normalizeStoredAttemptRecord(canonical, task);
		assert.deepEqual(clonedCanonical, canonical);
		assert.notEqual(clonedCanonical, canonical);
	});

	test("strictly rejects illegal timer, stage, status, media, and byte-budget combinations", () => {
		const task = makeIpHoTask();
		const runningFlex = createAttemptRecord(task, { id: "att-base", createdAt: T0 });
		const completed = completeAttemptRecord(task, runningFlex, {
			outcome: "solved",
			completedAt: plusMinutes(30),
		});

		const illegalCases: Array<{ label: string; record: unknown }> = [
			{
				label: "strictTimed paused timer",
				record: {
					...runningFlex,
					timer: {
						strictTimed: true,
						state: "paused",
						budgetMinutes: 60,
						wallStartAt: T0,
						activeTimeMs: 0,
						wallTimeMs: 1000,
						lastResumedAt: null,
						pausedAt: plusMs(1000),
						wallEndAt: null,
					},
				},
			},
			{
				label: "strictTimed running with non-zero activeTimeMs",
				record: {
					...runningFlex,
					timer: {
						strictTimed: true,
						state: "running",
						budgetMinutes: 60,
						wallStartAt: T0,
						activeTimeMs: 500,
						wallTimeMs: 1000,
						lastResumedAt: T0,
						pausedAt: null,
						wallEndAt: null,
					},
				},
			},
			{
				label: "strictTimed running with lastResumedAt !== wallStartAt",
				record: {
					...runningFlex,
					timer: {
						strictTimed: true,
						state: "running",
						budgetMinutes: 60,
						wallStartAt: T0,
						activeTimeMs: 0,
						wallTimeMs: 1000,
						lastResumedAt: plusMs(1000),
						pausedAt: null,
						wallEndAt: null,
					},
				},
			},
			{
				label: "in_progress with stopped timer",
				record: {
					...runningFlex,
					timer: completed.timer,
				},
			},
			{
				label: "in_progress with completed stage",
				record: {
					...runningFlex,
					stage: "completed",
				},
			},
			{
				label: "completed with active timer",
				record: {
					...completed,
					timer: runningFlex.timer,
				},
			},
			{
				label: "completed with solo stage",
				record: {
					...completed,
					stage: "solo",
				},
			},
			{
				label: "abandoned with completed stage",
				record: {
					...completed,
					status: "abandoned",
					outcome: "abandoned",
					stage: "completed",
				},
			},
			{
				label: "completed with mismatched wallEndAt",
				record: {
					...completed,
					timer: {
						...completed.timer,
						wallEndAt: plusMinutes(31),
					},
				},
			},
			{
				label: "activeTimeMs exceeding wallTimeMs",
				record: {
					...completed,
					timer: {
						...completed.timer,
						activeTimeMs: 5000,
						wallTimeMs: 4000,
					},
				},
			},
			{
				label: "unsafe attachment src",
				record: {
					...runningFlex,
					attachments: [
						{
							id: "bad-att",
							kind: "photo",
							src: "blob:https://localhost/1",
							mimeType: "image/png",
							caption: "bad",
							createdAt: T0,
						},
					],
				},
			},
			{
				label: "total inline attachment bytes exceeding 12 MiB",
				record: {
					...runningFlex,
					attachments: Array.from({ length: 7 }, (_, i) => ({
						id: `att-${i}`,
						kind: "photo",
						src: `data:image/png;base64,${Buffer.alloc(MAX_DIAGRAM_BYTES, 1).toString("base64")}`,
						mimeType: "image/png",
						caption: "",
						createdAt: T0,
					})),
				},
			},
		];

		for (const item of illegalCases) {
			assert.equal(isValidAttemptRecord(item.record), false, `Expected invalid canonical: ${item.label}`);
			assert.equal(isValidStoredAttemptList([item.record]), false, `Expected invalid stored: ${item.label}`);
		}

		assert.equal(isValidAttemptList([runningFlex, runningFlex]), false);
		assert.equal(isValidStoredAttemptList([runningFlex, runningFlex]), false);
	});

	test("hydrates legacy #55 attempts.json through createOlympiadStores and fails closed on illegal timers", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "olympiad-studio-attempts-"));
		try {
			const task = makeIpHoTask();
			const stores = createOlympiadStores(dir);
			const init = stores.loadAll();
			stores.tasks.write(init.tasks.revision, [task]);

			const legacyAttempt: LegacyAttemptRecordV55 = {
				id: "att-v55",
				taskId: task.id,
				trackId: "IPhO",
				provenance: "blind_solo",
				status: "in_progress",
				outcome: "in_progress",
				hintsUsed: 0,
				notes: "Started before #56",
				createdAt: T0,
				updatedAt: plusMinutes(5),
				completedAt: null,
			};
			fs.writeFileSync(
				path.join(dir, "attempts.json"),
				`${JSON.stringify({ version: 1, revision: 3, value: [legacyAttempt] }, null, 2)}\n`,
				"utf8",
			);

			const loaded = createOlympiadStores(dir).loadAll();
			assert.equal(loaded.attempts.revision, 3);
			assert.equal(loaded.attempts.value.length, 1);
			const hydrated = loaded.attempts.value[0]!;
			assert.equal(hydrated.stage, "solo");
			assert.equal(hydrated.timer.state, "paused");
			assert.equal(hydrated.timer.budgetMinutes, 150);
			assert.equal(hydrated.timer.activeTimeMs, 0);

			assert.throws(() =>
				stores.attempts.write(3, [legacyAttempt as unknown as AttemptRecord]),
			);

			const resumed = resumeAttemptRecord(hydrated, plusMinutes(20));
			const upgraded = stores.attempts.write(3, [resumed]);
			assert.equal(upgraded.revision, 4);
			assert.equal(fs.existsSync(path.join(dir, "attempts.json.bak")), true);

			const reloaded = createOlympiadStores(dir).loadAll();
			assert.equal(reloaded.attempts.revision, 4);
			assert.equal(reloaded.attempts.value[0]?.timer.state, "running");

			fs.rmSync(path.join(dir, "attempts.json.bak"), { force: true });
			fs.writeFileSync(
				path.join(dir, "attempts.json"),
				JSON.stringify({
					version: 1,
					revision: 5,
					value: [
						{
							...resumed,
							timer: {
								...resumed.timer,
								strictTimed: true,
								state: "paused",
								lastResumedAt: null,
								pausedAt: plusMinutes(21),
							},
						},
					],
				}),
				"utf8",
			);

			assert.throws(
				() => createOlympiadStores(dir).loadAll(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "CORRUPT_STORE" &&
					error.fileName === "attempts.json",
			);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
