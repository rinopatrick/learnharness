import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GraphSnapshot } from "learnharness-plugin-api";
import { defaultSettings } from "../src/domain.ts";
import { parsePlacementCoachJson } from "../src/placement-coach.ts";
import {
	EMPTY_PLACEMENT_BRACKET,
	PLACEMENT_MAX_CHECKS,
	PLACEMENT_MIN_CHECKS,
	applyCheckToBracket,
	applyScoredAnswer,
	buildPlacementGraphContext,
	buildPlacementSummary,
	buildPlacementTeachDraft,
	cancelAwaitingRun,
	collectFoundationalGaps,
	computePlacementDisplayByTrack,
	createAwaitingRun,
	derivePlacedTier,
	emptyPlacementStoreValue,
	formatPlacementCell,
	isBracketClosed,
	isValidPlacementStoreValue,
	nextProbeTier,
	pickRecommendedTask,
	reconcilePlacementStore,
	shouldCompleteRun,
	toPublicOpenCheck,
	toPublicPlacementRun,
	toPublicScoredCheck,
	upsertBranchPlacement,
	type AwaitingPlacementRun,
	type BranchPlacement,
	type PlacementStoreValue,
	type StoredPlacementCheck,
} from "../src/placement.ts";
import { createSeedSyllabi } from "../src/seed-syllabus.ts";
import type { PublicTaskView } from "../src/tasks.ts";

const NOW = "2026-12-23T08:00:00.000Z";
const SYLLABI = createSeedSyllabi(defaultSettings().tierSoloMinutes);

function makeCheck(overrides: Partial<StoredPlacementCheck> & Pick<StoredPlacementCheck, "id" | "index" | "probeTier">): StoredPlacementCheck {
	return {
		skillFocus: "factor theorem",
		prompt: "State the factor theorem.",
		scoringKey: {
			expectedPoints: ["HIDDEN_PLACEMENT_SCORING_KEY"],
			passRule: "Must name the factor theorem.",
		},
		graphPropositionIds: ["n_vieta"],
		authoredAt: NOW,
		answer: null,
		outcome: null,
		feedback: null,
		scoredAt: null,
		...overrides,
	};
}

function makeTask(overrides: Partial<PublicTaskView> & Pick<PublicTaskView, "id" | "tier" | "syllabusNodeIds">): PublicTaskView {
	return {
		trackId: "IMO",
		title: overrides.id,
		statement: "Statement",
		subparts: [],
		diagrams: [],
		sourceKind: "ai_generated",
		provenance: "ai_generated",
		originFormat: "ai_generated",
		soloMinutes: 20,
		spoilerLock: { state: "none" },
		solutionViewedAt: null,
		nextAttemptProvenance: "blind_solo",
		status: "untried",
		attemptCount: 0,
		blindSoloAttemptCount: 0,
		reAttemptCount: 0,
		createdAt: NOW,
		updatedAt: NOW,
		...overrides,
	};
}

describe("Diagnostic Placement domain", () => {
	test("starts every run at T1 and jumps +2 after a pass with no ceiling", () => {
		assert.equal(nextProbeTier(EMPTY_PLACEMENT_BRACKET, 0), "T1");

		const afterT1 = applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "pass");
		assert.equal(afterT1.highestPassed, "T1");
		assert.equal(afterT1.lowestFailed, null);
		assert.deepEqual(afterT1.probed, ["T1"]);
		assert.equal(nextProbeTier(afterT1, 1), "T3");

		const afterT3 = applyCheckToBracket(afterT1, "T3", "pass");
		assert.equal(nextProbeTier(afterT3, 2), "T5");
		assert.equal(isBracketClosed(afterT3), false);
	});

	test("binary-searches the open interval after a fail and stays on T1 until a T1 pass", () => {
		const failedT1 = applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "fail");
		assert.equal(failedT1.highestPassed, null);
		assert.equal(failedT1.lowestFailed, "T1");
		assert.equal(nextProbeTier(failedT1, 1), "T1");

		const passedT1 = applyCheckToBracket(failedT1, "T1", "pass");
		assert.equal(passedT1.highestPassed, "T1");
		assert.equal(passedT1.lowestFailed, null);
		assert.equal(nextProbeTier(passedT1, 2), "T3");

		const failedT3 = applyCheckToBracket(applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "pass"), "T3", "fail");
		assert.equal(failedT3.highestPassed, "T1");
		assert.equal(failedT3.lowestFailed, "T3");
		assert.equal(nextProbeTier(failedT3, 2), "T2");
	});

	test("closes the bracket on adjacent pass/fail or a T5 pass, and places the highest passed Tier", () => {
		const closedT2 = applyCheckToBracket(
			applyCheckToBracket(applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "pass"), "T3", "fail"),
			"T2",
			"pass",
		);
		assert.equal(isBracketClosed(closedT2), true);
		assert.equal(derivePlacedTier(closedT2), "T2");
		assert.equal(shouldCompleteRun(3, closedT2), true);
		assert.equal(shouldCompleteRun(2, closedT2), false);

		const allPassed = applyCheckToBracket(
			applyCheckToBracket(applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "pass"), "T3", "pass"),
			"T5",
			"pass",
		);
		assert.equal(isBracketClosed(allPassed), true);
		assert.equal(derivePlacedTier(allPassed), "T5");
		assert.equal(shouldCompleteRun(3, allPassed), true);

		const neverPassed = applyCheckToBracket(
			applyCheckToBracket(applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "fail"), "T1", "fail"),
			"T1",
			"fail",
		);
		assert.equal(derivePlacedTier(neverPassed), "T1");
		assert.equal(shouldCompleteRun(3, neverPassed), true);
		assert.equal(shouldCompleteRun(5, applyCheckToBracket(EMPTY_PLACEMENT_BRACKET, "T1", "pass")), true);
		assert.equal(PLACEMENT_MIN_CHECKS, 3);
		assert.equal(PLACEMENT_MAX_CHECKS, 5);
	});

	test("keeps scoring keys off public check views", () => {
		const stored = makeCheck({ id: "check-1", index: 1, probeTier: "T1" });
		const open = toPublicOpenCheck(stored, 0);
		assert.equal(open.prompt, stored.prompt);
		assert.equal(open.probeTier, "T1");
		assert.equal("scoringKey" in open, false);
		assert.equal(JSON.stringify(open).includes("HIDDEN_PLACEMENT_SCORING_KEY"), false);

		const scored = toPublicScoredCheck({
			...stored,
			answer: "If p(a)=0 then (x-a) divides p(x).",
			outcome: "pass",
			feedback: "Correct.",
			scoredAt: NOW,
		});
		assert.equal(scored.outcome, "pass");
		assert.equal("scoringKey" in scored, false);
		assert.equal(JSON.stringify(scored).includes("HIDDEN_PLACEMENT_SCORING_KEY"), false);
	});

	test("validates the lazy placement store and drops orphan branch records on reconcile", () => {
		const empty = emptyPlacementStoreValue();
		assert.equal(isValidPlacementStoreValue(empty), true);
		assert.equal(isValidPlacementStoreValue({ placements: {}, activeRuns: {} }), false);

		const placement: BranchPlacement = {
			trackId: "IMO",
			branchNodeId: "imo-alg",
			tier: "T2",
			runId: "run-alg",
			placedAt: NOW,
			checkCount: 3,
			foundationalGaps: [],
		};
		const withPlacement = upsertBranchPlacement(empty, placement);
		assert.equal(withPlacement.placements.IMO["imo-alg"]?.tier, "T2");
		assert.equal(isValidPlacementStoreValue(withPlacement), true);

		const orphaned: PlacementStoreValue = {
			...withPlacement,
			placements: {
				...withPlacement.placements,
				IMO: {
					...withPlacement.placements.IMO,
					"deleted-node": { ...placement, branchNodeId: "deleted-node" },
				},
			},
		};
		const reconciled = reconcilePlacementStore(orphaned, SYLLABI);
		assert.equal(reconciled.placements.IMO["imo-alg"]?.tier, "T2");
		assert.equal(reconciled.placements.IMO["deleted-node"], undefined);
	});

	test("upserts one branch without wiping sibling placements", () => {
		const first = upsertBranchPlacement(emptyPlacementStoreValue(), {
			trackId: "IMO",
			branchNodeId: "imo-alg",
			tier: "T2",
			runId: "run-alg",
			placedAt: NOW,
			checkCount: 3,
			foundationalGaps: [],
		});
		const second = upsertBranchPlacement(first, {
			trackId: "IMO",
			branchNodeId: "imo-comb",
			tier: "T3",
			runId: "run-comb",
			placedAt: NOW,
			checkCount: 4,
			foundationalGaps: [],
		});
		const rerun = upsertBranchPlacement(second, {
			trackId: "IMO",
			branchNodeId: "imo-alg",
			tier: "T4",
			runId: "run-alg-2",
			placedAt: NOW,
			checkCount: 4,
			foundationalGaps: [],
		});
		assert.equal(rerun.placements.IMO["imo-alg"]?.tier, "T4");
		assert.equal(rerun.placements.IMO["imo-comb"]?.tier, "T3");
	});

	test("projects own placement onto a node and inherits the nearest placed ancestor", () => {
		const display = computePlacementDisplayByTrack(SYLLABI, {
			...emptyPlacementStoreValue().placements,
			IMO: {
				"imo-alg": {
					trackId: "IMO",
					branchNodeId: "imo-alg",
					tier: "T3",
					runId: "run-alg",
					placedAt: NOW,
					checkCount: 3,
					foundationalGaps: [],
				},
			},
		});
		assert.deepEqual(display.IMO["imo-alg"], {
			nodeId: "imo-alg",
			kind: "own",
			tier: "T3",
			sourceBranchNodeId: "imo-alg",
		});
		assert.equal(display.IMO["imo-alg-ineq"]?.kind, "inherited");
		assert.equal(display.IMO["imo-alg-ineq"]?.tier, "T3");
		assert.equal(display.IMO["imo-alg-ineq"]?.sourceBranchNodeId, "imo-alg");
		assert.equal(display.IMO["imo-comb"]?.kind, "none");
		assert.equal(formatPlacementCell(display.IMO["imo-alg"]), "T3");
		assert.equal(formatPlacementCell(display.IMO["imo-alg-ineq"]), "T3 ↑");
		assert.equal(formatPlacementCell(display.IMO["imo-comb"]), "—");
	});

	test("picks an untried T1/T2 Task in the branch subtree and otherwise asks to import", () => {
		const tasks = [
			makeTask({ id: "t3-alg", tier: "T3", syllabusNodeIds: ["imo-alg"], sourceKind: "curated_external", provenance: "official", originFormat: "manual" }),
			makeTask({ id: "t2-comb", tier: "T2", syllabusNodeIds: ["imo-comb"] }),
			makeTask({ id: "t1-ineq", tier: "T1", syllabusNodeIds: ["imo-alg-ineq"] }),
			makeTask({ id: "t2-poly", tier: "T2", syllabusNodeIds: ["imo-alg-poly"] }),
		];
		assert.deepEqual(
			pickRecommendedTask({
				tasks,
				syllabi: SYLLABI,
				trackId: "IMO",
				branchNodeId: "imo-alg",
				placedTier: "T2",
			}),
			{ kind: "launch", taskId: "t2-poly", taskTier: "T2", title: "t2-poly" },
		);
		assert.deepEqual(
			pickRecommendedTask({
				tasks,
				syllabi: SYLLABI,
				trackId: "IMO",
				branchNodeId: "imo-alg",
				placedTier: "T1",
			}),
			{ kind: "launch", taskId: "t1-ineq", taskTier: "T1", title: "t1-ineq" },
		);
		assert.deepEqual(
			pickRecommendedTask({
				tasks: [tasks[0]!, tasks[1]!],
				syllabi: SYLLABI,
				trackId: "IMO",
				branchNodeId: "imo-alg",
				placedTier: "T4",
			}),
			{ kind: "import", trackId: "IMO", branchNodeId: "imo-alg" },
		);
	});

	test("builds a Teach draft only when foundational gaps exist", () => {
		const failed = makeCheck({
			id: "check-1",
			index: 1,
			probeTier: "T1",
			answer: "I do not know.",
			outcome: "fail",
			feedback: "The factor theorem was missing.",
			scoredAt: NOW,
		});
		const gaps = collectFoundationalGaps([failed]);
		assert.equal(gaps.length, 1);
		assert.equal(gaps[0]?.probeTier, "T1");
		assert.equal(gaps[0]?.skillFocus, "factor theorem");

		const draft = buildPlacementTeachDraft({
			trackId: "IMO",
			branchTitle: "Algebra",
			placedTier: "T1",
			gaps,
		});
		assert.equal(draft?.mode, "teach");
		assert.ok(draft?.text.includes("Algebra"));
		assert.ok(draft?.text.includes("factor theorem"));
		assert.equal(
			buildPlacementTeachDraft({
				trackId: "IMO",
				branchTitle: "Algebra",
				placedTier: "T4",
				gaps: [],
			}),
			null,
		);
	});

	test("matches Knowledge graph propositions onto the branch subtree without exposing a wire dump", () => {
		const graph = {
			nodes: [],
			propositions: [
				{
					id: "n_vieta",
					name: "Vieta's Formulas",
					statement: "Symmetric sums of polynomial roots equal signed coefficient ratios.",
					aliases: ["Vieta formula"],
					createdAt: NOW,
					provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
				},
			],
			edges: [],
			logicalEdges: [],
			impLinks: [],
			chains: [
				{
					id: "arg_alg_1",
					premises: ["n_vieta"],
					conclusion: "n_vieta",
					provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
					createdAt: NOW,
				},
			],
			sessions: {},
			fileSources: {},
			nodeSessions: {},
			clusters: [],
		} as unknown as GraphSnapshot;
		const branch = SYLLABI.IMO[0]!;
		const context = buildPlacementGraphContext(graph, "IMO", branch);
		assert.equal(context.branchNodeId, "imo-alg");
		assert.ok(context.matched.some((entry) => entry.id === "n_vieta" && entry.statement.includes("Symmetric sums")));
		assert.ok(context.matchedChainCount >= 1);
		assert.equal("sessions" in context, false);
	});

	test("completes a run after three closed checks and keeps public views free of scoring keys", () => {
		const first = makeCheck({ id: "c1", index: 1, probeTier: "T1" });
		let run: AwaitingPlacementRun = createAwaitingRun({
			id: "run-1",
			trackId: "IMO",
			branchNodeId: "imo-alg",
			firstCheck: first,
			now: NOW,
		});
		assert.equal(run.status, "awaiting_answer");
		assert.equal(run.openCheck.probeTier, "T1");

		run = applyScoredAnswer({
			run,
			checkId: "c1",
			answer: "pass T1",
			scored: { outcome: "pass", feedback: "T1 held." },
			nextCheck: makeCheck({ id: "c2", index: 2, probeTier: "T3" }),
			now: NOW,
			tasks: [],
			syllabi: SYLLABI,
			branchTitle: "Algebra",
		}) as AwaitingPlacementRun;
		assert.equal(run.status, "awaiting_answer");
		assert.equal(run.openCheck.probeTier, "T3");

		run = applyScoredAnswer({
			run,
			checkId: "c2",
			answer: "fail T3",
			scored: { outcome: "fail", feedback: "T3 missed." },
			nextCheck: makeCheck({ id: "c3", index: 3, probeTier: "T2" }),
			now: NOW,
			tasks: [],
			syllabi: SYLLABI,
			branchTitle: "Algebra",
		}) as AwaitingPlacementRun;

		const completed = applyScoredAnswer({
			run,
			checkId: "c3",
			answer: "pass T2",
			scored: { outcome: "pass", feedback: "T2 held." },
			nextCheck: null,
			now: NOW,
			tasks: [],
			syllabi: SYLLABI,
			branchTitle: "Algebra",
		});
		assert.equal(completed.status, "completed");
		if (completed.status !== "completed") throw new Error("expected completed run");
		assert.equal(completed.placement.tier, "T2");
		assert.equal(completed.placement.checkCount, 3);
		assert.equal(completed.checks.length, 3);

		const summary = buildPlacementSummary({
			placement: completed.placement,
			checks: completed.checks,
			tasks: [],
			syllabi: SYLLABI,
			branchTitle: "Algebra",
		});
		assert.equal(summary.placement.tier, "T2");
		assert.ok(summary.foundationalGaps.length > 0);
		assert.equal(summary.teachDraft?.mode, "teach");
		assert.equal(summary.recommended.kind, "import");

		const publicRun = toPublicPlacementRun(completed, "Algebra", summary);
		assert.equal(JSON.stringify(publicRun).includes("HIDDEN_PLACEMENT_SCORING_KEY"), false);
		assert.equal(publicRun.status, "completed");
	});

	test("recovers coach JSON from a preamble, a fence, and LaTeX backslashes", () => {
		const parsed = parsePlacementCoachJson(
			'Here is the check:\n```json\n{"skillFocus":"roots","prompt":"Use \\(x-a\\)","scoringKey":{"expectedPoints":["vieta"],"passRule":"complete"},"graphPropositionIds":[]}\n```\n',
		) as { prompt: string };
		assert.equal(parsed.prompt, "Use \\(x-a\\)");
	});

	test("cancels an awaiting run without producing a placement", () => {
		const run = createAwaitingRun({
			id: "run-cancel",
			trackId: "IOI",
			branchNodeId: "ioi-dp",
			firstCheck: makeCheck({ id: "c1", index: 1, probeTier: "T1" }),
			now: NOW,
		});
		const cancelled = cancelAwaitingRun(run, NOW);
		assert.equal(cancelled.status, "cancelled");
		assert.equal("placement" in cancelled, false);
	});
});
