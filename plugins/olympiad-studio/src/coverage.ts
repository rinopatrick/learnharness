import type { GraphChain, GraphNode, GraphSnapshot } from "learnharness-plugin-api";
import { TRACK_IDS, type SyllabiByTrack, type SyllabusNode, type TrackId } from "./domain.ts";

export type CoverageStatus = "none" | "partial" | "covered";

export interface MatchedPropositionRef {
	id: string;
	name: string;
}

export interface NodeCoverage {
	nodeId: string;
	status: CoverageStatus;
	directPropositionCount: number;
	directChainCount: number;
	subtreePropositionCount: number;
	subtreeChainCount: number;
	matchedPropositions: MatchedPropositionRef[];
}

export type TrackCoverageMap = Record<string, NodeCoverage>;
export type CoverageByTrack = Record<TrackId, TrackCoverageMap>;

const MAX_MATCHED_PROPOSITIONS = 6;

const STOPWORDS: ReadonlySet<string> = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"for",
	"from",
	"in",
	"into",
	"is",
	"its",
	"non",
	"of",
	"on",
	"or",
	"over",
	"that",
	"the",
	"their",
	"these",
	"this",
	"those",
	"to",
	"under",
	"using",
	"via",
	"vs",
	"with",
	"without",
]);

const GENERIC_TOKENS: ReadonlySet<string> = new Set([
	"advanced",
	"applied",
	"approach",
	"argument",
	"basic",
	"bridge",
	"case",
	"classical",
	"concept",
	"configuration",
	"core",
	"design",
	"empirical",
	"entry",
	"first",
	"form",
	"foundation",
	"general",
	"introduction",
	"large",
	"law",
	"laws",
	"lemma",
	"level",
	"mathematical",
	"method",
	"modern",
	"number",
	"order",
	"overview",
	"part",
	"peak",
	"principle",
	"problem",
	"process",
	"rule",
	"second",
	"small",
	"solving",
	"state",
	"step",
	"study",
	"synthesis",
	"system",
	"technique",
	"theorem",
	"theory",
	"third",
	"topic",
	"type",
	"value",
	"warm",
	"warmup",
	"workflow",
]);

const SHORT_DOMAIN_TOKENS: ReadonlySet<string> = new Set([
	"ai",
	"dp",
	"em",
	"f1",
	"kv",
	"l1",
	"l2",
	"ml",
	"rl",
]);

interface IndexedProposition {
	readonly id: string;
	readonly name: string;
	readonly fields: readonly (readonly string[])[];
	readonly tokenSet: ReadonlySet<string>;
}

function normalizeToken(raw: string): string {
	const word = raw.toLowerCase();
	if (word.length <= 4) return word;
	if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
	if (/(?:sses|shes|ches|xes|zes)$/.test(word)) return word.slice(0, -2);
	if (word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) {
		return word.slice(0, -1);
	}
	return word;
}

function tokenize(text: string): string[] {
	const cleaned = text.replace(/['’]s\b/gu, "");
	const matches = cleaned.match(/[\p{L}\p{N}]+/gu);
	if (!matches) return [];
	return matches.map(normalizeToken);
}

function extractSignificantTitleTokens(title: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const token of tokenize(title)) {
		if (seen.has(token) || STOPWORDS.has(token) || GENERIC_TOKENS.has(token)) continue;
		if (token.length < 3 && !SHORT_DOMAIN_TOKENS.has(token)) continue;
		seen.add(token);
		result.push(token);
	}
	return result;
}

function containsContiguousSequence(haystack: readonly string[], needle: readonly string[]): boolean {
	if (needle.length === 0 || needle.length > haystack.length) return false;
	const limit = haystack.length - needle.length;
	for (let start = 0; start <= limit; start++) {
		let matched = true;
		for (let offset = 0; offset < needle.length; offset++) {
			if (haystack[start + offset] !== needle[offset]) {
				matched = false;
				break;
			}
		}
		if (matched) return true;
	}
	return false;
}

function indexProposition(proposition: GraphNode): IndexedProposition {
	const fields: string[][] = [
		tokenize(proposition.name),
		tokenize(proposition.statement),
		...proposition.aliases.map(tokenize),
	];
	const tokenSet = new Set<string>();
	for (const field of fields) {
		for (const token of field) {
			tokenSet.add(token);
		}
	}
	return {
		id: proposition.id,
		name: proposition.name,
		fields,
		tokenSet,
	};
}

function matchesProposition(
	keywordPhrases: readonly (readonly string[])[],
	titleTokens: readonly string[],
	proposition: IndexedProposition,
): boolean {
	for (const phrase of keywordPhrases) {
		for (const field of proposition.fields) {
			if (containsContiguousSequence(field, phrase)) return true;
		}
	}

	if (titleTokens.length === 0) return false;
	if (titleTokens.length <= 2) {
		return titleTokens.every((token) => proposition.tokenSet.has(token));
	}

	let hits = 0;
	for (const token of titleTokens) {
		if (proposition.tokenSet.has(token)) {
			hits++;
			if (hits >= 2) return true;
		}
	}
	return false;
}

function countMatchingChains(chains: readonly GraphChain[], propositionIds: ReadonlySet<string>): number {
	if (propositionIds.size === 0 || chains.length === 0) return 0;
	const matchedIds = new Set<string>();
	for (const chain of chains) {
		if (
			propositionIds.has(chain.conclusion) ||
			chain.premises.some((premiseId) => propositionIds.has(premiseId))
		) {
			matchedIds.add(chain.id);
		}
	}
	return matchedIds.size;
}

function deriveCoverageStatus(propositionCount: number, chainCount: number): CoverageStatus {
	if (propositionCount === 0) return "none";
	if ((propositionCount >= 2 && chainCount >= 1) || propositionCount >= 3) return "covered";
	return "partial";
}

function compareMatchedRefs(a: MatchedPropositionRef, b: MatchedPropositionRef): number {
	const byName = a.name.localeCompare(b.name, "en");
	if (byName !== 0) return byName;
	return a.id.localeCompare(b.id, "en");
}

function buildMatchedPropositions(
	directIds: ReadonlySet<string>,
	subtreeIds: ReadonlySet<string>,
	byId: ReadonlyMap<string, IndexedProposition>,
): MatchedPropositionRef[] {
	const direct: MatchedPropositionRef[] = [];
	const subtreeOnly: MatchedPropositionRef[] = [];

	for (const id of subtreeIds) {
		const prop = byId.get(id);
		if (!prop) continue;
		const ref: MatchedPropositionRef = { id: prop.id, name: prop.name };
		if (directIds.has(id)) {
			direct.push(ref);
		} else {
			subtreeOnly.push(ref);
		}
	}

	direct.sort(compareMatchedRefs);
	subtreeOnly.sort(compareMatchedRefs);
	return [...direct, ...subtreeOnly].slice(0, MAX_MATCHED_PROPOSITIONS);
}

function computeNodeCoverage(
	node: SyllabusNode,
	indexedPropositions: readonly IndexedProposition[],
	propositionsById: ReadonlyMap<string, IndexedProposition>,
	chains: readonly GraphChain[],
	output: TrackCoverageMap,
): Set<string> {
	const keywordPhrases = node.keywords.map(tokenize).filter((phrase) => phrase.length > 0);
	const titleTokens = extractSignificantTitleTokens(node.title);

	const directIds = new Set<string>();
	for (const proposition of indexedPropositions) {
		if (matchesProposition(keywordPhrases, titleTokens, proposition)) {
			directIds.add(proposition.id);
		}
	}

	const subtreeIds = new Set<string>(directIds);
	for (const child of node.children) {
		const childSubtree = computeNodeCoverage(child, indexedPropositions, propositionsById, chains, output);
		for (const id of childSubtree) {
			subtreeIds.add(id);
		}
	}

	const directChainCount = countMatchingChains(chains, directIds);
	const subtreeChainCount = countMatchingChains(chains, subtreeIds);
	const subtreePropositionCount = subtreeIds.size;

	output[node.id] = {
		nodeId: node.id,
		status: deriveCoverageStatus(subtreePropositionCount, subtreeChainCount),
		directPropositionCount: directIds.size,
		directChainCount,
		subtreePropositionCount,
		subtreeChainCount,
		matchedPropositions: buildMatchedPropositions(directIds, subtreeIds, propositionsById),
	};

	return subtreeIds;
}

export function computeCoverageByTrack(
	syllabi: SyllabiByTrack,
	graph: Pick<GraphSnapshot, "propositions" | "chains">,
): CoverageByTrack {
	const indexedPropositions = graph.propositions.map(indexProposition);
	const propositionsById = new Map<string, IndexedProposition>();
	for (const proposition of indexedPropositions) {
		propositionsById.set(proposition.id, proposition);
	}

	const result: Partial<CoverageByTrack> = {};
	for (const trackId of TRACK_IDS) {
		const trackCoverage: TrackCoverageMap = {};
		for (const rootNode of syllabi[trackId]) {
			computeNodeCoverage(rootNode, indexedPropositions, propositionsById, graph.chains, trackCoverage);
		}
		result[trackId] = trackCoverage;
	}

	return result as CoverageByTrack;
}
