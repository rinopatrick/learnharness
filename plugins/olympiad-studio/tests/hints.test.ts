import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	addAttemptObservation,
	completeAttemptRecord,
	createAttemptRecord,
	isValidAttemptList,
	isValidAttemptRecord,
	isValidLegacyAttemptRecordV55,
	isValidLegacyAttemptRecordV56,
	isValidStoredAttemptList,
	normalizeStoredAttemptList,
	pauseAttemptRecord,
	recordAttemptHint,
	removeAttemptObservation,
	type AttemptRecord,
	type LegacyAttemptRecordV55,
	type LegacyAttemptRecordV56,
} from "../src/attempts.ts";
import {
	HINT_GROUNDING_SOURCES,
	HINT_LADDER,
	HINT_RUNGS,
	HINT_RUNG_SPECS,
	HINT_VISION_MODES,
	MAX_HINTS_PER_ATTEMPT,
	MAX_HINT_TEXT_LENGTH,
	MAX_HINT_WARNINGS,
	MAX_HINT_WARNING_LENGTH,
	MAX_PRESOLVE_CAVEATS,
	MAX_PRESOLVE_CAVEAT_LENGTH,
	MAX_PRESOLVE_SOLUTION_LENGTH,
	PRESOLVE_CONFIDENCES,
	cloneAttemptHintRecord,
	cloneStoredPresolveRecord,
	computeHintGateState,
	computeTaskPresolveContentHash,
	findValidPresolveForTask,
	isHintGroundingSource,
	isHintRung,
	isHintVisionMode,
	isPresolveConfidence,
	isValidAttemptHintList,
	isValidAttemptHintRecord,
	isValidHintModelMeta,
	isValidHintRequestId,
	isValidStoredPresolveList,
	isValidStoredPresolveRecord,
	nextHintRung,
	removePresolveForTask,
	upsertPresolveRecord,
	type AttemptHintModelMeta,
	type AttemptHintRecord,
	type StoredPresolveRecord,
} from "../src/hints.ts";
import { MAX_DIAGRAM_BYTES, parseBase64DataImageUri } from "../src/media.ts";
import { STORE_VERSION, StoreCorruptError, createOlympiadStores } from "../src/storage.ts";
import {
	createTaskRecord,
	deriveTaskStatus,
	updateTaskRecord,
	type StoredTaskRecord,
} from "../src/tasks.ts";

const T0 = "2026-12-22T10:00:00.000Z";
const T0_MS = Date.parse(T0);

function plusMinutes(minutes: number): string {
	return new Date(T0_MS + minutes * 60_000).toISOString();
}

const TINY_PNG = "data:image/png;base64,iVBORw0KGgo=";
const TINY_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJ";
const TINY_WEBP = "data:image/webp;base64,UklGRh4AAABX";
const TINY_GIF = "data:image/gif;base64,R0lGODlhAQAB";

const COACH_MODEL: AttemptHintModelMeta = {
	provider: "anthropic",
	id: "claude-sonnet-4-6",
	thinkingLevel: "high",
};

function makeTask(overrides?: { id?: string; withSpoiler?: boolean }): StoredTaskRecord {
	return createTaskRecord({
		id: overrides?.id ?? "task-imo-ineq",
		trackId: "IMO",
		tier: "T3",
		title: "Cyclic Inequality ∀x∈ℝ⁺",
		statement: "Prove that for positive reals $a,b,c$ with $abc=1$, $\\sum \\frac{1}{a^3+b^3+1} \\le 1$.",
		subparts: [
			{ id: "part-1", label: "Part 1", prompt: "Establish the lower bound on $a^3+b^3$.", maxPoints: 3 },
			{ id: "part-2", label: "Part 2", prompt: "Conclude the cyclic sum inequality.", maxPoints: 4 },
		],
		diagrams: [
			{
				id: "diag-1",
				src: TINY_PNG,
				mimeType: "image/png",
				caption: "Symmetry diagram",
			},
		],
		sourceKind: "curated_external",
		originFormat: "manual",
		soloMinutes: 60,
		...(overrides?.withSpoiler === false
			? {}
			: { spoilerVault: { referenceSolution: "Use $a^3+b^3 \\ge ab(a+b)$ and factor $a+b+c$." } }),
		createdAt: T0,
	});
}

describe("parseBase64DataImageUri", () => {
	test("parses valid raster data URIs without prefix and computes decoded byte length", () => {
		const png = parseBase64DataImageUri(TINY_PNG);
		assert.deepEqual(png, {
			mimeType: "image/png",
			data: "iVBORw0KGgo=",
			decodedBytes: 8,
		});

		const jpeg = parseBase64DataImageUri(TINY_JPEG);
		assert.deepEqual(jpeg, {
			mimeType: "image/jpeg",
			data: "/9j/4AAQSkZJ",
			decodedBytes: 9,
		});

		const webp = parseBase64DataImageUri(TINY_WEBP);
		assert.deepEqual(webp, {
			mimeType: "image/webp",
			data: "UklGRh4AAABX",
			decodedBytes: 9,
		});

		const gif = parseBase64DataImageUri(TINY_GIF);
		assert.deepEqual(gif, {
			mimeType: "image/gif",
			data: "R0lGODlhAQAB",
			decodedBytes: 9,
		});

		const exactLimitPayload = Buffer.alloc(MAX_DIAGRAM_BYTES, 7).toString("base64");
		const exactLimit = parseBase64DataImageUri(`data:image/png;base64,${exactLimitPayload}`);
		assert.equal(exactLimit?.decodedBytes, MAX_DIAGRAM_BYTES);
		assert.equal(exactLimit?.data, exactLimitPayload);
	});

	test("rejects prefix-less base64, SVG, oversized payloads, relative paths, and unsafe strings", () => {
		const overLimitPayload = Buffer.alloc(MAX_DIAGRAM_BYTES + 1, 7).toString("base64");
		const invalidInputs: unknown[] = [
			null,
			undefined,
			42,
			"",
			"iVBORw0KGgo=",
			"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			`data:image/png;base64,${overLimitPayload}`,
			"/diagrams/figure-1.png",
			"diagrams/figure-1.png",
			"https://example.com/a.png",
			"data:image/png;base64,iVBORw0KGgo=\n",
			"data:image/png;base64,iVBORw0KGgo= ",
			"data:image/png;base64,iVBORw0K\\go=",
			"data:image/png;base64,iVBORw0KGgo=\u0000",
			"data:image/png;base64,ABC",
		];

		for (const input of invalidInputs) {
			assert.equal(parseBase64DataImageUri(input), null, `Expected null for ${String(input)}`);
		}
	});
});

describe("hint ladder metadata and friction gate state machine", () => {
	test("exposes canonical H1-H4 ladder and enum guards", () => {
		assert.deepEqual(HINT_RUNGS, ["H1", "H2", "H3", "H4"]);
		assert.equal(MAX_HINTS_PER_ATTEMPT, 4);
		assert.deepEqual(
			HINT_LADDER.map((spec) => spec.rung),
			["H1", "H2", "H3", "H4"],
		);
		for (const spec of HINT_LADDER) {
			assert.equal(HINT_RUNG_SPECS[spec.rung], spec);
			assert.ok(spec.label.length > 0);
			assert.ok(spec.coachRule.length > 0);
			assert.ok(spec.forbiddenReveal.length > 0);
		}
		assert.equal(isHintRung("H1"), true);
		assert.equal(isHintRung("H5"), false);
		assert.deepEqual(HINT_GROUNDING_SOURCES, ["official_reference", "generated_reference", "ai_presolve"]);
		assert.equal(isHintGroundingSource("official_reference"), true);
		assert.equal(isHintGroundingSource("generated_reference"), true);
		assert.equal(isHintGroundingSource("ai_presolve"), true);
		assert.equal(isHintGroundingSource("other"), false);
		assert.deepEqual(HINT_VISION_MODES, [
			"none",
			"native_tool_images",
			"vision_slot_summary",
			"unavailable_fallback",
		]);
		assert.equal(isHintVisionMode("native_tool_images"), true);
		assert.equal(isHintVisionMode("ocr"), false);
		assert.deepEqual(PRESOLVE_CONFIDENCES, ["high", "medium", "low"]);
		assert.equal(isPresolveConfidence("medium"), true);
		assert.equal(isPresolveConfidence("certain"), false);
		assert.equal(isValidHintRequestId("req_abc-123"), true);
		assert.equal(isValidHintRequestId("req with space"), false);
		assert.equal(isValidHintRequestId(""), false);
		assert.equal(isValidHintRequestId("a".repeat(97)), false);
		assert.equal(isValidHintModelMeta(COACH_MODEL), true);
		assert.equal(isValidHintModelMeta({ provider: "anthropic", id: "claude-sonnet-4-6" }), true);
		assert.equal(isValidHintModelMeta({ provider: "", id: "claude" }), false);
	});

	test("enforces anti-pre-stuffing, frozen-clock IDs, deletion before vs after hint, exhaustion, and closed attempts", () => {
		const task = makeTask();
		let attempt = createAttemptRecord(task, { id: "att-gate", createdAt: T0 });

		const initialGate = computeHintGateState(attempt);
		assert.equal(initialGate.status, "locked_needs_observation");
		assert.equal(initialGate.nextRung, "H1");
		assert.deepEqual(initialGate.deliveredRungs, []);
		assert.equal(initialGate.totalObservations, 0);
		assert.equal(initialGate.consumedObservationCount, 0);
		assert.equal(nextHintRung(attempt.hints), "H1");

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-deleted-before-hint",
			kind: "observation",
			text: "Tried a=b=c=1 equality case.",
			createdAt: T0,
		}).attempt;
		assert.equal(computeHintGateState(attempt).status, "ready");

		attempt = removeAttemptObservation(attempt, "obs-deleted-before-hint", T0);
		const afterDeleteBeforeHint = computeHintGateState(attempt);
		assert.equal(afterDeleteBeforeHint.status, "locked_needs_observation");
		assert.equal(afterDeleteBeforeHint.nextRung, "H1");
		assert.equal(afterDeleteBeforeHint.totalObservations, 0);

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-pre-1",
			kind: "observation",
			text: "Homogenizing with abc=1 turns 1 into abc.",
			createdAt: T0,
		}).attempt;
		attempt = addAttemptObservation(task, attempt, {
			id: "obs-pre-2",
			kind: "dead_end",
			text: "AM-GM directly on a^3+b^3+1 gave a weaker bound.",
			createdAt: T0,
		}).attempt;

		const readyH1 = computeHintGateState(attempt);
		assert.equal(readyH1.status, "ready");
		assert.equal(readyH1.nextRung, "H1");
		assert.deepEqual(
			readyH1.triggeringObservations.map((o) => o.id),
			["obs-pre-1", "obs-pre-2"],
		);

		const h1Res = recordAttemptHint(task, attempt, {
			id: "hint-1",
			requestId: "req-h1",
			rung: "H1",
			text: "How does a^3 + b^3 compare with ab(a + b) for positive a and b?",
			groundingSource: "official_reference",
			deliveredAt: T0,
			visionMode: "none",
			model: COACH_MODEL,
		});
		attempt = h1Res.attempt;

		assert.deepEqual(
			h1Res.hint.triggeringObservations.map((o) => o.id),
			["obs-pre-1", "obs-pre-2"],
		);

		const lockedH2 = computeHintGateState(attempt);
		assert.equal(lockedH2.status, "locked_needs_observation");
		assert.equal(lockedH2.nextRung, "H2");
		assert.deepEqual(lockedH2.deliveredRungs, ["H1"]);
		assert.equal(lockedH2.totalObservations, 2);
		assert.equal(lockedH2.consumedObservationCount, 2);

		attempt = removeAttemptObservation(attempt, "obs-pre-1", T0);
		const stillLockedAfterDelete = computeHintGateState(attempt);
		assert.equal(stillLockedAfterDelete.status, "locked_needs_observation");
		assert.equal(stillLockedAfterDelete.nextRung, "H2");
		assert.equal(stillLockedAfterDelete.totalObservations, 1);
		assert.equal(stillLockedAfterDelete.consumedObservationCount, 2);
		assert.equal(attempt.hints[0]?.triggeringObservations.length, 2);

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-frozen-clock-h2",
			kind: "hypothesis",
			text: "Factoring a^3+b^3 = (a+b)(a^2-ab+b^2) >= ab(a+b) yields ab(a+b)+abc = ab(a+b+c).",
			createdAt: T0,
		}).attempt;

		const readyH2 = computeHintGateState(attempt);
		assert.equal(readyH2.status, "ready");
		assert.equal(readyH2.nextRung, "H2");
		assert.deepEqual(
			readyH2.triggeringObservations.map((o) => o.id),
			["obs-frozen-clock-h2"],
		);

		attempt = recordAttemptHint(task, attempt, {
			id: "hint-2",
			rung: "H2",
			text: "Substitute the homogeneous lower bound into each denominator.",
			groundingSource: "official_reference",
			deliveredAt: T0,
			visionMode: "none",
			model: COACH_MODEL,
		}).attempt;

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-h3",
			kind: "sub_result",
			text: "Each term is at most c / (a + b + c) after multiplying numerator and denominator by c.",
			createdAt: plusMinutes(5),
		}).attempt;
		attempt = recordAttemptHint(task, attempt, {
			id: "hint-3",
			rung: "H3",
			text: "Key lemma: 1 / (ab(a+b+c)) = c / (a+b+c) because abc = 1.",
			groundingSource: "official_reference",
			deliveredAt: plusMinutes(6),
			visionMode: "none",
			model: COACH_MODEL,
		}).attempt;

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-h4",
			kind: "observation",
			text: "Summing cyclically gives (a+b+c)/(a+b+c) = 1; checking equality conditions.",
			createdAt: plusMinutes(8),
		}).attempt;
		attempt = recordAttemptHint(task, attempt, {
			id: "hint-4",
			rung: "H4",
			text: "1. Lower-bound each denominator. 2. Apply abc=1. 3. Sum cyclically and verify a=b=c=1.",
			groundingSource: "official_reference",
			deliveredAt: plusMinutes(9),
			visionMode: "none",
			model: COACH_MODEL,
		}).attempt;

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-after-h4",
			kind: "observation",
			text: "Extra observation after H4.",
			createdAt: plusMinutes(10),
		}).attempt;
		const exhaustedGate = computeHintGateState(attempt);
		assert.deepEqual(exhaustedGate, {
			status: "exhausted",
			deliveredRungs: ["H1", "H2", "H3", "H4"],
		});
		assert.equal(nextHintRung(attempt.hints), null);

		const completed = completeAttemptRecord(task, attempt, {
			outcome: "solved",
			completedAt: plusMinutes(12),
		});
		assert.deepEqual(computeHintGateState(completed), {
			status: "attempt_closed",
			attemptStatus: "completed",
			deliveredRungs: ["H1", "H2", "H3", "H4"],
		});

		const abandonedBase = createAttemptRecord(task, { id: "att-abandoned", createdAt: T0 });
		const abandoned = completeAttemptRecord(task, abandonedBase, {
			outcome: "abandoned",
			completedAt: plusMinutes(3),
		});
		assert.deepEqual(computeHintGateState(abandoned), {
			status: "attempt_closed",
			attemptStatus: "abandoned",
			deliveredRungs: [],
		});
	});
});

describe("recordAttemptHint lifecycle, invariants, and completion status", () => {
	test("advances solo -> hinting, preserves paused timer and coachSessionId, enforces grounding/presolve pairing, and classifies hinted solves", () => {
		const task = makeTask();
		let attempt = createAttemptRecord(task, { id: "att-hints", createdAt: T0 });
		assert.equal(attempt.stage, "solo");
		assert.equal(attempt.hintsUsed, 0);
		assert.deepEqual(attempt.hints, []);
		assert.equal(attempt.coachSessionId, undefined);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-locked",
					rung: "H1",
					text: "Should be blocked",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(2),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/observation/i,
		);

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-1",
			kind: "observation",
			text: "Checked symmetric boundary cases.",
			subpartId: "part-1",
			createdAt: plusMinutes(4),
		}).attempt;
		attempt = pauseAttemptRecord(attempt, plusMinutes(5));

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-wrong-rung",
					rung: "H2",
					text: "Out of order",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(10),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/Expected next hint rung "H1"/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-missing-presolve",
					rung: "H1",
					text: "Missing presolveId",
					groundingSource: "ai_presolve",
					deliveredAt: plusMinutes(10),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/presolveId/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-forbidden-presolve",
					rung: "H1",
					text: "Forbidden presolveId",
					groundingSource: "official_reference",
					presolveId: "presolve-1",
					deliveredAt: plusMinutes(10),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/must not include a presolveId/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-bad-subpart",
					rung: "H1",
					text: "Unknown subpart",
					groundingSource: "official_reference",
					subpartId: "part-999",
					deliveredAt: plusMinutes(10),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/does not exist on task/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-empty-obs",
					rung: "H1",
					text: "Empty triggering list",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(10),
					triggeringObservations: [],
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/non-empty array/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-bad-session",
					rung: "H1",
					text: "Bad session",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(10),
					visionMode: "none",
					model: COACH_MODEL,
					coachSessionId: "bad session id!",
				}),
			/coachSessionId/,
		);

		const h1 = recordAttemptHint(task, attempt, {
			id: "hint-1",
			requestId: "req-1",
			rung: "H1",
			text: "  What symmetry appears when you compare $a^3+b^3$ with $ab(a+b)$?  ",
			groundingSource: "ai_presolve",
			presolveId: "presolve-1",
			subpartId: "part-1",
			deliveredAt: plusMinutes(10),
			visionMode: "vision_slot_summary",
			inspectedAttachmentIds: ["diag-1"],
			warnings: ["  Used AI pre-solve grounding.  "],
			model: COACH_MODEL,
			coachSessionId: "coach_session_01",
		});

		assert.equal(attempt.hints.length, 0, "recordAttemptHint must not mutate input attempt");
		attempt = h1.attempt;
		assert.equal(attempt.stage, "hinting");
		assert.equal(attempt.hintsUsed, 1);
		assert.equal(attempt.hints.length, 1);
		assert.equal(attempt.coachSessionId, "coach_session_01");
		assert.equal(attempt.timer.state, "paused");
		assert.equal(attempt.timer.activeTimeMs, 5 * 60_000);
		assert.equal(attempt.timer.wallTimeMs, 10 * 60_000);
		assert.equal(h1.hint.text, "What symmetry appears when you compare $a^3+b^3$ with $ab(a+b)$?");
		assert.equal(h1.hint.activeTimeMsAtHint, 5 * 60_000);
		assert.equal(h1.hint.groundingSource, "ai_presolve");
		assert.equal(h1.hint.presolveId, "presolve-1");
		assert.equal(h1.hint.subpartId, "part-1");
		assert.deepEqual(h1.hint.inspectedAttachmentIds, ["diag-1"]);
		assert.deepEqual(h1.hint.warnings, ["Used AI pre-solve grounding."]);
		assert.equal(isValidAttemptRecord(attempt), true);

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-2",
			kind: "hypothesis",
			text: "Tried factoring denominator with abc=1.",
			createdAt: plusMinutes(11),
		}).attempt;

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-dup-req",
					requestId: "req-1",
					rung: "H2",
					text: "Duplicate request id",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(12),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/Duplicate hint requestId/,
		);

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-stale-obs",
					rung: "H2",
					text: "Citing consumed obs-1",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(12),
					triggeringObservations: [attempt.observations[0]!],
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/unconsumed observation/,
		);

		const h2 = recordAttemptHint(task, attempt, {
			id: "hint-2",
			requestId: "req-2",
			rung: "H2",
			text: "Rewrite 1 as abc so the denominator factors cleanly.",
			groundingSource: "official_reference",
			deliveredAt: plusMinutes(12),
			visionMode: "native_tool_images",
			inspectedAttachmentIds: ["diag-1"],
			model: { provider: "openai", id: "gpt-5.2" },
		});
		attempt = h2.attempt;
		assert.equal(attempt.stage, "hinting");
		assert.equal(attempt.hintsUsed, 2);
		assert.equal(attempt.coachSessionId, "coach_session_01");
		assert.equal(h2.hint.presolveId, undefined);
		assert.equal(isValidAttemptRecord(attempt), true);

		assert.throws(
			() =>
				completeAttemptRecord(task, attempt, {
					outcome: "solved",
					hintsUsed: 1,
					completedAt: plusMinutes(20),
				}),
			/cannot be less than the number of dispensed hints \(2\)/,
		);

		assert.throws(
			() =>
				completeAttemptRecord(task, attempt, {
					outcome: "solved",
					hintsUsed: 0,
					completedAt: plusMinutes(20),
				}),
			/cannot be less than the number of dispensed hints \(2\)/,
		);

		const completedDefaultHints = completeAttemptRecord(task, attempt, {
			outcome: "solved",
			completedAt: plusMinutes(20),
		});
		assert.equal(completedDefaultHints.hintsUsed, 2);
		assert.equal(completedDefaultHints.hints.length, 2);
		assert.equal(completedDefaultHints.coachSessionId, "coach_session_01");
		assert.equal(isValidAttemptRecord(completedDefaultHints), true);
		assert.equal(deriveTaskStatus(task, [completedDefaultHints]), "solved_with_hints");

		const completedExplicitHigher = completeAttemptRecord(task, attempt, {
			outcome: "solved",
			hintsUsed: 3,
			completedAt: plusMinutes(20),
		});
		assert.equal(completedExplicitHigher.hintsUsed, 3);
		assert.equal(isValidAttemptRecord(completedExplicitHigher), true);
	});

	test("snapshots only preflight triggeringObservations in attempt order, leaving mid-flight observations unconsumed and rejecting deleted or duplicate IDs", () => {
		const task = makeTask();
		let attempt = createAttemptRecord(task, { id: "att-midflight", createdAt: T0 });
		attempt = addAttemptObservation(task, attempt, {
			id: "obs-pre-1",
			kind: "observation",
			text: "First preflight observation.",
			createdAt: plusMinutes(1),
		}).attempt;
		attempt = addAttemptObservation(task, attempt, {
			id: "obs-pre-2",
			kind: "dead_end",
			text: "Second preflight observation.",
			createdAt: plusMinutes(2),
		}).attempt;

		const preflightGate = computeHintGateState(attempt);
		assert.equal(preflightGate.status, "ready");
		const preflightObs = preflightGate.triggeringObservations;

		attempt = addAttemptObservation(task, attempt, {
			id: "obs-midflight",
			kind: "hypothesis",
			text: "Added while H1 was in flight.",
			createdAt: plusMinutes(3),
		}).attempt;

		assert.throws(
			() =>
				recordAttemptHint(task, attempt, {
					id: "hint-dup-obs",
					rung: "H1",
					text: "Should reject duplicates.",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(4),
					triggeringObservations: [preflightObs[0]!, preflightObs[0]!],
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/Duplicate triggering observation ID/,
		);

		const h1 = recordAttemptHint(task, attempt, {
			id: "hint-mid-1",
			rung: "H1",
			text: "Focus on the symmetry you noticed first.",
			groundingSource: "official_reference",
			deliveredAt: plusMinutes(4),
			triggeringObservations: [preflightObs[1]!, preflightObs[0]!],
			visionMode: "none",
			model: COACH_MODEL,
		});
		assert.deepEqual(
			h1.hint.triggeringObservations.map((o) => o.id),
			["obs-pre-1", "obs-pre-2"],
			"Matched preflight observations should be snapshotted in attempt order without consuming obs-midflight",
		);

		const gateAfterH1 = computeHintGateState(h1.attempt);
		assert.equal(gateAfterH1.status, "ready");
		assert.equal(gateAfterH1.nextRung, "H2");
		assert.deepEqual(
			gateAfterH1.triggeringObservations.map((o) => o.id),
			["obs-midflight"],
		);

		const afterPreflightDeleted = removeAttemptObservation(attempt, "obs-pre-1", plusMinutes(4));
		assert.throws(
			() =>
				recordAttemptHint(task, afterPreflightDeleted, {
					id: "hint-deleted-pre",
					rung: "H1",
					text: "Should reject deleted preflight observation.",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(5),
					triggeringObservations: preflightObs,
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/not an unconsumed observation/,
		);
	});

	test("validates hint records, hint lists, and attempt records strictly at the disk boundary", () => {
		const task = makeTask();
		let attempt = createAttemptRecord(task, { id: "att-val", createdAt: T0 });
		attempt = addAttemptObservation(task, attempt, {
			id: "obs-1",
			kind: "observation",
			text: "First note",
			createdAt: T0,
		}).attempt;
		const { attempt: hinted, hint } = recordAttemptHint(task, attempt, {
			id: "hint-1",
			requestId: "req-1",
			rung: "H1",
			text: "Check the sign of (a-b)^2(a+b).",
			groundingSource: "official_reference",
			deliveredAt: plusMinutes(1),
			visionMode: "none",
			model: COACH_MODEL,
		});

		const clonedHint = cloneAttemptHintRecord(hint);
		assert.deepEqual(clonedHint, hint);
		assert.notEqual(clonedHint, hint);
		assert.equal(isValidAttemptHintRecord(hint), true);
		assert.equal(isValidAttemptHintList([hint]), true);

		const invalidHints: unknown[] = [
			{ ...hint, extra: true },
			{ ...hint, text: "   " },
			{ ...hint, text: "x".repeat(MAX_HINT_TEXT_LENGTH + 1) },
			{ ...hint, groundingSource: "official_reference", presolveId: "p-1" },
			{ ...hint, groundingSource: "ai_presolve", presolveId: undefined },
			{ ...hint, triggeringObservations: [] },
			{ ...hint, triggeringObservations: [{ ...hint.triggeringObservations[0], text: "   " }] },
			{ ...hint, warnings: ["   "] },
			{ ...hint, warnings: ["w".repeat(MAX_HINT_WARNING_LENGTH + 1)] },
			{ ...hint, warnings: Array.from({ length: MAX_HINT_WARNINGS + 1 }, (_, i) => `w${i}`) },
			{ ...hint, inspectedAttachmentIds: ["att-1", "att-1"] },
			{ ...hint, requestId: "bad id" },
			{ ...hint, model: { provider: "openai", id: "gpt-5", thinkingLevel: "ultra" } },
		];
		for (const bad of invalidHints) {
			assert.equal(isValidAttemptHintRecord(bad), false);
		}

		assert.equal(isValidAttemptHintList([{ ...hint, rung: "H2" }]), false);
		const secondHint: AttemptHintRecord = {
			...hint,
			id: "hint-2",
			requestId: "req-2",
			rung: "H2",
			triggeringObservations: [
				{
					id: "obs-2",
					kind: "hypothesis",
					text: "Second note",
					createdAt: plusMinutes(2),
					activeTimeMsAtLog: 120_000,
				},
			],
		};
		assert.equal(isValidAttemptHintList([hint, secondHint]), true);
		assert.equal(isValidAttemptHintList([hint, { ...secondHint, rung: "H3" }]), false);
		assert.equal(isValidAttemptHintList([hint, { ...secondHint, id: "hint-1" }]), false);
		assert.equal(isValidAttemptHintList([hint, { ...secondHint, requestId: "req-1" }]), false);
		assert.equal(
			isValidAttemptHintList([
				hint,
				{ ...secondHint, triggeringObservations: hint.triggeringObservations },
			]),
			false,
		);

		assert.equal(isValidAttemptRecord({ ...hinted, hintsUsed: 0 }), false);
		assert.equal(isValidAttemptRecord({ ...hinted, coachSessionId: "bad id" }), false);
		assert.equal(isValidAttemptRecord({ ...hinted, unexpectedField: 1 }), false);
		assert.equal(isValidAttemptRecord({ ...attempt, hintsUsed: 2 }), true);
	});
});

describe("legacy V55/V56 attempt hydration and lazy presolves.json store", () => {
	test("hydrates legacy V55 and V56 attempts.json through createOlympiadStores with STORE_VERSION = 1", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "olympiad-studio-v57-hydrate-"));
		try {
			const task = makeTask();
			const stores = createOlympiadStores(dir);
			const init = stores.loadAll();
			assert.equal(STORE_VERSION, 1);
			stores.tasks.write(init.tasks.revision, [task]);

			const legacyV55: LegacyAttemptRecordV55 = {
				id: "att-v55",
				taskId: task.id,
				trackId: "IMO",
				provenance: "blind_solo",
				status: "completed",
				outcome: "solved",
				hintsUsed: 1,
				notes: "Solved in v55",
				createdAt: T0,
				updatedAt: plusMinutes(30),
				completedAt: plusMinutes(30),
			};

			const legacyV56Active: LegacyAttemptRecordV56 = {
				id: "att-v56-active",
				taskId: task.id,
				trackId: "IMO",
				provenance: "blind_solo",
				stage: "solo",
				status: "in_progress",
				outcome: "in_progress",
				hintsUsed: 0,
				scratchpad: "Trying $a^3+b^3 \\ge ab(a+b)$.",
				notes: "Active in v56",
				observations: [
					{
						id: "obs-v56",
						kind: "observation",
						text: "Symmetric at a=b=c=1.",
						createdAt: plusMinutes(2),
						activeTimeMsAtLog: 120_000,
					},
				],
				attachments: [],
				subpartAnswers: [
					{
						subpartId: "part-1",
						derivation: "Factor (a+b)(a-b)^2 >= 0",
						finalAnswer: "a^3+b^3 >= ab(a+b)",
						units: "",
						updatedAt: plusMinutes(3),
					},
				],
				timer: {
					strictTimed: false,
					state: "running",
					budgetMinutes: 60,
					wallStartAt: T0,
					activeTimeMs: 120_000,
					wallTimeMs: 180_000,
					lastResumedAt: plusMinutes(3),
					pausedAt: null,
					wallEndAt: null,
				},
				createdAt: T0,
				updatedAt: plusMinutes(3),
				completedAt: null,
			};

			const legacyV56Completed: LegacyAttemptRecordV56 = {
				...legacyV56Active,
				id: "att-v56-done",
				stage: "completed",
				status: "completed",
				outcome: "solved",
				hintsUsed: 2,
				timer: {
					strictTimed: false,
					state: "stopped",
					budgetMinutes: 60,
					wallStartAt: T0,
					activeTimeMs: 600_000,
					wallTimeMs: 660_000,
					lastResumedAt: null,
					pausedAt: null,
					wallEndAt: plusMinutes(11),
				},
				updatedAt: plusMinutes(11),
				completedAt: plusMinutes(11),
			};

			assert.equal(isValidLegacyAttemptRecordV55(legacyV55), true);
			assert.equal(isValidLegacyAttemptRecordV56(legacyV56Active), true);
			assert.equal(isValidLegacyAttemptRecordV56(legacyV56Completed), true);
			assert.equal(isValidAttemptRecord(legacyV56Active), false);
			assert.equal(isValidAttemptRecord(legacyV56Completed), false);
			assert.equal(
				isValidStoredAttemptList([legacyV55, legacyV56Active, legacyV56Completed]),
				true,
			);

			const inMemoryHydrated = normalizeStoredAttemptList(
				[legacyV55, legacyV56Active, legacyV56Completed],
				[task],
			);
			assert.equal(isValidAttemptList(inMemoryHydrated), true);
			assert.deepEqual(inMemoryHydrated[0]?.hints, []);
			assert.deepEqual(inMemoryHydrated[1]?.hints, []);
			assert.equal(inMemoryHydrated[1]?.observations.length, 1);
			assert.equal(inMemoryHydrated[1]?.subpartAnswers.length, 1);
			assert.equal(inMemoryHydrated[2]?.hintsUsed, 2);
			assert.deepEqual(inMemoryHydrated[2]?.hints, []);

			fs.writeFileSync(
				path.join(dir, "attempts.json"),
				`${JSON.stringify(
					{ version: STORE_VERSION, revision: 4, value: [legacyV55, legacyV56Active, legacyV56Completed] },
					null,
					2,
				)}\n`,
				"utf8",
			);

			const loaded = createOlympiadStores(dir).loadAll();
			assert.equal(loaded.attempts.revision, 4);
			assert.equal(loaded.attempts.value.length, 3);
			assert.equal(isValidAttemptList(loaded.attempts.value), true);
			assert.deepEqual(loaded.attempts.value[1]?.hints, []);
			assert.equal(loaded.attempts.value[1]?.scratchpad, legacyV56Active.scratchpad);

			assert.throws(() =>
				stores.attempts.write(4, [legacyV56Active as unknown as AttemptRecord]),
			);

			const gateOnHydratedV56 = computeHintGateState(loaded.attempts.value[1]!);
			assert.equal(gateOnHydratedV56.status, "ready");
			assert.equal(gateOnHydratedV56.nextRung, "H1");

			const hintedV56 = recordAttemptHint(task, loaded.attempts.value[1]!, {
				id: "hint-after-hydrate",
				rung: "H1",
				text: "What happens when you replace 1 with abc?",
				groundingSource: "official_reference",
				deliveredAt: plusMinutes(5),
				visionMode: "none",
				model: COACH_MODEL,
			}).attempt;

			const upgraded = stores.attempts.write(4, [
				loaded.attempts.value[0]!,
				hintedV56,
				loaded.attempts.value[2]!,
			]);
			assert.equal(upgraded.revision, 5);

			const reloaded = createOlympiadStores(dir).loadAll();
			assert.equal(reloaded.attempts.value[1]?.hints.length, 1);
			assert.equal(reloaded.attempts.value[1]?.stage, "hinting");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test("keeps presolves.json lazy on fresh boot, validates content hash invalidation, persists atomically, recovers from .bak, and cleans up", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "olympiad-studio-presolves-"));
		try {
			const stores = createOlympiadStores(dir);
			const initial = stores.loadAll();

			assert.equal(initial.presolves.version, STORE_VERSION);
			assert.equal(initial.presolves.revision, 0);
			assert.deepEqual(initial.presolves.value, []);
			assert.equal(fs.existsSync(path.join(dir, "presolves.json")), false);
			assert.deepEqual(
				fs.readdirSync(dir).sort(),
				["attempts.json", "settings.json", "syllabus.json", "tasks.json"],
			);

			const task = makeTask({ withSpoiler: false });
			const contentHash = computeTaskPresolveContentHash(task);
			assert.match(contentHash, /^[a-f0-9]{64}$/);

			const expectedDiagramSrcSha = createHash("sha256").update(TINY_PNG, "utf8").digest("hex");
			const expectedHash = createHash("sha256")
				.update(
					JSON.stringify({
						trackId: task.trackId,
						tier: task.tier,
						title: task.title,
						statement: task.statement,
						subparts: task.subparts.map((part) => ({
							id: part.id,
							label: part.label,
							prompt: part.prompt,
							maxPoints: part.maxPoints ?? null,
						})),
						diagramsDigest: [
							{
								id: "diag-1",
								mimeType: "image/png",
								caption: "Symmetry diagram",
								srcSha256: expectedDiagramSrcSha,
							},
						],
					}),
					"utf8",
				)
				.digest("hex");
			assert.equal(contentHash, expectedHash);

			const changedStatement = updateTaskRecord(task, {
				statement: `${task.statement} Extra constraint.`,
				updatedAt: plusMinutes(1),
			});
			assert.notEqual(computeTaskPresolveContentHash(changedStatement), contentHash);

			const changedSubparts = updateTaskRecord(task, {
				subparts: [
					...task.subparts,
					{ id: "part-3", label: "Part 3", prompt: "Determine equality cases." },
				],
				updatedAt: plusMinutes(1),
			});
			assert.notEqual(computeTaskPresolveContentHash(changedSubparts), contentHash);

			const changedDiagram = updateTaskRecord(task, {
				diagrams: [
					{
						id: "diag-1",
						src: TINY_JPEG,
						mimeType: "image/jpeg",
						caption: "Symmetry diagram",
					},
				],
				updatedAt: plusMinutes(1),
			});
			assert.notEqual(computeTaskPresolveContentHash(changedDiagram), contentHash);

			const unchangedSoloMinutes = updateTaskRecord(task, {
				soloMinutes: 90,
				updatedAt: plusMinutes(2),
			});
			assert.equal(computeTaskPresolveContentHash(unchangedSoloMinutes), contentHash);

			const presolve1: StoredPresolveRecord = {
				id: "presolve-1",
				taskId: task.id,
				contentHash,
				solutionMarkdown: "Lower-bound $a^3+b^3 \\ge ab(a+b)$ and substitute $1=abc$.",
				confidence: "high",
				caveats: ["Verify strict positivity of a, b, c."],
				model: COACH_MODEL,
				createdAt: T0,
				updatedAt: T0,
			};
			const clonedPresolve = cloneStoredPresolveRecord(presolve1);
			assert.deepEqual(clonedPresolve, presolve1);
			assert.notEqual(clonedPresolve, presolve1);
			assert.equal(isValidStoredPresolveRecord(presolve1), true);
			assert.equal(isValidStoredPresolveList([presolve1]), true);

			assert.equal(isValidStoredPresolveRecord({ ...presolve1, extra: 1 }), false);
			assert.equal(isValidStoredPresolveRecord({ ...presolve1, contentHash: "short" }), false);
			assert.equal(isValidStoredPresolveRecord({ ...presolve1, solutionMarkdown: "   " }), false);
			assert.equal(
				isValidStoredPresolveRecord({
					...presolve1,
					solutionMarkdown: "x".repeat(MAX_PRESOLVE_SOLUTION_LENGTH + 1),
				}),
				false,
			);
			assert.equal(
				isValidStoredPresolveRecord({
					...presolve1,
					caveats: Array.from({ length: MAX_PRESOLVE_CAVEATS + 1 }, (_, i) => `c${i}`),
				}),
				false,
			);
			assert.equal(
				isValidStoredPresolveRecord({
					...presolve1,
					caveats: ["c".repeat(MAX_PRESOLVE_CAVEAT_LENGTH + 1)],
				}),
				false,
			);
			assert.equal(isValidStoredPresolveRecord({ ...presolve1, caveats: ["  "] }), false);
			assert.equal(isValidStoredPresolveList([presolve1, presolve1]), false);
			assert.equal(
				isValidStoredPresolveList([presolve1, { ...presolve1, id: "presolve-dup-task" }]),
				false,
			);

			const list1 = upsertPresolveRecord([], presolve1);
			assert.equal(findValidPresolveForTask(list1, task)?.id, "presolve-1");
			assert.equal(findValidPresolveForTask(list1, changedStatement), undefined);
			assert.equal(findValidPresolveForTask(list1, changedSubparts), undefined);
			assert.equal(findValidPresolveForTask(list1, changedDiagram), undefined);

			const saved1 = stores.presolves.write(0, list1);
			assert.equal(saved1.revision, 1);
			assert.equal(fs.existsSync(path.join(dir, "presolves.json")), true);

			const task2 = makeTask({ id: "task-other", withSpoiler: false });
			const presolve2: StoredPresolveRecord = {
				id: "presolve-2",
				taskId: task2.id,
				contentHash: computeTaskPresolveContentHash(task2),
				solutionMarkdown: "Alternative presolve.",
				confidence: "medium",
				caveats: [],
				model: { provider: "openai", id: "gpt-5.2" },
				createdAt: plusMinutes(3),
				updatedAt: plusMinutes(3),
			};
			assert.throws(() => upsertPresolveRecord(list1, { ...presolve2, id: "presolve-1" }), /Duplicate presolve ID/);

			const presolve1Updated: StoredPresolveRecord = {
				...presolve1,
				id: "presolve-1-v2",
				confidence: "medium",
				updatedAt: plusMinutes(4),
			};
			let list2 = upsertPresolveRecord(list1, presolve2);
			list2 = upsertPresolveRecord(list2, presolve1Updated);
			assert.equal(list2.length, 2);
			assert.equal(findValidPresolveForTask(list2, task)?.id, "presolve-1-v2");
			assert.equal(findValidPresolveForTask(list2, task2)?.id, "presolve-2");

			const saved2 = stores.presolves.write(1, list2);
			assert.equal(saved2.revision, 2);
			assert.equal(fs.existsSync(path.join(dir, "presolves.json.bak")), true);

			const reloaded = createOlympiadStores(dir).loadAll();
			assert.equal(reloaded.presolves.revision, 2);
			assert.equal(reloaded.presolves.value.length, 2);
			assert.equal(findValidPresolveForTask(reloaded.presolves.value, task)?.id, "presolve-1-v2");

			const cleaned = removePresolveForTask(reloaded.presolves.value, task.id);
			assert.equal(cleaned.length, 1);
			assert.equal(cleaned[0]?.taskId, task2.id);
			assert.equal(findValidPresolveForTask(cleaned, task), undefined);

			fs.writeFileSync(path.join(dir, "presolves.json"), "{ corrupt presolves json", "utf8");
			const recovered = createOlympiadStores(dir).loadAll();
			assert.equal(recovered.presolves.revision, 1);
			assert.equal(recovered.presolves.value[0]?.id, "presolve-1");
			assert.equal(recovered.recoveryNotices.length, 1);
			assert.match(recovered.recoveryNotices[0]!, /presolves\.json.*presolves\.json\.bak/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}

		const failClosedDir = fs.mkdtempSync(path.join(os.tmpdir(), "olympiad-studio-presolves-fail-"));
		try {
			fs.writeFileSync(path.join(failClosedDir, "presolves.json"), "{ broken", "utf8");
			assert.throws(
				() => createOlympiadStores(failClosedDir).loadAll(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "CORRUPT_STORE" &&
					error.fileName === "presolves.json",
			);
			assert.equal(fs.existsSync(path.join(failClosedDir, "settings.json")), false);
		} finally {
			fs.rmSync(failClosedDir, { recursive: true, force: true });
		}
	});
});
