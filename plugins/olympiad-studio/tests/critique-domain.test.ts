import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	addAttemptAttachment,
	addAttemptObservation,
	completeAttemptRecord,
	createAttemptRecord,
	hasSubmittableAttemptWork,
	isValidAttemptRecord,
	normalizeStoredAttemptList,
	pauseAttemptRecord,
	recordAttemptCritique,
	recordAttemptHint,
	recordAttemptPostmortem,
	removeAttemptAttachment,
	removeAttemptObservation,
	resumeAttemptRecord,
	saveAttemptDraft,
	type AttemptRecord,
	type LegacyAttemptRecordV55,
	type LegacyAttemptRecordV56,
} from "../src/attempts.ts";
import {
	MAX_CRITIQUE_UNCERTAINTY_NOTICES,
	cloneAttemptCritiqueRecord,
	deriveCritiqueUncertaintyNotices,
	formatCritiqueScoreLabel,
	isValidAttemptCritiqueRecord,
	parseCritiqueAgentOutput,
	type ImoAttemptCritiqueRecord,
	type IphoAttemptCritiqueRecord,
} from "../src/critique.ts";
import { type SyllabiByTrack, type TierId } from "../src/domain.ts";
import { computeHintGateState, type AttemptHintModelMeta } from "../src/hints.ts";
import {
	ERROR_TAXONOMY_BY_TAG,
	ERROR_TAXONOMY_CATALOG,
	ERROR_TAXONOMY_TAGS,
	addDaysToCalendarDate,
	buildAttemptHandoffContext,
	buildPracticeHandoffDraft,
	buildTeachHandoffDraft,
	cloneAttemptPostmortemRecord,
	diffCalendarDays,
	dismissScheduledReattemptById,
	getErrorTaxonomyForTrack,
	isValidAttemptPostmortemRecord,
	isValidCalendarDate,
	isValidScheduledReattemptList,
	isoToCalendarDate,
	normalizeErrorTaxonomyTags,
	removeReattemptsForTask,
	resolveScheduledReattemptForTask,
	toScheduledReattemptViews,
	upsertScheduledReattempt,
	type ErrorTaxonomyTag,
	type ScheduledReattemptRecord,
} from "../src/postmortem.ts";
import {
	computeReadinessByTrack,
	getAttemptMaxHintRung,
} from "../src/readiness.ts";
import {
	STORE_VERSION,
	StoreCorruptError,
	VersionConflictError,
	createOlympiadStores,
} from "../src/storage.ts";
import {
	createTaskRecord,
	toPublicTaskView,
	unlockTaskSpoiler,
	type StoredTaskRecord,
} from "../src/tasks.ts";

const T0 = "2026-12-22T10:00:00.000Z";
const T0_MS = Date.parse(T0);

function plusMinutes(minutes: number): string {
	return new Date(T0_MS + minutes * 60_000).toISOString();
}

const TINY_PNG = "data:image/png;base64,iVBORw0KGgo=";

const COACH_MODEL: AttemptHintModelMeta = {
	provider: "anthropic",
	id: "claude-sonnet-4-6",
	thinkingLevel: "high",
};

function makeTempDir(prefix = "olympiad-studio-critique-test-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

function makeTestSyllabi(): SyllabiByTrack {
	return {
		IMO: [
			{
				id: "imo-alg",
				title: "Algebra",
				tier: "T3",
				soloMinutes: 60,
				notes: "",
				keywords: ["algebra"],
				seed: true,
				children: [
					{
						id: "imo-alg-fe",
						title: "Functional Equations",
						tier: "T1",
						soloMinutes: 20,
						notes: "",
						keywords: ["functional equation"],
						seed: true,
						children: [],
					},
					{
						id: "imo-alg-ineq",
						title: "Inequalities",
						tier: "T3",
						soloMinutes: 60,
						notes: "",
						keywords: ["inequality"],
						seed: true,
						children: [],
					},
					{
						id: "imo-alg-poly",
						title: "Polynomials",
						tier: "T5",
						soloMinutes: 240,
						notes: "",
						keywords: ["polynomial"],
						seed: true,
						children: [],
					},
				],
			},
		],
		IPhO: [
			{
				id: "ipho-mech",
				title: "Mechanics",
				tier: "T2",
				soloMinutes: 35,
				notes: "",
				keywords: ["mechanics"],
				seed: true,
				children: [],
			},
		],
		IOI: [],
		IAIO: [],
	};
}

function makeImoTask(options?: {
	id?: string;
	tier?: TierId;
	syllabusNodeIds?: string[];
	solutionViewed?: boolean;
}): StoredTaskRecord {
	const task = createTaskRecord({
		id: options?.id ?? "task-imo-1",
		trackId: "IMO",
		tier: options?.tier ?? "T3",
		title: "Cyclic Sum Inequality",
		statement: "Prove that for positive reals $a,b,c$ with $abc=1$, $\\sum \\frac{1}{a^3+b^3+1} \\le 1$.",
		syllabusNodeIds: options?.syllabusNodeIds ?? ["imo-alg-ineq"],
		sourceKind: "curated_external",
		originFormat: "manual",
		soloMinutes: 60,
		spoilerVault: {
			referenceSolution: "SECRET_OFFICIAL_SOLUTION_DO_NOT_LEAK",
			markingScheme: "SECRET_MARKING_SCHEME_DO_NOT_LEAK",
		},
		createdAt: T0,
	});
	return options?.solutionViewed ? unlockTaskSpoiler(task, plusMinutes(2)) : task;
}

function makeIphoTask(options?: {
	id?: string;
	withSubparts?: boolean;
	withMaxPoints?: boolean;
	solutionViewed?: boolean;
}): StoredTaskRecord {
	const withSubparts = options?.withSubparts ?? true;
	const withMaxPoints = options?.withMaxPoints ?? true;
	const task = createTaskRecord({
		id: options?.id ?? "task-ipho-1",
		trackId: "IPhO",
		tier: "T3",
		title: "Magnetic Dipole Pendulum",
		statement: "Analyze small oscillations of a suspended bar magnet in a uniform field.",
		subparts: withSubparts
			? [
					{
						id: "part-a",
						label: "A.1",
						prompt: "Derive the restoring torque.",
						...(withMaxPoints ? { maxPoints: 3 } : {}),
					},
					{
						id: "part-b",
						label: "A.2",
						prompt: "Find the small-oscillation angular frequency.",
						...(withMaxPoints ? { maxPoints: 4 } : {}),
					},
					{
						id: "part-c",
						label: "A.3",
						prompt: "Evaluate the period numerically.",
						...(withMaxPoints ? { maxPoints: 3 } : {}),
					},
				]
			: [],
		syllabusNodeIds: ["ipho-mech"],
		sourceKind: "curated_external",
		originFormat: "manual",
		soloMinutes: 60,
		spoilerVault: {
			referenceSolution: "SECRET_IPHO_SOLUTION",
		},
		createdAt: T0,
	});
	return options?.solutionViewed ? unlockTaskSpoiler(task, plusMinutes(2)) : task;
}

function makeIoiTask(): StoredTaskRecord {
	return createTaskRecord({
		id: "task-ioi-1",
		trackId: "IOI",
		tier: "T3",
		title: "Dynamic Tree Queries",
		statement: "Answer path queries under edge weight updates.",
		sourceKind: "curated_external",
		originFormat: "manual",
		soloMinutes: 60,
		createdAt: T0,
	});
}

function makeSampleImoCritique(overrides?: Partial<ImoAttemptCritiqueRecord>): ImoAttemptCritiqueRecord {
	return {
		id: "crit-imo-1",
		requestId: "req-crit-imo-1",
		trackId: "IMO",
		rubricKind: "imo_0_7",
		submittedAt: plusMinutes(30),
		activeTimeMsAtSubmit: 30 * 60_000,
		groundingSource: "official_reference",
		localVerification: "disabled",
		uncertaintyNotices: [
			{
				code: "local_verifier_disabled",
				message: "Local verifier disabled.",
			},
		],
		summary: "Strong main bound, missing equality case check.",
		score: 5,
		maxScore: 7,
		alternativeStrategyAccepted: true,
		alternativeStrategyNote: "Homogenization with Schur worked cleanly.",
		milestones: [
			{
				id: "m1",
				title: "Prove $a^3 + b^3 \\ge ab(a+b)$",
				awardedPoints: 3,
				maxPoints: 3,
				status: "earned",
				evidence: "Factored $(a+b)(a-b)^2 \\ge 0$.",
			},
			{
				id: "m2",
				title: "Sum cyclic fractions and verify equality",
				awardedPoints: 2,
				maxPoints: 4,
				status: "partial",
				evidence: "Obtained denominator cancellation but skipped equality condition.",
			},
		],
		logicalGaps: [
			{
				id: "g1",
				location: "Paragraph 3, final step",
				kind: "case_omission",
				severity: "major",
				description: "Did not prove equality holds only when $a=b=c=1$.",
				suggestion: "Track when $(a-b)^2 = 0$ across all three cyclic terms.",
			},
		],
		suggestedOutcome: "partial",
		suggestedErrorTags: ["case_analysis_omission", "proof_rigor_gap"],
		visionMode: "none",
		inspectedAttachmentIds: [],
		model: COACH_MODEL,
		...overrides,
	};
}

function makeSampleIphoCritique(
	overrides?: Partial<IphoAttemptCritiqueRecord>,
): IphoAttemptCritiqueRecord {
	return {
		id: "crit-ipho-1",
		trackId: "IPhO",
		rubricKind: "ipho_subpart_ecf",
		submittedAt: plusMinutes(40),
		activeTimeMsAtSubmit: 40 * 60_000,
		groundingSource: "official_reference",
		localVerification: "disabled",
		uncertaintyNotices: [
			{
				code: "local_verifier_disabled",
				message: "Local verifier disabled.",
			},
		],
		summary: "Sign error in A.1 carried into A.2 with ECF credit awarded.",
		totalScore: 7.5,
		maxScore: 10,
		ecfCreditTotal: 2.5,
		subpartScores: [
			{
				subpartId: "part-a",
				label: "A.1",
				awardedPoints: 2,
				maxPoints: 3,
				status: "partial",
				feedback: "Dropped factor of 2 in torque projection.",
				dimensionalCheckNote: "Units of N*m match torque.",
			},
			{
				subpartId: "part-b",
				label: "A.2",
				awardedPoints: 3.5,
				maxPoints: 4,
				status: "ecf_credited",
				feedback: "Small-angle linearization method is fully consistent with A.1.",
				ecf: {
					applied: true,
					sourceSubpartId: "part-a",
					sourceSubpartLabel: "A.1",
					earlierSlip: "Missing factor of 2 in restoring torque.",
					downstreamCreditPoints: 2.5,
					rationale: "Correctly applied $\\omega = \\sqrt{\\kappa / I}$ to the earlier torque.",
				},
			},
			{
				subpartId: "part-c",
				label: "A.3",
				awardedPoints: 2,
				maxPoints: 3,
				status: "partial",
				feedback: "Substitution correct with minor rounding slip.",
			},
		],
		suggestedOutcome: "partial",
		suggestedErrorTags: ["algebra_dimensional_slip"],
		visionMode: "none",
		inspectedAttachmentIds: [],
		model: COACH_MODEL,
		...overrides,
	};
}

function makeFinalizedAttempt(params: {
	id: string;
	task: StoredTaskRecord;
	outcome: "solved" | "partial" | "abandoned";
	hintsUsed?: number;
	hintRungs?: readonly ("H1" | "H2" | "H3" | "H4")[];
	errorTags?: readonly ErrorTaxonomyTag[];
	completedMinutesOffset: number;
}): AttemptRecord {
	let attempt = createAttemptRecord(params.task, {
		id: params.id,
		createdAt: plusMinutes(params.completedMinutesOffset - 10),
	});
	if (params.hintRungs && params.hintRungs.length > 0) {
		for (let i = 0; i < params.hintRungs.length; i++) {
			const obsTime = plusMinutes(params.completedMinutesOffset - 9 + i * 2);
			const hintTime = plusMinutes(params.completedMinutesOffset - 8 + i * 2);
			attempt = addAttemptObservation(params.task, attempt, {
				id: `obs-${params.id}-${i}`,
				kind: "observation",
				text: `Observation ${i + 1}`,
				createdAt: obsTime,
			}).attempt;
			attempt = recordAttemptHint(params.task, attempt, {
				id: `hint-${params.id}-${i}`,
				rung: params.hintRungs[i]!,
				text: `Hint ${params.hintRungs[i]}`,
				groundingSource: "official_reference",
				deliveredAt: hintTime,
				visionMode: "none",
				model: COACH_MODEL,
			}).attempt;
		}
	}

	const completedAt = plusMinutes(params.completedMinutesOffset);
	const finalized = completeAttemptRecord(params.task, attempt, {
		outcome: params.outcome,
		...(params.hintsUsed !== undefined ? { hintsUsed: params.hintsUsed } : {}),
		completedAt,
	});

	if (params.errorTags && params.errorTags.length > 0) {
		return recordAttemptPostmortem(params.task, finalized, {
			errorTags: params.errorTags,
			reflection: "Recorded tags",
			updatedAt: plusMinutes(params.completedMinutesOffset + 1),
		});
	}
	return finalized;
}

describe("error taxonomy, calendar dates, and postmortem validation", () => {
	test("provides track-scoped error taxonomy and normalizes deduplicated tags with bounds", () => {
		assert.equal(ERROR_TAXONOMY_CATALOG.length, 11);
		assert.equal(ERROR_TAXONOMY_TAGS.length, 11);
		for (const tag of ERROR_TAXONOMY_TAGS) {
			assert.equal(ERROR_TAXONOMY_BY_TAG[tag].tag, tag);
		}

		const imoTags = getErrorTaxonomyForTrack("IMO").map((e) => e.tag);
		assert.equal(imoTags.includes("missing_lemma"), true);
		assert.equal(imoTags.includes("physics_modeling"), false);
		assert.equal(imoTags.includes("complexity_tle"), false);

		const iphoTags = getErrorTaxonomyForTrack("IPhO").map((e) => e.tag);
		assert.equal(iphoTags.includes("physics_modeling"), true);
		assert.equal(iphoTags.includes("algebra_dimensional_slip"), true);
		assert.equal(iphoTags.includes("experiment_metric_flaw"), false);

		const ioiTags = getErrorTaxonomyForTrack("IOI").map((e) => e.tag);
		assert.equal(ioiTags.includes("complexity_tle"), true);
		assert.equal(ioiTags.includes("implementation_bug"), true);

		const iaioTags = getErrorTaxonomyForTrack("IAIO").map((e) => e.tag);
		assert.equal(iaioTags.includes("experiment_metric_flaw"), true);

		assert.deepEqual(
			normalizeErrorTaxonomyTags(["proof_rigor_gap", "missing_lemma", "proof_rigor_gap"]),
			["proof_rigor_gap", "missing_lemma"],
		);
		assert.deepEqual(normalizeErrorTaxonomyTags([]), []);

		assert.throws(() => normalizeErrorTaxonomyTags("missing_lemma"), /array/);
		assert.throws(() => normalizeErrorTaxonomyTags(["not_a_tag"]), /Invalid error taxonomy tag/);
		assert.throws(
			() => normalizeErrorTaxonomyTags(Array(12).fill("missing_lemma")),
			/at most 11/,
		);
	});

	test("validates Gregorian calendar dates and computes UTC calendar arithmetic cleanly", () => {
		assert.equal(isValidCalendarDate("2024-02-29"), true);
		assert.equal(isValidCalendarDate("2026-12-22"), true);
		assert.equal(isValidCalendarDate("2026-02-29"), false);
		assert.equal(isValidCalendarDate("2026-02-30"), false);
		assert.equal(isValidCalendarDate("2026-13-01"), false);
		assert.equal(isValidCalendarDate("2026-00-10"), false);
		assert.equal(isValidCalendarDate("2026-1-5"), false);
		assert.equal(isValidCalendarDate("2026-12-22T00:00:00Z"), false);

		assert.equal(isoToCalendarDate("2026-12-22T23:59:59.000Z"), "2026-12-22");
		assert.equal(isoToCalendarDate("2026-12-22T23:30:00-02:00"), "2026-12-23");
		assert.equal(addDaysToCalendarDate("2024-02-28", 1), "2024-02-29");
		assert.equal(addDaysToCalendarDate("2026-02-28", 1), "2026-03-01");
		assert.equal(addDaysToCalendarDate("2026-12-30", 3), "2027-01-02");
		assert.equal(addDaysToCalendarDate("2026-01-02", -3), "2025-12-30");

		assert.equal(diffCalendarDays("2026-12-22", "2026-12-25"), 3);
		assert.equal(diffCalendarDays("2026-12-22", "2026-12-22"), 0);
		assert.equal(diffCalendarDays("2026-12-22", "2026-12-19"), -3);
		assert.equal(diffCalendarDays("2024-02-28", "2024-03-01"), 2);

		assert.throws(() => diffCalendarDays("2026-02-30", "2026-03-01"), /Invalid calendar date/);
		assert.throws(() => addDaysToCalendarDate("2026-12-22", 1.5), /safe integer/);
	});

	test("validates and defensively clones AttemptPostmortemRecord", () => {
		const valid = {
			errorTags: ["missing_lemma", "proof_rigor_gap"] as const,
			reflection: "Forgot to check equality.",
			keyGapSummary: "Need AM-GM equality condition check.",
			scheduledReattemptDueDate: "2026-12-29",
			recordedAt: T0,
			updatedAt: plusMinutes(5),
		};
		assert.equal(isValidAttemptPostmortemRecord(valid), true);

		const cloned = cloneAttemptPostmortemRecord(valid);
		assert.deepEqual(cloned, valid);
		assert.notEqual(cloned.errorTags, valid.errorTags);

		assert.equal(isValidAttemptPostmortemRecord({ ...valid, extra: true }), false);
		assert.equal(
			isValidAttemptPostmortemRecord({ ...valid, errorTags: ["missing_lemma", "missing_lemma"] }),
			false,
		);
		assert.equal(isValidAttemptPostmortemRecord({ ...valid, keyGapSummary: "   " }), false);
		assert.equal(
			isValidAttemptPostmortemRecord({ ...valid, scheduledReattemptDueDate: "2026-02-30" }),
			false,
		);
		assert.equal(
			isValidAttemptPostmortemRecord({ ...valid, reflection: "x".repeat(4001) }),
			false,
		);
	});
});

describe("IMO 0-7 and IPhO subpart+ECF critique boundary parser and validators", () => {
	test("parses valid IMO 0-7 critique from fenced JSON with LaTeX backslashes and alternative strategy", () => {
		const task = makeImoTask();
		const rawOutput = [
			"Here is the rubric critique:",
			"```json",
			"{",
			'  "score": 6,',
			'  "summary": "Complete proof using $\\sum_{cyc} \\alpha \\le 1$ and $\\sqrt{ab} \\le \\frac{a+b}{2}$ with one minor wording gap.",',
			'  "alternativeStrategyAccepted": true,',
			'  "alternativeStrategyNote": "Used tangent line method $\\in \\mathbb{R}^+$ instead of official factorization.",',
			'  "milestones": [',
			'    {"id": "m1", "title": "Reduction to symmetric sum", "awardedPoints": 3, "maxPoints": 3, "status": "earned", "evidence": "Valid rewrite of $\\sum$." },',
			'    {"id": "m2", "title": "Final bound", "awardedPoints": 3, "maxPoints": 4, "status": "partial", "evidence": "Proved inequality, minor sign slip fixed at end." }',
			"  ],",
			'  "logicalGaps": [',
			'    {"id": "g1", "location": "Step 4", "kind": "unjustified_claim", "severity": "minor", "description": "Asserted convexity without stating second derivative.", "suggestion": "Note $f\'\'(x) > 0$ on $(0, \\infty)$." }',
			"  ],",
			'  "suggestedErrorTags": ["proof_rigor_gap", "hallucinated_tag", "proof_rigor_gap"],',
			'  "uncertaintyNotes": ["Handwriting near bottom was slightly cropped.", "Handwriting near bottom was slightly cropped."]',
			"}",
			"```",
		].join("\n");

		const parsed = parseCritiqueAgentOutput(rawOutput, task);
		assert.equal(parsed.trackId, "IMO");
		assert.equal(parsed.rubricKind, "imo_0_7");
		assert.equal(parsed.score, 6);
		assert.equal(parsed.maxScore, 7);
		assert.equal(parsed.suggestedOutcome, "solved");
		assert.equal(parsed.alternativeStrategyAccepted, true);
		assert.match(parsed.summary, /\\sum_\{cyc\}/);
		assert.equal(parsed.milestones.length, 2);
		assert.equal(parsed.logicalGaps.length, 1);
		assert.deepEqual(parsed.suggestedErrorTags, ["proof_rigor_gap"]);
		assert.deepEqual(parsed.modelUncertaintyNotes, ["Handwriting near bottom was slightly cropped."]);

		const partialRaw = JSON.stringify({
			score: 5,
			summary: "Partial progress.",
			alternativeStrategyAccepted: false,
			milestones: [
				{
					id: "m1",
					title: "Setup",
					awardedPoints: 5,
					maxPoints: 7,
					status: "partial",
					evidence: "Good partial progress.",
				},
			],
			logicalGaps: [],
		});
		const parsedPartial = parseCritiqueAgentOutput(partialRaw, task);
		assert.equal(parsedPartial.suggestedOutcome, "partial");

		const imoCritique = makeSampleImoCritique();
		assert.equal(formatCritiqueScoreLabel(imoCritique), "5 / 7");
		assert.equal(isValidAttemptCritiqueRecord(imoCritique), true);
	});

	test("does not publish a grade that contradicts the IMO milestone breakdown", () => {
		const critique = makeSampleImoCritique();
		for (const score of [0, 7]) {
			const inconsistent = { ...critique, score };
			assert.throws(() => parseCritiqueAgentOutput(JSON.stringify(inconsistent), makeImoTask()), /milestone.*total/i);
			assert.equal(isValidAttemptCritiqueRecord(inconsistent), false);
			const consistent = {
				...critique,
				score,
				milestones: critique.milestones.map(m => ({
					...m, awardedPoints: score === 7 ? m.maxPoints : 0, status: score === 7 ? "earned" : "missed",
				})),
			};
			const parsed = parseCritiqueAgentOutput(JSON.stringify(consistent), makeImoTask());
			assert.equal(parsed.trackId, "IMO");
			assert.equal(parsed.score, score);
		}
	});

	test("rejects invalid IMO critique outputs and unsupported tracks", () => {
		const imoTask = makeImoTask();
		const validBase = {
			score: 4,
			summary: "Solid start.",
			alternativeStrategyAccepted: false,
			milestones: [
				{
					id: "m1",
					title: "Step 1",
					awardedPoints: 4,
					maxPoints: 7,
					status: "partial",
					evidence: "Clean setup.",
				},
			],
			logicalGaps: [],
		};

		assert.throws(
			() => parseCritiqueAgentOutput(JSON.stringify({ ...validBase, score: 8 }), imoTask),
			/integer between 0 and 7/,
		);
		assert.throws(
			() => parseCritiqueAgentOutput(JSON.stringify({ ...validBase, score: 4.5 }), imoTask),
			/integer between 0 and 7/,
		);
		assert.throws(
			() => parseCritiqueAgentOutput(JSON.stringify({ ...validBase, milestones: [] }), imoTask),
			/non-empty array/,
		);
		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({
						...validBase,
						milestones: [{ ...validBase.milestones[0], awardedPoints: 5, maxPoints: 4 }],
					}),
					imoTask,
				),
			/awardedPoints/,
		);
		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({ ...validBase, suggestedErrorTags: [123] }),
					imoTask,
				),
			/must be a string/,
		);
		assert.throws(
			() => parseCritiqueAgentOutput(JSON.stringify({ ...validBase, suggestedOutcome: "partial" }), { ...makeIoiTask(), trackId: "IAIO" }),
			/theory/i,
		);
	});

	test("IOI critique requires a qualitative audit and limits suggestions to IOI tags", () => {
		const audit = {
			summary: "Use a set for distinct values.",
			timeComplexity: "O(n²) pair comparisons",
			spaceComplexity: "O(1) extra space",
			edgeCases: "The empty input accesses the first element.",
			subtaskProgress: "Only the small positive-length cases pass.",
			suggestedOutcome: "partial",
			suggestedErrorTags: ["complexity_tle", "physics_modeling", "implementation_bug"],
		};
		const parse = (value: unknown) => parseCritiqueAgentOutput(JSON.stringify(value), makeIoiTask());
		const parsed = parse(audit);
		assert.equal(parsed.trackId, "IOI");
		assert.equal(parsed.timeComplexity, audit.timeComplexity);
		assert.deepEqual(parsed.suggestedErrorTags, ["complexity_tle", "implementation_bug"]);
		for (const key of ["timeComplexity", "spaceComplexity", "edgeCases", "subtaskProgress", "suggestedOutcome"]) {
			assert.throws(() => parse({ ...audit, [key]: "" }), new RegExp(key));
		}
	});

	test("parses IPhO per-subpart critique with ECF matching, canonical ordering, and whole-task fallback", () => {
		const task = makeIphoTask();
		const rawOutOfOrder = JSON.stringify({
			summary: "Sign error in A.1 carried cleanly into A.2.",
			subpartScores: [
				{
					subpartId: "part-c",
					label: "wrong label ignored",
					awardedPoints: 2,
					maxPoints: 99,
					status: "partial",
					feedback: "Minor arithmetic rounding issue.",
				},
				{
					subpartId: "A.2",
					label: "A.2",
					awardedPoints: 3.5,
					maxPoints: 10,
					status: "ecf_credited",
					feedback: "Valid linearization based on A.1.",
					ecf: {
						applied: true,
						sourceSubpartId: "A.1",
						earlierSlip: "Dropped factor of 2.",
						downstreamCreditPoints: 2.5,
						rationale: "Correct small-angle derivation using earlier expression.",
					},
					dimensionalCheckNote: "Angular frequency has dimension s^-1.",
				},
				{
					subpartId: "part-a",
					awardedPoints: 2,
					maxPoints: 3,
					status: "partial",
					feedback: "Missing factor of 2.",
					ecf: { applied: false },
				},
			],
			suggestedErrorTags: ["algebra_dimensional_slip"],
		});

		const parsed = parseCritiqueAgentOutput(rawOutOfOrder, task);
		assert.equal(parsed.trackId, "IPhO");
		assert.equal(parsed.rubricKind, "ipho_subpart_ecf");
		assert.deepEqual(
			parsed.subpartScores.map((s) => ({
				id: s.subpartId,
				label: s.label,
				max: s.maxPoints,
				awarded: s.awardedPoints,
			})),
			[
				{ id: "part-a", label: "A.1", max: 3, awarded: 2 },
				{ id: "part-b", label: "A.2", max: 4, awarded: 3.5 },
				{ id: "part-c", label: "A.3", max: 3, awarded: 2 },
			],
		);
		assert.equal(parsed.subpartScores[0]?.ecf, undefined);
		assert.equal(parsed.subpartScores[1]?.ecf?.sourceSubpartId, "part-a");
		assert.equal(parsed.subpartScores[1]?.ecf?.sourceSubpartLabel, "A.1");
		assert.equal(parsed.totalScore, 7.5);
		assert.equal(parsed.maxScore, 10);
		assert.equal(parsed.ecfCreditTotal, 2.5);
		assert.equal(parsed.suggestedOutcome, "partial");

		const iphoCritique = makeSampleIphoCritique();
		assert.equal(formatCritiqueScoreLabel(iphoCritique), "7.5 / 10 (ECF +2.5)");
		assert.equal(
			formatCritiqueScoreLabel({
				...iphoCritique,
				totalScore: 8,
				ecfCreditTotal: 0,
				subpartScores: iphoCritique.subpartScores.map((p) => {
					const copy = { ...p, status: "partial" as const };
					delete copy.ecf;
					return copy;
				}),
			}),
			"8 / 10",
		);

		const wholeTask = makeIphoTask({ id: "task-ipho-whole", withSubparts: false });
		const wholeParsed = parseCritiqueAgentOutput(
			JSON.stringify({
				summary: "Complete analytical derivation.",
				subpartScores: [
					{
						subpartId: "whole",
						label: "Full Derivation",
						awardedPoints: 9,
						maxPoints: 10,
						status: "full",
						feedback: "Clean derivation with correct limits.",
					},
				],
			}),
			wholeTask,
		);
		assert.equal(wholeParsed.trackId, "IPhO");
		assert.equal(wholeParsed.totalScore, 9);
		assert.equal(wholeParsed.maxScore, 10);
		assert.equal(wholeParsed.suggestedOutcome, "solved");
	});

	test("rejects invalid IPhO subpart matches, missing subparts, and self-referencing or over-credited ECF", () => {
		const task = makeIphoTask();

		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({
						summary: "Missing part-c",
						subpartScores: [
							{ subpartId: "part-a", awardedPoints: 3, maxPoints: 3, status: "full", feedback: "Good." },
							{ subpartId: "part-b", awardedPoints: 4, maxPoints: 4, status: "full", feedback: "Good." },
						],
					}),
					task,
				),
			/missing score entries.*part-c/i,
		);

		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({
						summary: "Unknown subpart",
						subpartScores: [
							{ subpartId: "part-z", awardedPoints: 1, maxPoints: 3, status: "partial", feedback: "Huh." },
						],
					}),
					task,
				),
			/Unknown IPhO subpart/,
		);

		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({
						summary: "Self-referencing ECF",
						subpartScores: [
							{
								subpartId: "part-a",
								awardedPoints: 2,
								maxPoints: 3,
								status: "ecf_credited",
								feedback: "Slip.",
								ecf: {
									applied: true,
									sourceSubpartId: "part-a",
									earlierSlip: "Self",
									downstreamCreditPoints: 1,
									rationale: "Invalid self-ref.",
								},
							},
							{ subpartId: "part-b", awardedPoints: 4, maxPoints: 4, status: "full", feedback: "Good." },
							{ subpartId: "part-c", awardedPoints: 3, maxPoints: 3, status: "full", feedback: "Good." },
						],
					}),
					task,
				),
			/cannot reference itself/,
		);

		assert.throws(
			() =>
				parseCritiqueAgentOutput(
					JSON.stringify({
						summary: "ECF exceeds awarded",
						subpartScores: [
							{ subpartId: "part-a", awardedPoints: 1, maxPoints: 3, status: "partial", feedback: "Slip." },
							{
								subpartId: "part-b",
								awardedPoints: 2,
								maxPoints: 4,
								status: "ecf_credited",
								feedback: "Carried.",
								ecf: {
									applied: true,
									sourceSubpartId: "part-a",
									earlierSlip: "Sign",
									downstreamCreditPoints: 2.5,
									rationale: "Too large.",
								},
							},
							{ subpartId: "part-c", awardedPoints: 3, maxPoints: 3, status: "full", feedback: "Good." },
						],
					}),
					task,
				),
			/downstreamCreditPoints/,
		);
	});

	test("ECF must point to an earlier part in task order, even if the reply is out of order", () => {
		const critique = makeSampleIphoCritique();
		const [a, b, c] = critique.subpartScores;
		assert.ok(a && b?.ecf && c);
		const backwards = { ...b, ecf: { ...b.ecf, sourceSubpartId: c.subpartId, sourceSubpartLabel: c.label } };
		const raw = JSON.stringify({ summary: critique.summary, subpartScores: [c, backwards, a] });
		assert.throws(() => parseCritiqueAgentOutput(raw, makeIphoTask()), /earlier subpart/i);
		assert.equal(isValidAttemptCritiqueRecord({ ...critique, subpartScores: [a, backwards, c] }), false);
	});

	test("derives deterministic structural uncertainty notices and validates stored critique invariants", () => {
		const presolveNotices = deriveCritiqueUncertaintyNotices({
			groundingSource: "ai_presolve",
			localVerification: "disabled",
			visionMode: "unavailable_fallback",
			hadInlineVisuals: true,
			inspectedAttachmentCount: 0,
			modelUncertaintyNotes: ["Ambiguous notation on line 3", "Ambiguous notation on line 3"],
		});
		assert.deepEqual(
			presolveNotices.map((n) => n.code),
			["ungrounded_presolve", "local_verifier_disabled", "vision_fallback", "model_uncertainty"],
		);

		const uninspectedNotices = deriveCritiqueUncertaintyNotices({
			groundingSource: "official_reference",
			localVerification: "ran",
			visionMode: "native_tool_images",
			hadInlineVisuals: true,
			inspectedAttachmentCount: 0,
		});
		assert.deepEqual(
			uninspectedNotices.map((n) => n.code),
			["visual_uninspected"],
		);

		const capped = deriveCritiqueUncertaintyNotices({
			groundingSource: "ai_presolve",
			localVerification: "disabled",
			visionMode: "none",
			hadInlineVisuals: false,
			inspectedAttachmentCount: 0,
			modelUncertaintyNotes: Array.from({ length: 20 }, (_, i) => `Uncertainty note ${i}`),
		});
		assert.equal(capped.length, MAX_CRITIQUE_UNCERTAINTY_NOTICES);

		const imo = makeSampleImoCritique();
		const cloned = cloneAttemptCritiqueRecord(imo);
		assert.deepEqual(cloned, imo);
		assert.notEqual(cloned, imo);

		assert.equal(
			isValidAttemptCritiqueRecord({ ...imo, groundingSource: "ai_presolve" }),
			false,
			"ai_presolve must require presolveId",
		);
		assert.equal(
			isValidAttemptCritiqueRecord({
				...imo,
				groundingSource: "official_reference",
				presolveId: "pre-1",
			}),
			false,
			"official_reference must forbid presolveId",
		);

		const ipho = makeSampleIphoCritique();
		assert.equal(isValidAttemptCritiqueRecord(ipho), true);
		assert.equal(
			isValidAttemptCritiqueRecord({ ...ipho, totalScore: 9 }),
			false,
			"IPhO totalScore must match sum of subpart awardedPoints",
		);
	});
});

describe("Stage 3 critique and Stage 4 post-mortem attempt lifecycle", () => {
	test("freezes Flexible and Strict Timed timers on critique, locks solo edits, and finalizes post-mortem cleanly", () => {
		const task = makeImoTask();
		let flex = createAttemptRecord(task, { id: "att-flex", createdAt: T0 });
		assert.equal(hasSubmittableAttemptWork(flex), false);

		assert.throws(
			() =>
				recordAttemptCritique(task, flex, {
					critique: makeSampleImoCritique(),
					submittedAt: plusMinutes(15),
				}),
			/empty attempt/i,
		);

		flex = pauseAttemptRecord(flex, plusMinutes(10));
		flex = resumeAttemptRecord(flex, plusMinutes(25));

		const postmortemStage = recordAttemptCritique(task, flex, {
			critique: makeSampleImoCritique({ activeTimeMsAtSubmit: 0 }),
			scratchpad: "Final proof submitted during critique.",
			submittedAt: plusMinutes(35),
			coachSessionId: "coach_sess_1",
		});

		assert.equal(postmortemStage.stage, "postmortem");
		assert.equal(postmortemStage.status, "in_progress");
		assert.equal(postmortemStage.outcome, "in_progress");
		assert.equal(postmortemStage.completedAt, null);
		assert.equal(postmortemStage.timer.state, "stopped");
		assert.equal(postmortemStage.timer.activeTimeMs, 20 * 60_000);
		assert.equal(postmortemStage.timer.wallTimeMs, 35 * 60_000);
		assert.equal(postmortemStage.timer.wallEndAt, plusMinutes(35));
		assert.equal(postmortemStage.critique.activeTimeMsAtSubmit, 20 * 60_000);
		assert.equal(postmortemStage.coachSessionId, "coach_sess_1");
		assert.equal(isValidAttemptRecord(postmortemStage), true);
		assert.equal(computeHintGateState(postmortemStage).status, "attempt_closed");
		assert.equal(isValidAttemptRecord({ ...flex, critique: postmortemStage.critique }), false);

		assert.throws(() => pauseAttemptRecord(postmortemStage, plusMinutes(36)), /postmortem/i);
		assert.throws(() => resumeAttemptRecord(postmortemStage, plusMinutes(36)), /postmortem/i);
		assert.throws(
			() => saveAttemptDraft(task, postmortemStage, { scratchpad: "Late edit", updatedAt: plusMinutes(36) }),
			/postmortem/i,
		);
		assert.throws(
			() =>
				addAttemptObservation(task, postmortemStage, {
					id: "obs-late",
					kind: "observation",
					text: "Too late",
					createdAt: plusMinutes(36),
				}),
			/postmortem/i,
		);
		assert.throws(
			() =>
				addAttemptAttachment(task, postmortemStage, {
					id: "att-late",
					kind: "photo",
					src: TINY_PNG,
					mimeType: "image/png",
					createdAt: plusMinutes(36),
				}),
			/postmortem/i,
		);
		assert.throws(
			() =>
				recordAttemptHint(task, postmortemStage, {
					id: "h-late",
					rung: "H1",
					text: "Late hint",
					groundingSource: "official_reference",
					deliveredAt: plusMinutes(36),
					visionMode: "none",
					model: COACH_MODEL,
				}),
			/postmortem/i,
		);
		assert.throws(
			() =>
				recordAttemptCritique(task, postmortemStage, {
					critique: makeSampleImoCritique(),
					submittedAt: plusMinutes(36),
				}),
			/already been submitted/i,
		);

		const savedDraftPm = recordAttemptPostmortem(task, postmortemStage, {
			errorTags: ["case_analysis_omission", "proof_rigor_gap"],
			reflection: "Missed equality condition.",
			keyGapSummary: "Check when $(a-b)^2=0$.",
			scheduledReattemptDueDate: "2026-12-29",
			finalize: false,
			updatedAt: plusMinutes(40),
		});
		assert.equal(savedDraftPm.stage, "postmortem");
		assert.equal(savedDraftPm.status, "in_progress");
		assert.equal(savedDraftPm.postmortem?.recordedAt, plusMinutes(40));
		assert.equal(savedDraftPm.postmortem?.scheduledReattemptDueDate, "2026-12-29");

		const finalized = recordAttemptPostmortem(task, savedDraftPm, {
			errorTags: ["case_analysis_omission"],
			reflection: "Final reflection before completing.",
			finalize: true,
			updatedAt: plusMinutes(45),
		});
		assert.equal(finalized.stage, "completed");
		assert.equal(finalized.status, "completed");
		assert.equal(finalized.outcome, "partial");
		assert.equal(finalized.completedAt, plusMinutes(45));
		assert.equal(finalized.timer.activeTimeMs, 20 * 60_000, "active solving time remains frozen");
		assert.equal(finalized.timer.wallTimeMs, 35 * 60_000, "wall solving time remains frozen at critique submit");
		assert.equal(finalized.timer.wallEndAt, plusMinutes(45));
		assert.equal(finalized.postmortem?.recordedAt, plusMinutes(40), "original recordedAt preserved");
		assert.equal(
			finalized.postmortem?.scheduledReattemptDueDate,
			"2026-12-29",
			"undefined preserves scheduledReattemptDueDate",
		);
		assert.equal(isValidAttemptRecord(finalized), true);

		const editedAfterComplete = recordAttemptPostmortem(task, finalized, {
			errorTags: ["missing_lemma"],
			reflection: "Updated after reviewing notes.",
			scheduledReattemptDueDate: null,
			updatedAt: plusMinutes(60),
		});
		assert.equal(editedAfterComplete.status, "completed");
		assert.equal(editedAfterComplete.outcome, "partial");
		assert.equal(editedAfterComplete.completedAt, plusMinutes(45));
		assert.equal(editedAfterComplete.scratchpad, "Final proof submitted during critique.");
		assert.equal(editedAfterComplete.timer.activeTimeMs, 20 * 60_000);
		assert.equal(editedAfterComplete.postmortem?.scheduledReattemptDueDate, undefined);
		assert.deepEqual(editedAfterComplete.postmortem?.errorTags, ["missing_lemma"]);

		const strict = createAttemptRecord(task, {
			id: "att-strict",
			strictTimed: true,
			budgetMinutes: 60,
			createdAt: T0,
		});
		const strictWithNotes = saveAttemptDraft(task, strict, {
			notes: "Strict timed attempt work.",
			updatedAt: plusMinutes(20),
		});
		const strictCritiqued = recordAttemptCritique(task, strictWithNotes, {
			critique: makeSampleImoCritique(),
			submittedAt: plusMinutes(50),
		});
		assert.equal(strictCritiqued.timer.state, "stopped");
		assert.equal(strictCritiqued.timer.strictTimed, true);
		assert.equal(strictCritiqued.timer.activeTimeMs, 50 * 60_000);
		assert.equal(strictCritiqued.timer.wallTimeMs, 50 * 60_000);

		const completedViaCompleteRpc = completeAttemptRecord(task, strictCritiqued, {
			outcome: "solved",
			completedAt: plusMinutes(55),
		});
		assert.equal(completedViaCompleteRpc.timer.activeTimeMs, 50 * 60_000);
		assert.equal(completedViaCompleteRpc.timer.wallTimeMs, 50 * 60_000);
		assert.equal(completedViaCompleteRpc.timer.wallEndAt, plusMinutes(55));
		assert.equal(isValidAttemptRecord(completedViaCompleteRpc), true);

		assert.throws(
			() =>
				completeAttemptRecord(task, strictCritiqued, {
					outcome: "solved",
					scratchpad: "Trying to rewrite locked work",
					completedAt: plusMinutes(55),
				}),
			/frozen/i,
		);
	});

	test("downgrades provenance on mid-attempt unlock, enforces strict disk validation, and hydrates V55/V56/V57 records", () => {
		const blindTask = makeImoTask();
		const started = saveAttemptDraft(
			blindTask,
			createAttemptRecord(blindTask, { id: "att-unlock", createdAt: T0 }),
			{ scratchpad: "Working...", updatedAt: plusMinutes(5) },
		);
		const unlockedTask = unlockTaskSpoiler(blindTask, plusMinutes(8));
		const critiqued = recordAttemptCritique(unlockedTask, started, {
			critique: makeSampleImoCritique(),
			submittedAt: plusMinutes(10),
		});
		assert.equal(critiqued.provenance, "re_attempt_after_solution");

		assert.equal(
			isValidAttemptRecord({ ...critiqued, critique: undefined }),
			false,
			"postmortem stage without critique must be rejected",
		);
		assert.equal(
			isValidAttemptRecord({ ...critiqued, critique: makeSampleIphoCritique() }),
			false,
			"critique trackId must match attempt trackId",
		);

		const rawObsAttempt = addAttemptObservation(blindTask, started, {
			id: "obs-1",
			kind: "observation",
			text: "Key check",
			createdAt: plusMinutes(6),
		}).attempt;
		const withAttachment = addAttemptAttachment(blindTask, rawObsAttempt, {
			id: "img-1",
			kind: "photo",
			src: TINY_PNG,
			mimeType: "image/png",
			createdAt: plusMinutes(7),
		}).attempt;
		const critiquedWithMedia = recordAttemptCritique(blindTask, withAttachment, {
			critique: makeSampleImoCritique(),
			submittedAt: plusMinutes(10),
		});
		assert.throws(
			() => removeAttemptObservation(critiquedWithMedia, "obs-1", plusMinutes(11)),
			/postmortem/i,
		);
		assert.throws(
			() => removeAttemptAttachment(critiquedWithMedia, "img-1", plusMinutes(11)),
			/postmortem/i,
		);
		assert.throws(
			() =>
				recordAttemptPostmortem(blindTask, started, {
					errorTags: ["missing_lemma"],
					updatedAt: plusMinutes(11),
				}),
			/submitted for critique or finalized/i,
		);

		const legacyV55: LegacyAttemptRecordV55 = {
			id: "att-v55",
			taskId: blindTask.id,
			trackId: "IMO",
			provenance: "blind_solo",
			status: "completed",
			outcome: "solved",
			hintsUsed: 1,
			notes: "Old record",
			createdAt: T0,
			updatedAt: plusMinutes(20),
			completedAt: plusMinutes(20),
		};
		const legacyV56: LegacyAttemptRecordV56 = {
			id: "att-v56",
			taskId: blindTask.id,
			trackId: "IMO",
			provenance: "blind_solo",
			stage: "solo",
			status: "in_progress",
			outcome: "in_progress",
			hintsUsed: 0,
			scratchpad: "V56 work",
			notes: "",
			observations: [],
			attachments: [],
			subpartAnswers: [],
			timer: {
				strictTimed: false,
				state: "running",
				budgetMinutes: 60,
				wallStartAt: T0,
				activeTimeMs: 0,
				wallTimeMs: 0,
				lastResumedAt: T0,
				pausedAt: null,
				wallEndAt: null,
			},
			createdAt: T0,
			updatedAt: T0,
			completedAt: null,
		};
		const v57Attempt = createAttemptRecord(blindTask, { id: "att-v57", createdAt: T0 });

		const hydrated = normalizeStoredAttemptList([legacyV55, legacyV56, v57Attempt], [blindTask]);
		assert.equal(hydrated.length, 3);
		for (const item of hydrated) {
			assert.equal(isValidAttemptRecord(item), true);
		}
	});
});

describe("scheduled re-attempts and lazy reattempts.json storage", () => {
	test("upserts, resolves, dismisses, classifies overdue/due_today/upcoming, and sorts deterministically", () => {
		const taskA = makeImoTask({ id: "task-a" });
		const taskB = makeImoTask({ id: "task-b", solutionViewed: true });
		const taskC = makeImoTask({ id: "task-c" });

		let list: ScheduledReattemptRecord[] = [];
		const first = upsertScheduledReattempt(list, {
			id: "reatt-1",
			taskId: taskA.id,
			trackId: "IMO",
			sourceAttemptId: "att-1",
			dueDate: "2026-12-25",
			reason: "Retry equality proof",
			errorTags: ["case_analysis_omission", "case_analysis_omission"],
			nowIso: T0,
		});
		list = first.records;
		assert.equal(first.record.id, "reatt-1");
		assert.deepEqual(first.record.errorTags, ["case_analysis_omission"]);

		const updatedSameTask = upsertScheduledReattempt(list, {
			id: "reatt-new-id-ignored",
			taskId: taskA.id,
			trackId: "IMO",
			sourceAttemptId: "att-2",
			dueDate: "2026-12-20",
			reason: "Moved earlier",
			errorTags: ["proof_rigor_gap"],
			nowIso: plusMinutes(10),
		});
		list = updatedSameTask.records;
		assert.equal(list.length, 1);
		assert.equal(updatedSameTask.record.id, "reatt-1", "updating active schedule preserves id");
		assert.equal(updatedSameTask.record.createdAt, T0, "updating active schedule preserves createdAt");
		assert.equal(updatedSameTask.record.dueDate, "2026-12-20");

		list = upsertScheduledReattempt(list, {
			id: "reatt-2",
			taskId: taskB.id,
			trackId: "IMO",
			sourceAttemptId: "att-3",
			dueDate: "2026-12-22",
			reason: "Due today check",
			errorTags: ["missing_lemma"],
			nowIso: plusMinutes(15),
		}).records;

		list = upsertScheduledReattempt(list, {
			id: "reatt-3",
			taskId: taskC.id,
			trackId: "IMO",
			sourceAttemptId: "att-4",
			dueDate: "2026-12-28",
			reason: "Upcoming review",
			errorTags: [],
			nowIso: plusMinutes(20),
		}).records;

		const views = toScheduledReattemptViews(list, [taskA, taskB, taskC], "2026-12-22T18:00:00.000Z");
		assert.deepEqual(
			views.map((v) => ({
				id: v.id,
				dueState: v.dueState,
				isDue: v.isDue,
				daysUntilDue: v.daysUntilDue,
				nextProvenance: v.nextAttemptProvenance,
			})),
			[
				{ id: "reatt-1", dueState: "overdue", isDue: true, daysUntilDue: -2, nextProvenance: "blind_solo" },
				{
					id: "reatt-2",
					dueState: "due_today",
					isDue: true,
					daysUntilDue: 0,
					nextProvenance: "re_attempt_after_solution",
				},
				{ id: "reatt-3", dueState: "upcoming", isDue: false, daysUntilDue: 6, nextProvenance: "blind_solo" },
			],
		);

		const completed = resolveScheduledReattemptForTask(list, {
			taskId: taskB.id,
			status: "completed",
			resolvedAt: plusMinutes(30),
			resolvedByAttemptId: "att-retry-b",
		});
		assert.equal(completed.resolved?.status, "completed");
		assert.equal(completed.resolved?.resolvedByAttemptId, "att-retry-b");
		list = completed.records;

		const dismissed = dismissScheduledReattemptById(list, "reatt-3", plusMinutes(35));
		assert.equal(dismissed.dismissed.status, "dismissed");
		list = dismissed.records;
		assert.throws(
			() => dismissScheduledReattemptById(list, "reatt-3", plusMinutes(40)),
			/already dismissed/,
		);

		const remainingViews = toScheduledReattemptViews(list, [taskA, taskB, taskC], T0);
		assert.deepEqual(
			remainingViews.map((v) => v.id),
			["reatt-1"],
		);

		const afterDelete = removeReattemptsForTask(list, taskA.id);
		assert.equal(afterDelete.some((r) => r.taskId === taskA.id), false);

		assert.equal(
			isValidScheduledReattemptList([
				{
					id: "dup-1",
					taskId: "task-x",
					trackId: "IMO",
					sourceAttemptId: "att-1",
					dueDate: "2026-12-25",
					reason: "First",
					errorTags: [],
					status: "scheduled",
					createdAt: T0,
					updatedAt: T0,
				},
				{
					id: "dup-2",
					taskId: "task-x",
					trackId: "IMO",
					sourceAttemptId: "att-2",
					dueDate: "2026-12-26",
					reason: "Second active for same task",
					errorTags: [],
					status: "scheduled",
					createdAt: T0,
					updatedAt: T0,
				},
			]),
			false,
			"at most one active scheduled re-attempt per taskId",
		);
	});

	test("keeps reattempts.json lazy on fresh boot, recovers from .bak, and fails closed on unrecoverable corruption", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();

			assert.equal(initial.reattempts.version, STORE_VERSION);
			assert.equal(initial.reattempts.revision, 0);
			assert.deepEqual(initial.reattempts.value, []);
			assert.deepEqual(
				fs.readdirSync(dataDir).sort(),
				["attempts.json", "settings.json", "syllabus.json", "tasks.json"],
				"reattempts.json must remain lazy until written",
			);

			const rec1: ScheduledReattemptRecord = {
				id: "reatt-store-1",
				taskId: "task-imo-1",
				trackId: "IMO",
				sourceAttemptId: "att-1",
				dueDate: "2026-12-29",
				reason: "Re-derive proof cleanly",
				errorTags: ["proof_rigor_gap"],
				status: "scheduled",
				createdAt: T0,
				updatedAt: T0,
			};

			const rev1 = stores.reattempts.write(0, [rec1]);
			assert.equal(rev1.revision, 1);
			assert.throws(() => stores.reattempts.write(0, [rec1]), VersionConflictError);

			const rec2: ScheduledReattemptRecord = {
				...rec1,
				dueDate: "2026-12-30",
				updatedAt: plusMinutes(5),
			};
			const rev2 = stores.reattempts.write(1, [rec2]);
			assert.equal(rev2.revision, 2);
			assert.equal(fs.existsSync(path.join(dataDir, "reattempts.json.bak")), true);

			fs.writeFileSync(path.join(dataDir, "reattempts.json"), "{corrupt json", "utf8");
			const recovered = createOlympiadStores(dataDir).loadAll();
			assert.equal(recovered.reattempts.revision, 1);
			assert.equal(recovered.reattempts.value[0]?.dueDate, "2026-12-29");
			assert.equal(
				recovered.recoveryNotices.some((notice) => notice.includes("reattempts.json")),
				true,
			);

			fs.writeFileSync(path.join(dataDir, "reattempts.json"), "{corrupt", "utf8");
			fs.writeFileSync(path.join(dataDir, "reattempts.json.bak"), "{also corrupt", "utf8");
			assert.throws(
				() => createOlympiadStores(dataDir).loadAll(),
				(err: unknown) => err instanceof StoreCorruptError && err.code === "CORRUPT_STORE",
			);
		} finally {
			cleanupDir(dataDir);
		}
	});
});

describe("local Tier readiness and per-syllabus error summaries", () => {
	test("derives max hint rung from dispensed hints or legacy hintsUsed", () => {
		const task = makeImoTask();
		const unaided = createAttemptRecord(task, { id: "att-u", createdAt: T0 });
		assert.equal(getAttemptMaxHintRung(unaided), "none");
		assert.equal(getAttemptMaxHintRung({ hints: [], hintsUsed: 1 }), "H1");
		assert.equal(getAttemptMaxHintRung({ hints: [], hintsUsed: 2 }), "H2");
		assert.equal(getAttemptMaxHintRung({ hints: [], hintsUsed: 3 }), "H3");
		assert.equal(getAttemptMaxHintRung({ hints: [], hintsUsed: 5 }), "H4");
	});

	test("computes no_data, recommend_teach, drop_tier, stay_calibrating, promote_tier, peak_mastery, and subtree deduplication", () => {
		const syllabi = makeTestSyllabi();

		const t1Task = makeImoTask({ id: "task-t1", tier: "T1", syllabusNodeIds: ["imo-alg-fe"] });
		const t3Task = makeImoTask({ id: "task-t3", tier: "T3", syllabusNodeIds: ["imo-alg-ineq"] });
		const t5Task = makeImoTask({ id: "task-t5", tier: "T5", syllabusNodeIds: ["imo-alg-poly"] });
		const iphoT2Task = makeIphoTask({ id: "task-ipho-t2" });
		const iphoUnlockedTask = makeIphoTask({ id: "task-ipho-unlocked", solutionViewed: true });

		const onlyPostSolution = computeReadinessByTrack(
			syllabi,
			[iphoUnlockedTask],
			[
				makeFinalizedAttempt({
					id: "reatt-only-1",
					task: iphoUnlockedTask,
					outcome: "solved",
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "reatt-only-2",
					task: iphoUnlockedTask,
					outcome: "solved",
					completedMinutesOffset: 40,
				}),
				makeFinalizedAttempt({
					id: "reatt-only-3",
					task: iphoUnlockedTask,
					outcome: "solved",
					completedMinutesOffset: 60,
				}),
			],
		);
		const iphoNode = onlyPostSolution.IPhO["ipho-mech"]!;
		assert.equal(iphoNode.action, "no_data");
		assert.equal(iphoNode.blindSolo.total, 0);
		assert.equal(iphoNode.reattemptsAfterSolution.total, 3);
		assert.equal(iphoNode.reattemptsAfterSolution.solved, 3);
		assert.match(iphoNode.rationale, /post-solution re-attempts/i);

		const t1Struggle = computeReadinessByTrack(
			syllabi,
			[t1Task],
			[
				makeFinalizedAttempt({
					id: "t1-1",
					task: t1Task,
					outcome: "partial",
					errorTags: ["missing_lemma"],
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "t1-2",
					task: t1Task,
					outcome: "solved",
					hintRungs: ["H1", "H2", "H3"],
					errorTags: ["conceptual_gap"],
					completedMinutesOffset: 40,
				}),
			],
		);
		assert.equal(t1Struggle.IMO["imo-alg-fe"]?.action, "recommend_teach");
		assert.equal(t1Struggle.IMO["imo-alg-fe"]?.recommendedTier, "T1");
		assert.equal(t1Struggle.IMO["imo-alg-fe"]?.blindSolo.h3h4Reliance, 1);
		assert.equal(t1Struggle.IMO["imo-alg-fe"]?.blindSolo.misses, 1);

		const t3Drop = computeReadinessByTrack(
			syllabi,
			[t3Task],
			[
				makeFinalizedAttempt({
					id: "t3-drop-1",
					task: t3Task,
					outcome: "abandoned",
					errorTags: ["search_dead_end"],
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "t3-drop-2",
					task: t3Task,
					outcome: "solved",
					hintRungs: ["H1", "H2", "H3", "H4"],
					errorTags: ["missing_lemma"],
					completedMinutesOffset: 40,
				}),
			],
		);
		assert.equal(t3Drop.IMO["imo-alg-ineq"]?.action, "drop_tier");
		assert.equal(t3Drop.IMO["imo-alg-ineq"]?.recommendedTier, "T2");

		const t3ConceptualTeach = computeReadinessByTrack(
			syllabi,
			[t3Task],
			[
				makeFinalizedAttempt({
					id: "t3-con-1",
					task: t3Task,
					outcome: "partial",
					errorTags: ["conceptual_gap"],
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "t3-con-2",
					task: t3Task,
					outcome: "abandoned",
					errorTags: ["conceptual_gap", "missing_lemma"],
					completedMinutesOffset: 40,
				}),
			],
		);
		assert.equal(t3ConceptualTeach.IMO["imo-alg-ineq"]?.action, "recommend_teach");
		assert.equal(t3ConceptualTeach.IMO["imo-alg-ineq"]?.recommendedTier, "T2");

		const h2Calibrating = computeReadinessByTrack(
			syllabi,
			[t3Task],
			[
				makeFinalizedAttempt({
					id: "h2-1",
					task: t3Task,
					outcome: "solved",
					hintRungs: ["H1", "H2"],
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "h2-2",
					task: t3Task,
					outcome: "solved",
					hintRungs: ["H1", "H2"],
					completedMinutesOffset: 40,
				}),
				makeFinalizedAttempt({
					id: "h2-3",
					task: t3Task,
					outcome: "solved",
					hintRungs: ["H1", "H2"],
					completedMinutesOffset: 60,
				}),
			],
		);
		assert.equal(h2Calibrating.IMO["imo-alg-ineq"]?.action, "stay_calibrating");
		assert.equal(h2Calibrating.IMO["imo-alg-ineq"]?.blindSolo.h2Solves, 3);

		const t3Promote = computeReadinessByTrack(
			syllabi,
			[t3Task],
			[
				makeFinalizedAttempt({
					id: "p-1",
					task: t3Task,
					outcome: "solved",
					completedMinutesOffset: 20,
				}),
				makeFinalizedAttempt({
					id: "p-2",
					task: t3Task,
					outcome: "solved",
					hintRungs: ["H1"],
					completedMinutesOffset: 40,
				}),
				makeFinalizedAttempt({
					id: "p-3",
					task: t3Task,
					outcome: "solved",
					completedMinutesOffset: 60,
				}),
			],
		);
		assert.equal(t3Promote.IMO["imo-alg-ineq"]?.action, "promote_tier");
		assert.equal(t3Promote.IMO["imo-alg-ineq"]?.recommendedTier, "T4");
		assert.equal(t3Promote.IMO["imo-alg-ineq"]?.blindSolo.unaidedSolves, 2);
		assert.equal(t3Promote.IMO["imo-alg-ineq"]?.blindSolo.h1Solves, 1);

		const lowTierTasksOnT3 = makeImoTask({
			id: "task-t1-on-t3",
			tier: "T1",
			syllabusNodeIds: ["imo-alg-ineq"],
		});
		const noLowTierPromotion = computeReadinessByTrack(
			syllabi,
			[lowTierTasksOnT3],
			[
				makeFinalizedAttempt({ id: "lt-1", task: lowTierTasksOnT3, outcome: "solved", completedMinutesOffset: 20 }),
				makeFinalizedAttempt({ id: "lt-2", task: lowTierTasksOnT3, outcome: "solved", completedMinutesOffset: 40 }),
				makeFinalizedAttempt({ id: "lt-3", task: lowTierTasksOnT3, outcome: "solved", completedMinutesOffset: 60 }),
			],
		);
		assert.equal(
			noLowTierPromotion.IMO["imo-alg-ineq"]?.action,
			"stay_calibrating",
			"T1 solves must not promote a T3 node to T4",
		);

		const t5Peak = computeReadinessByTrack(
			syllabi,
			[t5Task],
			[
				makeFinalizedAttempt({ id: "pk-1", task: t5Task, outcome: "solved", completedMinutesOffset: 20 }),
				makeFinalizedAttempt({ id: "pk-2", task: t5Task, outcome: "solved", hintRungs: ["H1"], completedMinutesOffset: 40 }),
				makeFinalizedAttempt({ id: "pk-3", task: t5Task, outcome: "solved", completedMinutesOffset: 60 }),
			],
		);
		assert.equal(t5Peak.IMO["imo-alg-poly"]?.action, "peak_mastery");
		assert.equal(t5Peak.IMO["imo-alg-poly"]?.recommendedTier, "T5");

		const sharedTask = makeImoTask({
			id: "task-shared-siblings",
			tier: "T3",
			syllabusNodeIds: ["imo-alg-fe", "imo-alg-ineq"],
		});
		const sharedBlindAttempt = makeFinalizedAttempt({
			id: "att-shared-1",
			task: sharedTask,
			outcome: "partial",
			errorTags: ["proof_rigor_gap", "missing_lemma"],
			completedMinutesOffset: 20,
		});
		const sharedReattempt = makeFinalizedAttempt({
			id: "att-shared-re",
			task: unlockTaskSpoiler(sharedTask, plusMinutes(25)),
			outcome: "solved",
			errorTags: ["proof_rigor_gap"],
			completedMinutesOffset: 40,
		});

		const deduped = computeReadinessByTrack(
			syllabi,
			[sharedTask, iphoT2Task],
			[sharedBlindAttempt, sharedReattempt],
		);
		const parentSummary = deduped.IMO["imo-alg"]!;
		assert.equal(parentSummary.directBlindSolo.total, 0);
		assert.equal(
			parentSummary.blindSolo.total,
			1,
			"parent subtree must deduplicate an attempt linked to two sibling child nodes",
		);
		assert.equal(parentSummary.reattemptsAfterSolution.total, 1);
		assert.equal(parentSummary.errorSummary.totalTaggedAttempts, 2);
		assert.deepEqual(parentSummary.errorSummary.topTags[0], {
			tag: "proof_rigor_gap",
			label: "Proof rigor gap",
			count: 2,
			blindSoloCount: 1,
			reattemptCount: 1,
		});
		assert.deepEqual(parentSummary.errorSummary.topTags[1], {
			tag: "missing_lemma",
			label: "Missing lemma",
			count: 1,
			blindSoloCount: 1,
			reattemptCount: 0,
		});
	});
});

describe("Teach and Practice editable handoff draft builders", () => {
	test("builds targeted non-spoiler Teach and Practice openDraft payloads from attempt context", () => {
		const syllabi = makeTestSyllabi();
		const task = makeImoTask({ syllabusNodeIds: ["imo-alg-ineq"] });
		const started = saveAttemptDraft(
			task,
			createAttemptRecord(task, { id: "att-handoff", createdAt: T0 }),
			{ scratchpad: "Tried AM-GM on denominators.", updatedAt: plusMinutes(10) },
		);
		const critiqued = recordAttemptCritique(task, started, {
			critique: makeSampleImoCritique(),
			submittedAt: plusMinutes(25),
		});
		const finalized = recordAttemptPostmortem(task, critiqued, {
			errorTags: ["conceptual_gap", "case_analysis_omission"],
			reflection: "Need cleaner handling of equality conditions.",
			keyGapSummary: "Forgetting to verify when equality holds in symmetric bounds.",
			finalize: true,
			updatedAt: plusMinutes(30),
		});

		const context = buildAttemptHandoffContext({
			task: toPublicTaskView(task, [finalized]),
			attempt: finalized,
			syllabi,
			readinessSummary: {
				label: "Drop to T2 / Teach",
				rationale: "2 of the last 2 blind solo runs missed or relied on H3-H4.",
			},
		});

		const teachDraft = buildTeachHandoffDraft(context);
		assert.equal(teachDraft.mode, "teach");
		assert.match(teachDraft.text, /Inequalities/);
		assert.match(teachDraft.text, /Cyclic Sum Inequality/);
		assert.match(teachDraft.text, /5 \/ 7/);
		assert.match(teachDraft.text, /Conceptual foundation gap/);
		assert.match(teachDraft.text, /Case analysis \/ boundary omission/);
		assert.match(teachDraft.text, /Forgetting to verify when equality holds/);
		assert.match(teachDraft.text, /Do not spoil/i);
		assert.equal(teachDraft.text.includes("SECRET_OFFICIAL_SOLUTION_DO_NOT_LEAK"), false);
		assert.equal(teachDraft.text.includes("SECRET_MARKING_SCHEME_DO_NOT_LEAK"), false);

		const practiceDraft = buildPracticeHandoffDraft(context);
		assert.equal(practiceDraft.mode, "practice");
		assert.match(practiceDraft.text, /Inequalities/);
		assert.match(practiceDraft.text, /2–3 short, targeted retrieval or technique drills/);
		assert.match(practiceDraft.text, /Case analysis \/ boundary omission/);
		assert.equal(practiceDraft.text.includes("SECRET_OFFICIAL_SOLUTION_DO_NOT_LEAK"), false);
		assert.equal(practiceDraft.text.includes("SECRET_MARKING_SCHEME_DO_NOT_LEAK"), false);

		const cleared = recordAttemptPostmortem(task, finalized, {
			errorTags: [], updatedAt: plusMinutes(31),
		});
		const editedContext = buildAttemptHandoffContext({ task, attempt: cleared, syllabi });
		assert.deepEqual(editedContext.errorTags, [], "Clearing all suggested tags must also clear them from drafts");
	});
});
