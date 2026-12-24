import type { AbandonedAttemptRecord, AttemptRecord, CompletedAttemptRecord } from "./attempts.ts";
import {
	TIER_IDS,
	TRACK_IDS,
	type SyllabiByTrack,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import type { HintRung } from "./hints.ts";
import {
	ERROR_TAXONOMY_BY_TAG,
	ERROR_TAXONOMY_TAGS,
	type ErrorTaxonomyTag,
} from "./postmortem.ts";
import type { StoredTaskRecord } from "./tasks.ts";

export const READINESS_ACTIONS = [
	"no_data",
	"recommend_teach",
	"drop_tier",
	"stay_calibrating",
	"promote_tier",
	"peak_mastery",
] as const;
export type ReadinessAction = (typeof READINESS_ACTIONS)[number];

export type MaxHintRung = HintRung | "none";

export interface BlindSoloMetrics {
	readonly total: number;
	readonly solved: number;
	readonly partial: number;
	readonly abandoned: number;
	readonly unaidedSolves: number;
	readonly h1Solves: number;
	readonly h2Solves: number;
	readonly h3h4Reliance: number;
	readonly misses: number;
	readonly maxHintRungUsed: MaxHintRung;
}

export interface PostSolutionMetrics {
	readonly total: number;
	readonly solved: number;
	readonly partial: number;
	readonly abandoned: number;
	readonly maxHintRungUsed: MaxHintRung;
}

export interface ErrorTagCount {
	readonly tag: ErrorTaxonomyTag;
	readonly label: string;
	readonly count: number;
	readonly blindSoloCount: number;
	readonly reattemptCount: number;
}

export interface NodeErrorSummary {
	readonly totalTaggedAttempts: number;
	readonly topTags: readonly ErrorTagCount[];
}

export interface NodeReadinessSummary {
	readonly nodeId: string;
	readonly trackId: TrackId;
	readonly currentTier: TierId;
	readonly recommendedTier: TierId;
	readonly action: ReadinessAction;
	readonly label: string;
	readonly rationale: string;
	readonly blindSolo: BlindSoloMetrics;
	readonly directBlindSolo: BlindSoloMetrics;
	readonly reattemptsAfterSolution: PostSolutionMetrics;
	readonly directReattemptsAfterSolution: PostSolutionMetrics;
	readonly errorSummary: NodeErrorSummary;
	readonly directErrorSummary: NodeErrorSummary;
}

export type TrackReadinessMap = Record<string, NodeReadinessSummary>;
export type ReadinessByTrack = Record<TrackId, TrackReadinessMap>;

type FinalizedAttemptRecord = CompletedAttemptRecord | AbandonedAttemptRecord;

interface TaggedFinalizedAttempt {
	readonly attempt: FinalizedAttemptRecord;
	readonly taskTier: TierId;
}

interface ReadinessDecision {
	readonly action: ReadinessAction;
	readonly recommendedTier: TierId;
	readonly label: string;
	readonly rationale: string;
}

const HINT_RUNG_RANK: Readonly<Record<MaxHintRung, number>> = Object.freeze({
	none: 0,
	H1: 1,
	H2: 2,
	H3: 3,
	H4: 4,
});

const TIER_ORDER: Readonly<Record<TierId, number>> = Object.freeze({
	T1: 1,
	T2: 2,
	T3: 3,
	T4: 4,
	T5: 5,
});

const ERROR_TAG_ORDER: Readonly<Record<ErrorTaxonomyTag, number>> = Object.freeze(
	Object.fromEntries(ERROR_TAXONOMY_TAGS.map((tag, index) => [tag, index])) as Record<
		ErrorTaxonomyTag,
		number
	>,
);

function nextTier(tier: TierId): TierId {
	const index = TIER_IDS.indexOf(tier);
	return TIER_IDS[Math.min(TIER_IDS.length - 1, index + 1)] ?? tier;
}

function previousTier(tier: TierId): TierId {
	const index = TIER_IDS.indexOf(tier);
	return TIER_IDS[Math.max(0, index - 1)] ?? tier;
}

function maxHintRung(a: MaxHintRung, b: MaxHintRung): MaxHintRung {
	return HINT_RUNG_RANK[b] > HINT_RUNG_RANK[a] ? b : a;
}

export function getAttemptMaxHintRung(
	attempt: Pick<AttemptRecord, "hints" | "hintsUsed">,
): MaxHintRung {
	if (attempt.hints.length > 0) {
		let highest: MaxHintRung = "none";
		for (const hint of attempt.hints) {
			highest = maxHintRung(highest, hint.rung);
		}
		return highest;
	}
	if (attempt.hintsUsed <= 0) return "none";
	if (attempt.hintsUsed === 1) return "H1";
	if (attempt.hintsUsed === 2) return "H2";
	if (attempt.hintsUsed === 3) return "H3";
	return "H4";
}

function isFinalizedAttempt(attempt: AttemptRecord): attempt is FinalizedAttemptRecord {
	return attempt.status === "completed" || attempt.status === "abandoned";
}

function compareByCompletedAtDesc(a: TaggedFinalizedAttempt, b: TaggedFinalizedAttempt): number {
	const aMs = Date.parse(a.attempt.completedAt);
	const bMs = Date.parse(b.attempt.completedAt);
	if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
		return bMs - aMs;
	}
	const byCompleted = b.attempt.completedAt.localeCompare(a.attempt.completedAt);
	if (byCompleted !== 0) return byCompleted;
	const byUpdated = b.attempt.updatedAt.localeCompare(a.attempt.updatedAt);
	if (byUpdated !== 0) return byUpdated;
	return b.attempt.id.localeCompare(a.attempt.id);
}

function summarizeBlindSoloMetrics(entries: readonly TaggedFinalizedAttempt[]): BlindSoloMetrics {
	let solved = 0;
	let partial = 0;
	let abandoned = 0;
	let unaidedSolves = 0;
	let h1Solves = 0;
	let h2Solves = 0;
	let h3h4Reliance = 0;
	let misses = 0;
	let highestRung: MaxHintRung = "none";

	for (const { attempt } of entries) {
		const rung = getAttemptMaxHintRung(attempt);
		highestRung = maxHintRung(highestRung, rung);

		if (attempt.outcome === "solved") solved++;
		else if (attempt.outcome === "partial") partial++;
		else abandoned++;

		if (rung === "H3" || rung === "H4") {
			h3h4Reliance++;
		} else if (attempt.outcome === "solved") {
			if (rung === "none") unaidedSolves++;
			else if (rung === "H1") h1Solves++;
			else h2Solves++;
		} else {
			misses++;
		}
	}

	return {
		total: entries.length,
		solved,
		partial,
		abandoned,
		unaidedSolves,
		h1Solves,
		h2Solves,
		h3h4Reliance,
		misses,
		maxHintRungUsed: highestRung,
	};
}

function summarizePostSolutionMetrics(
	entries: readonly TaggedFinalizedAttempt[],
): PostSolutionMetrics {
	let solved = 0;
	let partial = 0;
	let abandoned = 0;
	let highestRung: MaxHintRung = "none";

	for (const { attempt } of entries) {
		const rung = getAttemptMaxHintRung(attempt);
		highestRung = maxHintRung(highestRung, rung);
		if (attempt.outcome === "solved") solved++;
		else if (attempt.outcome === "partial") partial++;
		else abandoned++;
	}

	return {
		total: entries.length,
		solved,
		partial,
		abandoned,
		maxHintRungUsed: highestRung,
	};
}

function summarizeErrorTags(entries: readonly TaggedFinalizedAttempt[]): NodeErrorSummary {
	let totalTaggedAttempts = 0;
	const counts = new Map<
		ErrorTaxonomyTag,
		{ count: number; blindSoloCount: number; reattemptCount: number }
	>();

	for (const { attempt } of entries) {
		const tags = attempt.postmortem?.errorTags;
		if (!tags || tags.length === 0) continue;
		totalTaggedAttempts++;
		const isBlindSolo = attempt.provenance === "blind_solo";
		for (const tag of tags) {
			const current = counts.get(tag) ?? { count: 0, blindSoloCount: 0, reattemptCount: 0 };
			current.count++;
			if (isBlindSolo) current.blindSoloCount++;
			else current.reattemptCount++;
			counts.set(tag, current);
		}
	}

	const topTags: ErrorTagCount[] = [];
	for (const [tag, stat] of counts) {
		topTags.push({
			tag,
			label: ERROR_TAXONOMY_BY_TAG[tag].label,
			count: stat.count,
			blindSoloCount: stat.blindSoloCount,
			reattemptCount: stat.reattemptCount,
		});
	}

	topTags.sort((a, b) => {
		if (b.count !== a.count) return b.count - a.count;
		if (b.blindSoloCount !== a.blindSoloCount) return b.blindSoloCount - a.blindSoloCount;
		return ERROR_TAG_ORDER[a.tag] - ERROR_TAG_ORDER[b.tag];
	});

	return {
		totalTaggedAttempts,
		topTags,
	};
}

function isStrongBlindSoloSolve(attempt: FinalizedAttemptRecord): boolean {
	if (attempt.outcome !== "solved") return false;
	const rung = getAttemptMaxHintRung(attempt);
	return rung === "none" || rung === "H1";
}

function isStrugglingBlindSoloAttempt(attempt: FinalizedAttemptRecord): boolean {
	const rung = getAttemptMaxHintRung(attempt);
	const isHeavyHint = rung === "H3" || rung === "H4";
	const isMiss = attempt.outcome === "partial" || attempt.outcome === "abandoned";
	return isHeavyHint || isMiss;
}

export function computeNodeReadinessAction(params: {
	readonly currentTier: TierId;
	readonly blindSoloAttempts: readonly TaggedFinalizedAttempt[];
	readonly reattemptsAfterSolution: PostSolutionMetrics;
}): ReadinessDecision {
	const { currentTier, reattemptsAfterSolution } = params;
	const sorted = [...params.blindSoloAttempts].sort(compareByCompletedAtDesc);

	const reattemptFootnote =
		reattemptsAfterSolution.total > 0
			? ` (${reattemptsAfterSolution.total} post-solution re-attempt${reattemptsAfterSolution.total === 1 ? "" : "s"} tracked separately.)`
			: "";

	if (sorted.length === 0) {
		return {
			action: "no_data",
			recommendedTier: currentTier,
			label: "No blind solo data",
			rationale:
				reattemptsAfterSolution.total > 0
					? `No finalized blind solo attempts recorded yet; ${reattemptsAfterSolution.total} post-solution re-attempt${reattemptsAfterSolution.total === 1 ? "" : "s"} tracked separately and excluded from Tier readiness.`
					: "No finalized blind solo attempts recorded yet in this syllabus branch.",
		};
	}

	const qualifying = sorted.filter(
		(entry) => TIER_ORDER[entry.taskTier] >= TIER_ORDER[currentTier],
	);
	const last4Qualifying = qualifying.slice(0, 4);
	const last3Qualifying = qualifying.slice(0, 3);
	const strongInLast4Qualifying = last4Qualifying.filter((entry) =>
		isStrongBlindSoloSolve(entry.attempt),
	).length;
	const strugglingInLast3Qualifying = last3Qualifying.filter((entry) =>
		isStrugglingBlindSoloAttempt(entry.attempt),
	).length;

	const last2Overall = sorted.slice(0, 2);
	const lastTwoStruggling =
		last2Overall.length === 2 &&
		last2Overall.every((entry) => isStrugglingBlindSoloAttempt(entry.attempt));

	if (
		strongInLast4Qualifying >= 3 &&
		strugglingInLast3Qualifying === 0 &&
		!lastTwoStruggling
	) {
		if (currentTier === "T5") {
			return {
				action: "peak_mastery",
				recommendedTier: "T5",
				label: "Peak mastery (T5)",
				rationale: `${strongInLast4Qualifying} of the last ${last4Qualifying.length} blind solo runs at T5 were solved unaided or with H1 only.${reattemptFootnote}`,
			};
		}
		const target = nextTier(currentTier);
		return {
			action: "promote_tier",
			recommendedTier: target,
			label: `Promote to ${target}`,
			rationale: `${strongInLast4Qualifying} of the last ${last4Qualifying.length} blind solo runs at ${currentTier}+ were solved unaided or with H1 only, with no recent misses or H3–H4 reliance.${reattemptFootnote}`,
		};
	}

	const last4Overall = sorted.slice(0, 4);
	const last3Overall = sorted.slice(0, 3);
	const strugglingRecent = last4Overall.filter((entry) =>
		isStrugglingBlindSoloAttempt(entry.attempt),
	);
	const strongInLast3Overall = last3Overall.filter((entry) =>
		isStrongBlindSoloSolve(entry.attempt),
	).length;

	if ((strugglingRecent.length >= 2 && strongInLast3Overall === 0) || lastTwoStruggling) {
		if (currentTier === "T1") {
			return {
				action: "recommend_teach",
				recommendedTier: "T1",
				label: "Recommend Teach",
				rationale: `${strugglingRecent.length} of the last ${last4Overall.length} blind solo runs at T1 missed or relied on H3–H4 hints; rebuild foundations in Teach mode.${reattemptFootnote}`,
			};
		}

		const prev = previousTier(currentTier);
		const allConceptualGaps =
			strugglingRecent.length >= 2 &&
			strugglingRecent.every((entry) =>
				entry.attempt.postmortem?.errorTags.includes("conceptual_gap") ?? false,
			);

		if (allConceptualGaps) {
			return {
				action: "recommend_teach",
				recommendedTier: prev,
				label: "Recommend Teach",
				rationale: `Recent struggling blind solo runs at ${currentTier} repeatedly flagged conceptual foundation gaps; revisit foundations in Teach mode or step back to ${prev}.${reattemptFootnote}`,
			};
		}

		return {
			action: "drop_tier",
			recommendedTier: prev,
			label: `Drop to ${prev} / Teach`,
			rationale: `${strugglingRecent.length} of the last ${last4Overall.length} blind solo runs missed or relied on H3–H4 hints; step back to ${prev} or use Teach mode to consolidate.${reattemptFootnote}`,
		};
	}

	const metrics = summarizeBlindSoloMetrics(sorted);
	const strongTotal = metrics.unaidedSolves + metrics.h1Solves;
	return {
		action: "stay_calibrating",
		recommendedTier: currentTier,
		label: `Stay in ${currentTier}`,
		rationale: `${metrics.solved}/${metrics.total} blind solo runs solved (${strongTotal} unaided/H1, ${metrics.h2Solves} H2); keep calibrating in ${currentTier} toward 3 consistent unaided/H1 solves.${reattemptFootnote}`,
	};
}

export function computeReadinessByTrack(
	syllabi: SyllabiByTrack,
	tasks: readonly Pick<StoredTaskRecord, "id" | "trackId" | "tier" | "syllabusNodeIds">[],
	attempts: readonly AttemptRecord[],
): ReadinessByTrack {
	const attemptsByTaskId = new Map<string, FinalizedAttemptRecord[]>();
	for (const attempt of attempts) {
		if (!isFinalizedAttempt(attempt) || attempt.contest?.status === "aborted") continue;
		const bucket = attemptsByTaskId.get(attempt.taskId);
		if (bucket) {
			bucket.push(attempt);
		} else {
			attemptsByTaskId.set(attempt.taskId, [attempt]);
		}
	}

	const result: Partial<ReadinessByTrack> = {};

	for (const trackId of TRACK_IDS) {
		const directByNodeId = new Map<string, Map<string, TaggedFinalizedAttempt>>();
		for (const task of tasks) {
			if (task.trackId !== trackId) continue;
			const taskAttempts = attemptsByTaskId.get(task.id);
			if (!taskAttempts || taskAttempts.length === 0) continue;
			for (const nodeId of task.syllabusNodeIds) {
				let nodeMap = directByNodeId.get(nodeId);
				if (!nodeMap) {
					nodeMap = new Map<string, TaggedFinalizedAttempt>();
					directByNodeId.set(nodeId, nodeMap);
				}
				for (const attempt of taskAttempts) {
					nodeMap.set(attempt.id, { attempt, taskTier: task.tier });
				}
			}
		}

		const trackMap: TrackReadinessMap = {};

		function walk(node: SyllabusNode): Map<string, TaggedFinalizedAttempt> {
			const directMap = directByNodeId.get(node.id) ?? new Map<string, TaggedFinalizedAttempt>();
			const subtreeMap = new Map<string, TaggedFinalizedAttempt>(directMap);

			for (const child of node.children) {
				const childSubtree = walk(child);
				for (const [attemptId, entry] of childSubtree) {
					subtreeMap.set(attemptId, entry);
				}
			}

			const directAll = [...directMap.values()];
			const subtreeAll = [...subtreeMap.values()];

			const directBlindSoloEntries = directAll.filter(
				(entry) => entry.attempt.provenance === "blind_solo",
			);
			const directReattemptEntries = directAll.filter(
				(entry) => entry.attempt.provenance === "re_attempt_after_solution",
			);

			const subtreeBlindSoloEntries = subtreeAll.filter(
				(entry) => entry.attempt.provenance === "blind_solo",
			);
			const subtreeReattemptEntries = subtreeAll.filter(
				(entry) => entry.attempt.provenance === "re_attempt_after_solution",
			);

			const blindSolo = summarizeBlindSoloMetrics(subtreeBlindSoloEntries);
			const directBlindSolo = summarizeBlindSoloMetrics(directBlindSoloEntries);
			const reattemptsAfterSolution = summarizePostSolutionMetrics(subtreeReattemptEntries);
			const directReattemptsAfterSolution = summarizePostSolutionMetrics(directReattemptEntries);
			const errorSummary = summarizeErrorTags(subtreeAll);
			const directErrorSummary = summarizeErrorTags(directAll);

			const decision = computeNodeReadinessAction({
				currentTier: node.tier,
				blindSoloAttempts: subtreeBlindSoloEntries,
				reattemptsAfterSolution,
			});

			trackMap[node.id] = {
				nodeId: node.id,
				trackId,
				currentTier: node.tier,
				recommendedTier: decision.recommendedTier,
				action: decision.action,
				label: decision.label,
				rationale: decision.rationale,
				blindSolo,
				directBlindSolo,
				reattemptsAfterSolution,
				directReattemptsAfterSolution,
				errorSummary,
				directErrorSummary,
			};

			return subtreeMap;
		}

		for (const rootNode of syllabi[trackId]) {
			walk(rootNode);
		}

		result[trackId] = trackMap;
	}

	return result as ReadinessByTrack;
}
