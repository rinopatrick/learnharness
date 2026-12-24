import type { GraphSnapshot } from "learnharness-plugin-api";
import { computeGraphCoverageByTrack } from "./coverage.ts";
import {
	TIER_IDS,
	TRACK_IDS,
	collectSyllabusNodeIds,
	findSyllabusNode,
	isPlainObject,
	isTierId,
	isTrackId,
	isValidNodeId,
	type SyllabiByTrack,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { hasExactKeys, isValidIsoTimestamp } from "./media.ts";
import type { HostOpenDraftPayload } from "./postmortem.ts";
import type { PublicTaskView } from "./tasks.ts";

export const PLACEMENT_MIN_CHECKS = 3 as const;
export const PLACEMENT_MAX_CHECKS = 5 as const;
export const PLACEMENT_STORE_NAME = "placement" as const;

export const PLACEMENT_CHECK_OUTCOMES = ["pass", "fail"] as const;
export type PlacementCheckOutcome = (typeof PLACEMENT_CHECK_OUTCOMES)[number];

export const PLACEMENT_RUN_STATUSES = ["awaiting_answer", "completed", "cancelled"] as const;
export type PlacementRunStatus = (typeof PLACEMENT_RUN_STATUSES)[number];

export type BranchNodeId = string;
export type PlacementCheckId = string;
export type PlacementRunId = string;

const CHECK_INDEXES = [1, 2, 3, 4, 5] as const;
export type PlacementCheckIndex = (typeof CHECK_INDEXES)[number];

const MAX_SKILL_FOCUS_LENGTH = 240;
const MAX_PROMPT_LENGTH = 8_000;
const MAX_ANSWER_LENGTH = 16_000;
const MAX_FEEDBACK_LENGTH = 4_000;
const MAX_PASS_RULE_LENGTH = 2_000;
const MAX_EXPECTED_POINTS = 12;
const MAX_EXPECTED_POINT_LENGTH = 400;
const MAX_GRAPH_PROPOSITION_IDS = 6;
const MAX_FOUNDATIONAL_GAPS = 5;
const MAX_EVIDENCE_LENGTH = 2_000;
const PLACEMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/;

export interface PlacementGraphProposition {
	readonly id: string;
	readonly name: string;
	readonly statement: string;
}

export interface PlacementGraphContext {
	readonly branchNodeId: BranchNodeId;
	readonly matched: readonly PlacementGraphProposition[];
	readonly matchedChainCount: number;
}

export interface PlacementBracket {
	readonly highestPassed: TierId | null;
	readonly lowestFailed: TierId | null;
	readonly probed: readonly TierId[];
}

export const EMPTY_PLACEMENT_BRACKET: PlacementBracket = {
	highestPassed: null,
	lowestFailed: null,
	probed: [],
};

export interface PlacementScoringKey {
	readonly expectedPoints: readonly string[];
	readonly passRule: string;
}

export interface StoredPlacementCheck {
	readonly id: PlacementCheckId;
	readonly index: PlacementCheckIndex;
	readonly probeTier: TierId;
	readonly skillFocus: string;
	readonly prompt: string;
	readonly scoringKey: PlacementScoringKey;
	readonly graphPropositionIds: readonly string[];
	readonly authoredAt: string;
	readonly answer: string | null;
	readonly outcome: PlacementCheckOutcome | null;
	readonly feedback: string | null;
	readonly scoredAt: string | null;
}

export interface PublicOpenPlacementCheck {
	readonly id: PlacementCheckId;
	readonly index: PlacementCheckIndex;
	readonly probeTier: TierId;
	readonly prompt: string;
	readonly checksCompleted: number;
	readonly minChecks: typeof PLACEMENT_MIN_CHECKS;
	readonly maxChecks: typeof PLACEMENT_MAX_CHECKS;
}

export interface PublicScoredPlacementCheck {
	readonly id: PlacementCheckId;
	readonly index: PlacementCheckIndex;
	readonly probeTier: TierId;
	readonly prompt: string;
	readonly outcome: PlacementCheckOutcome;
	readonly feedback: string;
}

export interface FoundationalGap {
	readonly skillFocus: string;
	readonly probeTier: TierId;
	readonly evidence: string;
}

export interface BranchPlacement {
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly tier: TierId;
	readonly runId: PlacementRunId;
	readonly placedAt: string;
	readonly checkCount: 3 | 4 | 5;
	readonly foundationalGaps: readonly FoundationalGap[];
}

export type RecommendedTaskLaunch =
	| {
			readonly kind: "launch";
			readonly taskId: string;
			readonly taskTier: "T1" | "T2";
			readonly title: string;
	  }
	| {
			readonly kind: "import";
			readonly trackId: TrackId;
			readonly branchNodeId: BranchNodeId;
	  };

export interface PlacementSummary {
	readonly placement: BranchPlacement;
	readonly scoredChecks: readonly PublicScoredPlacementCheck[];
	readonly foundationalGaps: readonly FoundationalGap[];
	readonly teachDraft: HostOpenDraftPayload | null;
	readonly recommended: RecommendedTaskLaunch;
}

interface PlacementRunBase {
	readonly id: PlacementRunId;
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly startedAt: string;
	readonly updatedAt: string;
	readonly bracket: PlacementBracket;
	readonly checks: readonly StoredPlacementCheck[];
}

export interface AwaitingPlacementRun extends PlacementRunBase {
	readonly status: "awaiting_answer";
	readonly openCheck: StoredPlacementCheck;
}

export interface CompletedPlacementRun extends PlacementRunBase {
	readonly status: "completed";
	readonly completedAt: string;
	readonly placement: BranchPlacement;
}

export interface CancelledPlacementRun extends PlacementRunBase {
	readonly status: "cancelled";
	readonly cancelledAt: string;
}

export type StoredPlacementRun = AwaitingPlacementRun | CompletedPlacementRun | CancelledPlacementRun;

export interface PublicAwaitingPlacementRun {
	readonly id: PlacementRunId;
	readonly status: "awaiting_answer";
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly branchTitle: string;
	readonly openCheck: PublicOpenPlacementCheck;
	readonly scoredChecks: readonly PublicScoredPlacementCheck[];
}

export interface PublicCompletedPlacementRun {
	readonly id: PlacementRunId;
	readonly status: "completed";
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly branchTitle: string;
	readonly placement: BranchPlacement;
	readonly summary: PlacementSummary;
}

export type PublicPlacementRun = PublicAwaitingPlacementRun | PublicCompletedPlacementRun;

export type PlacementsByTrack = Record<TrackId, Record<BranchNodeId, BranchPlacement>>;
export type ActivePlacementRunsByTrack = Partial<Record<TrackId, AwaitingPlacementRun>>;

export interface PlacementStoreValue {
	readonly placements: PlacementsByTrack;
	readonly activeRuns: ActivePlacementRunsByTrack;
}

export type PlacementDisplayKind = "own" | "inherited" | "none";

export interface NodePlacementDisplay {
	readonly nodeId: BranchNodeId;
	readonly kind: PlacementDisplayKind;
	readonly tier: TierId | null;
	readonly sourceBranchNodeId: BranchNodeId | null;
}

export type TrackPlacementDisplayMap = Record<BranchNodeId, NodePlacementDisplay>;
export type PlacementDisplayByTrack = Record<TrackId, TrackPlacementDisplayMap>;

export interface AuthoredPlacementCheck {
	readonly skillFocus: string;
	readonly prompt: string;
	readonly scoringKey: PlacementScoringKey;
	readonly graphPropositionIds: readonly string[];
}

export interface ScoredPlacementAnswer {
	readonly outcome: PlacementCheckOutcome;
	readonly feedback: string;
}

function tierIndex(tier: TierId): number {
	return TIER_IDS.indexOf(tier);
}

function isPlacementId(value: unknown): value is string {
	return typeof value === "string" && PLACEMENT_ID_PATTERN.test(value);
}

function isCheckIndex(value: unknown): value is PlacementCheckIndex {
	return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

function isCheckCount(value: unknown): value is 3 | 4 | 5 {
	return value === 3 || value === 4 || value === 5;
}

function isOutcome(value: unknown): value is PlacementCheckOutcome {
	return value === "pass" || value === "fail";
}

function isBoundedNonBlank(value: unknown, maxLength: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function emptyPlacementsByTrack(): PlacementsByTrack {
	return {
		IMO: {},
		IPhO: {},
		IOI: {},
		IAIO: {},
	};
}

export function collectBranchNodeIds(branch: SyllabusNode): Set<string> {
	return collectSyllabusNodeIds([branch]);
}

export function buildPlacementGraphContext(
	graph: Pick<GraphSnapshot, "propositions" | "chains">,
	trackId: TrackId,
	branch: SyllabusNode,
): PlacementGraphContext {
	const syllabi: SyllabiByTrack = {
		IMO: [],
		IPhO: [],
		IOI: [],
		IAIO: [],
	};
	syllabi[trackId] = [branch];
	const coverage = computeGraphCoverageByTrack(syllabi, graph)[trackId][branch.id];
	const byId = new Map(graph.propositions.map((proposition) => [proposition.id, proposition]));
	const matched: PlacementGraphProposition[] = [];
	for (const ref of coverage?.matchedPropositions ?? []) {
		const proposition = byId.get(ref.id);
		if (!proposition) continue;
		matched.push({
			id: proposition.id,
			name: proposition.name,
			statement: proposition.statement,
		});
	}
	return {
		branchNodeId: branch.id,
		matched,
		matchedChainCount: coverage?.subtreeChainCount ?? 0,
	};
}

export function applyCheckToBracket(
	bracket: PlacementBracket,
	probeTier: TierId,
	outcome: PlacementCheckOutcome,
): PlacementBracket {
	const probed = bracket.probed.includes(probeTier) ? [...bracket.probed] : [...bracket.probed, probeTier];
	if (outcome === "pass") {
		const highestPassed =
			bracket.highestPassed === null || tierIndex(probeTier) > tierIndex(bracket.highestPassed)
				? probeTier
				: bracket.highestPassed;
		const lowestFailed =
			bracket.lowestFailed !== null && tierIndex(probeTier) >= tierIndex(bracket.lowestFailed)
				? null
				: bracket.lowestFailed;
		return { highestPassed, lowestFailed, probed };
	}
	const lowestFailed =
		bracket.lowestFailed === null || tierIndex(probeTier) < tierIndex(bracket.lowestFailed)
			? probeTier
			: bracket.lowestFailed;
	const highestPassed =
		bracket.highestPassed !== null && tierIndex(probeTier) <= tierIndex(bracket.highestPassed)
			? null
			: bracket.highestPassed;
	return { highestPassed, lowestFailed, probed };
}

export function nextProbeTier(bracket: PlacementBracket, checksCompleted: number): TierId {
	if (checksCompleted <= 0) return "T1";
	if (bracket.highestPassed === null) return "T1";
	if (bracket.lowestFailed === null) {
		const jumped = Math.min(tierIndex(bracket.highestPassed) + 2, TIER_IDS.length - 1);
		return TIER_IDS[jumped] ?? "T5";
	}
	const low = tierIndex(bracket.highestPassed);
	const high = tierIndex(bracket.lowestFailed);
	if (high - low <= 1) return bracket.highestPassed;
	const mid = Math.floor((low + high) / 2);
	return TIER_IDS[mid] ?? bracket.highestPassed;
}

export function isBracketClosed(bracket: PlacementBracket): boolean {
	if (bracket.highestPassed === "T5") return true;
	if (bracket.highestPassed !== null && bracket.lowestFailed !== null) {
		return tierIndex(bracket.lowestFailed) - tierIndex(bracket.highestPassed) <= 1;
	}
	return false;
}

export function shouldCompleteRun(checksCompleted: number, bracket: PlacementBracket): boolean {
	if (checksCompleted < PLACEMENT_MIN_CHECKS) return false;
	if (checksCompleted >= PLACEMENT_MAX_CHECKS) return true;
	if (isBracketClosed(bracket)) return true;
	return bracket.highestPassed === null && bracket.lowestFailed === "T1";
}

export function derivePlacedTier(bracket: PlacementBracket): TierId {
	return bracket.highestPassed ?? "T1";
}

export function toPublicOpenCheck(
	check: StoredPlacementCheck,
	checksCompleted: number,
): PublicOpenPlacementCheck {
	return {
		id: check.id,
		index: check.index,
		probeTier: check.probeTier,
		prompt: check.prompt,
		checksCompleted,
		minChecks: PLACEMENT_MIN_CHECKS,
		maxChecks: PLACEMENT_MAX_CHECKS,
	};
}

export function toPublicScoredCheck(check: StoredPlacementCheck): PublicScoredPlacementCheck {
	if (check.outcome === null || check.feedback === null) {
		throw new Error(`Placement check "${check.id}" is not scored.`);
	}
	return {
		id: check.id,
		index: check.index,
		probeTier: check.probeTier,
		prompt: check.prompt,
		outcome: check.outcome,
		feedback: check.feedback,
	};
}

function scoredChecksOf(checks: readonly StoredPlacementCheck[]): PublicScoredPlacementCheck[] {
	return checks.filter((check) => check.outcome !== null).map((check) => toPublicScoredCheck(check));
}

export function pickRecommendedTask(input: {
	readonly tasks: readonly PublicTaskView[];
	readonly syllabi: SyllabiByTrack;
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly placedTier: TierId;
}): RecommendedTaskLaunch {
	const branch = findSyllabusNode(input.syllabi[input.trackId], input.branchNodeId);
	if (!branch) {
		return { kind: "import", trackId: input.trackId, branchNodeId: input.branchNodeId };
	}
	const subtree = collectBranchNodeIds(branch);
	const preferred: Array<"T1" | "T2"> =
		input.placedTier === "T1" ? ["T1", "T2"] : input.placedTier === "T2" ? ["T2", "T1"] : ["T2", "T1"];
	const candidates = input.tasks.filter((task) => {
		if (task.trackId !== input.trackId) return false;
		if (task.tier !== "T1" && task.tier !== "T2") return false;
		if (task.status !== "untried" && task.status !== "in_progress") return false;
		return task.syllabusNodeIds.some((nodeId) => subtree.has(nodeId));
	});
	for (const status of ["untried", "in_progress"] as const) {
		for (const tier of preferred) {
			const match = candidates.find((task) => task.status === status && task.tier === tier);
			if (match && (match.tier === "T1" || match.tier === "T2")) {
				return {
					kind: "launch",
					taskId: match.id,
					taskTier: match.tier,
					title: match.title,
				};
			}
		}
	}
	return { kind: "import", trackId: input.trackId, branchNodeId: input.branchNodeId };
}

export function collectFoundationalGaps(checks: readonly StoredPlacementCheck[]): FoundationalGap[] {
	const gaps: FoundationalGap[] = [];
	for (const check of checks) {
		if (check.outcome !== "fail") continue;
		gaps.push({
			skillFocus: check.skillFocus,
			probeTier: check.probeTier,
			evidence: check.feedback ?? check.answer ?? "The check was not passed.",
		});
		if (gaps.length >= MAX_FOUNDATIONAL_GAPS) break;
	}
	return gaps;
}

export function buildPlacementTeachDraft(input: {
	readonly trackId: TrackId;
	readonly branchTitle: string;
	readonly placedTier: TierId;
	readonly gaps: readonly FoundationalGap[];
}): HostOpenDraftPayload | null {
	if (input.gaps.length === 0) return null;
	const gapLines = input.gaps.map(
		(gap) => `- ${gap.skillFocus} (${gap.probeTier}): ${gap.evidence}`,
	);
	const text = [
		`I want a Teach session to rebuild the foundational gaps identified by Diagnostic Placement on ${input.trackId} · ${input.branchTitle}.`,
		"",
		`Calibrated starting Tier: ${input.placedTier}.`,
		"",
		"Foundational gaps:",
		...gapLines,
		"",
		"Please walk me through the core definitions, key lemmas or principles, and intuition behind these gaps step by step, checking my understanding with quick sanity checks along the way.",
	].join("\n");
	return { mode: "teach", text };
}

export function buildPlacementSummary(input: {
	readonly placement: BranchPlacement;
	readonly checks: readonly StoredPlacementCheck[];
	readonly tasks: readonly PublicTaskView[];
	readonly syllabi: SyllabiByTrack;
	readonly branchTitle: string;
}): PlacementSummary {
	const foundationalGaps = input.placement.foundationalGaps;
	return {
		placement: input.placement,
		scoredChecks: scoredChecksOf(input.checks),
		foundationalGaps,
		teachDraft: buildPlacementTeachDraft({
			trackId: input.placement.trackId,
			branchTitle: input.branchTitle,
			placedTier: input.placement.tier,
			gaps: foundationalGaps,
		}),
		recommended: pickRecommendedTask({
			tasks: input.tasks,
			syllabi: input.syllabi,
			trackId: input.placement.trackId,
			branchNodeId: input.placement.branchNodeId,
			placedTier: input.placement.tier,
		}),
	};
}

export function toPublicPlacementRun(
	run: AwaitingPlacementRun | CompletedPlacementRun,
	branchTitle: string,
	summary?: PlacementSummary,
): PublicPlacementRun {
	if (run.status === "awaiting_answer") {
		const checksCompleted = run.checks.filter((check) => check.outcome !== null).length;
		return {
			id: run.id,
			status: "awaiting_answer",
			trackId: run.trackId,
			branchNodeId: run.branchNodeId,
			branchTitle,
			openCheck: toPublicOpenCheck(run.openCheck, checksCompleted),
			scoredChecks: scoredChecksOf(run.checks),
		};
	}
	if (!summary) {
		throw new Error(`Completed placement run "${run.id}" requires a summary.`);
	}
	return {
		id: run.id,
		status: "completed",
		trackId: run.trackId,
		branchNodeId: run.branchNodeId,
		branchTitle,
		placement: run.placement,
		summary,
	};
}

export function emptyPlacementStoreValue(): PlacementStoreValue {
	return {
		placements: emptyPlacementsByTrack(),
		activeRuns: {},
	};
}

function isValidScoringKey(value: unknown): value is PlacementScoringKey {
	if (!isPlainObject(value) || !hasExactKeys(value, ["expectedPoints", "passRule"])) return false;
	if (!Array.isArray(value.expectedPoints) || value.expectedPoints.length === 0) return false;
	if (value.expectedPoints.length > MAX_EXPECTED_POINTS) return false;
	if (!value.expectedPoints.every((point) => isBoundedNonBlank(point, MAX_EXPECTED_POINT_LENGTH))) {
		return false;
	}
	return isBoundedNonBlank(value.passRule, MAX_PASS_RULE_LENGTH);
}

function isValidStoredCheck(value: unknown): value is StoredPlacementCheck {
	if (
		!isPlainObject(value) ||
		!hasExactKeys(value, [
			"id",
			"index",
			"probeTier",
			"skillFocus",
			"prompt",
			"scoringKey",
			"graphPropositionIds",
			"authoredAt",
			"answer",
			"outcome",
			"feedback",
			"scoredAt",
		])
	) {
		return false;
	}
	if (!isPlacementId(value.id) || !isCheckIndex(value.index) || !isTierId(value.probeTier)) return false;
	if (!isBoundedNonBlank(value.skillFocus, MAX_SKILL_FOCUS_LENGTH)) return false;
	if (!isBoundedNonBlank(value.prompt, MAX_PROMPT_LENGTH)) return false;
	if (!isValidScoringKey(value.scoringKey)) return false;
	if (!Array.isArray(value.graphPropositionIds) || value.graphPropositionIds.length > MAX_GRAPH_PROPOSITION_IDS) {
		return false;
	}
	if (!value.graphPropositionIds.every((id) => typeof id === "string" && id.trim().length > 0)) return false;
	if (!isValidIsoTimestamp(value.authoredAt)) return false;
	const scored = value.outcome !== null;
	if (scored) {
		if (!isOutcome(value.outcome)) return false;
		if (typeof value.answer !== "string" || value.answer.length > MAX_ANSWER_LENGTH) return false;
		if (!isBoundedNonBlank(value.feedback, MAX_FEEDBACK_LENGTH)) return false;
		if (!isValidIsoTimestamp(value.scoredAt)) return false;
	} else if (value.answer !== null || value.feedback !== null || value.scoredAt !== null) {
		return false;
	}
	return true;
}

function isValidBracket(value: unknown): value is PlacementBracket {
	if (!isPlainObject(value) || !hasExactKeys(value, ["highestPassed", "lowestFailed", "probed"])) {
		return false;
	}
	if (value.highestPassed !== null && !isTierId(value.highestPassed)) return false;
	if (value.lowestFailed !== null && !isTierId(value.lowestFailed)) return false;
	if (!Array.isArray(value.probed) || !value.probed.every((tier) => isTierId(tier))) return false;
	return true;
}

function isValidFoundationalGap(value: unknown): value is FoundationalGap {
	if (!isPlainObject(value) || !hasExactKeys(value, ["skillFocus", "probeTier", "evidence"])) return false;
	return (
		isBoundedNonBlank(value.skillFocus, MAX_SKILL_FOCUS_LENGTH) &&
		isTierId(value.probeTier) &&
		isBoundedNonBlank(value.evidence, MAX_EVIDENCE_LENGTH)
	);
}

function isValidBranchPlacement(value: unknown): value is BranchPlacement {
	if (
		!isPlainObject(value) ||
		!hasExactKeys(value, [
			"trackId",
			"branchNodeId",
			"tier",
			"runId",
			"placedAt",
			"checkCount",
			"foundationalGaps",
		])
	) {
		return false;
	}
	if (!isTrackId(value.trackId) || !isValidNodeId(value.branchNodeId) || !isTierId(value.tier)) return false;
	if (!isPlacementId(value.runId) || !isValidIsoTimestamp(value.placedAt) || !isCheckCount(value.checkCount)) {
		return false;
	}
	if (!Array.isArray(value.foundationalGaps) || value.foundationalGaps.length > MAX_FOUNDATIONAL_GAPS) {
		return false;
	}
	return value.foundationalGaps.every((gap) => isValidFoundationalGap(gap));
}

function isValidAwaitingRun(value: unknown): value is AwaitingPlacementRun {
	if (
		!isPlainObject(value) ||
		!hasExactKeys(value, [
			"id",
			"trackId",
			"branchNodeId",
			"startedAt",
			"updatedAt",
			"bracket",
			"checks",
			"status",
			"openCheck",
		])
	) {
		return false;
	}
	if (value.status !== "awaiting_answer") return false;
	if (!isPlacementId(value.id) || !isTrackId(value.trackId) || !isValidNodeId(value.branchNodeId)) return false;
	if (!isValidIsoTimestamp(value.startedAt) || !isValidIsoTimestamp(value.updatedAt)) return false;
	if (!isValidBracket(value.bracket) || !Array.isArray(value.checks) || value.checks.length === 0) return false;
	if (value.checks.length > PLACEMENT_MAX_CHECKS) return false;
	if (!value.checks.every((check) => isValidStoredCheck(check))) return false;
	if (!isValidStoredCheck(value.openCheck) || value.openCheck.outcome !== null) return false;
	const last = value.checks[value.checks.length - 1];
	return Boolean(last && last.id === value.openCheck.id);
}

export function isValidPlacementStoreValue(value: unknown): value is PlacementStoreValue {
	if (!isPlainObject(value) || !hasExactKeys(value, ["placements", "activeRuns"])) return false;
	if (!isPlainObject(value.placements) || !hasExactKeys(value.placements, TRACK_IDS)) return false;
	if (!isPlainObject(value.activeRuns)) return false;
	for (const trackId of TRACK_IDS) {
		const trackPlacements = value.placements[trackId];
		if (!isPlainObject(trackPlacements)) return false;
		for (const [nodeId, placement] of Object.entries(trackPlacements)) {
			if (!isValidNodeId(nodeId) || !isValidBranchPlacement(placement)) return false;
			if (placement.trackId !== trackId || placement.branchNodeId !== nodeId) return false;
		}
	}
	for (const [trackId, run] of Object.entries(value.activeRuns)) {
		if (!isTrackId(trackId) || !isValidAwaitingRun(run) || run.trackId !== trackId) return false;
	}
	return true;
}

export function reconcilePlacementStore(
	value: PlacementStoreValue,
	syllabi: SyllabiByTrack,
): PlacementStoreValue {
	const placements = emptyPlacementsByTrack();
	const activeRuns: ActivePlacementRunsByTrack = {};
	for (const trackId of TRACK_IDS) {
		const liveIds = collectSyllabusNodeIds(syllabi[trackId]);
		for (const [nodeId, placement] of Object.entries(value.placements[trackId])) {
			if (liveIds.has(nodeId)) {
				placements[trackId][nodeId] = placement;
			}
		}
		const active = value.activeRuns[trackId];
		if (active && liveIds.has(active.branchNodeId)) {
			activeRuns[trackId] = active;
		}
	}
	return { placements, activeRuns };
}

export function upsertBranchPlacement(
	value: PlacementStoreValue,
	placement: BranchPlacement,
): PlacementStoreValue {
	return {
		placements: {
			...value.placements,
			[placement.trackId]: {
				...value.placements[placement.trackId],
				[placement.branchNodeId]: placement,
			},
		},
		activeRuns: { ...value.activeRuns },
	};
}

function displayForNode(
	node: SyllabusNode,
	trackPlacements: Record<BranchNodeId, BranchPlacement>,
	inherited: NodePlacementDisplay | null,
	output: TrackPlacementDisplayMap,
): void {
	const own = trackPlacements[node.id];
	const current: NodePlacementDisplay = own
		? {
				nodeId: node.id,
				kind: "own",
				tier: own.tier,
				sourceBranchNodeId: node.id,
			}
		: inherited
			? {
					nodeId: node.id,
					kind: "inherited",
					tier: inherited.tier,
					sourceBranchNodeId: inherited.sourceBranchNodeId,
				}
			: {
					nodeId: node.id,
					kind: "none",
					tier: null,
					sourceBranchNodeId: null,
				};
	output[node.id] = current;
	const nextInherited = current.kind === "none" ? inherited : current;
	for (const child of node.children) {
		displayForNode(child, trackPlacements, nextInherited, output);
	}
}

export function computePlacementDisplayByTrack(
	syllabi: SyllabiByTrack,
	placements: PlacementsByTrack,
): PlacementDisplayByTrack {
	const result = {} as PlacementDisplayByTrack;
	for (const trackId of TRACK_IDS) {
		const trackDisplay: TrackPlacementDisplayMap = {};
		for (const root of syllabi[trackId]) {
			displayForNode(root, placements[trackId], null, trackDisplay);
		}
		result[trackId] = trackDisplay;
	}
	return result;
}

export function formatPlacementCell(display: NodePlacementDisplay | undefined): string {
	if (!display || display.kind === "none" || display.tier === null) return "—";
	return display.kind === "inherited" ? `${display.tier} ↑` : display.tier;
}

export function createAwaitingRun(input: {
	readonly id: PlacementRunId;
	readonly trackId: TrackId;
	readonly branchNodeId: BranchNodeId;
	readonly firstCheck: StoredPlacementCheck;
	readonly now: string;
}): AwaitingPlacementRun {
	return {
		id: input.id,
		status: "awaiting_answer",
		trackId: input.trackId,
		branchNodeId: input.branchNodeId,
		startedAt: input.now,
		updatedAt: input.now,
		bracket: EMPTY_PLACEMENT_BRACKET,
		checks: [input.firstCheck],
		openCheck: input.firstCheck,
	};
}

function scoreOpenCheck(
	check: StoredPlacementCheck,
	answer: string,
	scored: ScoredPlacementAnswer,
	now: string,
): StoredPlacementCheck {
	return {
		...check,
		answer,
		outcome: scored.outcome,
		feedback: scored.feedback,
		scoredAt: now,
	};
}

export function applyScoredAnswer(input: {
	readonly run: AwaitingPlacementRun;
	readonly checkId: PlacementCheckId;
	readonly answer: string;
	readonly scored: ScoredPlacementAnswer;
	readonly nextCheck: StoredPlacementCheck | null;
	readonly now: string;
	readonly tasks: readonly PublicTaskView[];
	readonly syllabi: SyllabiByTrack;
	readonly branchTitle: string;
}): AwaitingPlacementRun | CompletedPlacementRun {
	const already = input.run.checks.find((check) => check.id === input.checkId);
	if (already && already.outcome !== null) {
		return input.run;
	}
	if (input.run.openCheck.id !== input.checkId) {
		throw new Error(`Placement check "${input.checkId}" is not the open check.`);
	}
	const scoredCheck = scoreOpenCheck(input.run.openCheck, input.answer, input.scored, input.now);
	const checks = input.run.checks.map((check) => (check.id === scoredCheck.id ? scoredCheck : check));
	const bracket = applyCheckToBracket(input.run.bracket, scoredCheck.probeTier, input.scored.outcome);
	if (shouldCompleteRun(checks.length, bracket)) {
		const gaps = collectFoundationalGaps(checks);
		const placement: BranchPlacement = {
			trackId: input.run.trackId,
			branchNodeId: input.run.branchNodeId,
			tier: derivePlacedTier(bracket),
			runId: input.run.id,
			placedAt: input.now,
			checkCount: checks.length as 3 | 4 | 5,
			foundationalGaps: gaps,
		};
		return {
			id: input.run.id,
			status: "completed",
			trackId: input.run.trackId,
			branchNodeId: input.run.branchNodeId,
			startedAt: input.run.startedAt,
			updatedAt: input.now,
			bracket,
			checks,
			completedAt: input.now,
			placement,
		};
	}
	if (!input.nextCheck) {
		throw new Error("Diagnostic Placement needs another check before the run can complete.");
	}
	return {
		id: input.run.id,
		status: "awaiting_answer",
		trackId: input.run.trackId,
		branchNodeId: input.run.branchNodeId,
		startedAt: input.run.startedAt,
		updatedAt: input.now,
		bracket,
		checks: [...checks, input.nextCheck],
		openCheck: input.nextCheck,
	};
}

export function cancelAwaitingRun(run: AwaitingPlacementRun, now: string): CancelledPlacementRun {
	return {
		id: run.id,
		status: "cancelled",
		trackId: run.trackId,
		branchNodeId: run.branchNodeId,
		startedAt: run.startedAt,
		updatedAt: now,
		bracket: run.bracket,
		checks: run.checks,
		cancelledAt: now,
	};
}

export function preferredImportTier(placedTier: TierId): "T1" | "T2" {
	return placedTier === "T1" ? "T1" : "T2";
}

export function isValidAuthoredPlacementCheck(value: unknown): value is AuthoredPlacementCheck {
	if (
		!isPlainObject(value) ||
		!hasExactKeys(value, ["skillFocus", "prompt", "scoringKey", "graphPropositionIds"])
	) {
		return false;
	}
	if (!isBoundedNonBlank(value.skillFocus, MAX_SKILL_FOCUS_LENGTH)) return false;
	if (!isBoundedNonBlank(value.prompt, MAX_PROMPT_LENGTH)) return false;
	if (!isValidScoringKey(value.scoringKey)) return false;
	if (!Array.isArray(value.graphPropositionIds) || value.graphPropositionIds.length > MAX_GRAPH_PROPOSITION_IDS) {
		return false;
	}
	return value.graphPropositionIds.every((id) => typeof id === "string" && id.trim().length > 0);
}

export function isValidScoredPlacementAnswer(value: unknown): value is ScoredPlacementAnswer {
	if (!isPlainObject(value) || !hasExactKeys(value, ["outcome", "feedback"])) return false;
	return isOutcome(value.outcome) && isBoundedNonBlank(value.feedback, MAX_FEEDBACK_LENGTH);
}

export const PLACEMENT_ANSWER_MAX_LENGTH = MAX_ANSWER_LENGTH;
