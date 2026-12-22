export const TRACK_IDS = ["IMO", "IPhO", "IOI", "IAIO"] as const;
export type TrackId = (typeof TRACK_IDS)[number];

export const TIER_IDS = ["T1", "T2", "T3", "T4", "T5"] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface TierDefinition {
	id: TierId;
	name: string;
	minSoloMinutes: number;
	maxSoloMinutes: number;
	defaultSoloMinutes: number;
	stepMinutes: number;
	summary: string;
}

export const TIER_DEFINITIONS: Readonly<Record<TierId, TierDefinition>> = Object.freeze({
	T1: Object.freeze({
		id: "T1",
		name: "Foundation / Warm-up",
		minSoloMinutes: 10,
		maxSoloMinutes: 25,
		defaultSoloMinutes: 20,
		stepMinutes: 5,
		summary: "Core definitions, key lemmas, and short warm-up tasks transitioning from Teach.",
	}),
	T2: Object.freeze({
		id: "T2",
		name: "Bridge",
		minSoloMinutes: 25,
		maxSoloMinutes: 45,
		defaultSoloMinutes: 35,
		stepMinutes: 5,
		summary: "Multi-step technique synthesis bridging textbook fluency to contest search.",
	}),
	T3: Object.freeze({
		id: "T3",
		name: "National",
		minSoloMinutes: 45,
		maxSoloMinutes: 90,
		defaultSoloMinutes: 60,
		stepMinutes: 5,
		summary: "National olympiad rigor requiring independent search and structured derivation.",
	}),
	T4: Object.freeze({
		id: "T4",
		name: "International Entry",
		minSoloMinutes: 120,
		maxSoloMinutes: 180,
		defaultSoloMinutes: 150,
		stepMinutes: 15,
		summary: "Long-horizon multi-hour search matching international olympiad entry tasks.",
	}),
	T5: Object.freeze({
		id: "T5",
		name: "International Peak",
		minSoloMinutes: 180,
		maxSoloMinutes: 270,
		defaultSoloMinutes: 240,
		stepMinutes: 15,
		summary: "Peak international olympiad tasks demanding deep exploration and complete rigor.",
	}),
});

export interface TrackProfile {
	id: TrackId;
	name: string;
	discipline: string;
	description: string;
	workspaceMedia: readonly string[];
	rubricProfile: string;
}

export const TRACK_PROFILES: Readonly<Record<TrackId, TrackProfile>> = Object.freeze({
	IMO: Object.freeze({
		id: "IMO",
		name: "International Mathematical Olympiad",
		discipline: "Mathematics",
		description: "Long-horizon proof search across Algebra, Combinatorics, Geometry, and Number Theory.",
		workspaceMedia: Object.freeze(["Proof editor", "LaTeX scratchpad", "Handwritten proof photo"]),
		rubricProfile: "IMO 0–7 partial proof marking",
	}),
	IPhO: Object.freeze({
		id: "IPhO",
		name: "International Physics Olympiad",
		discipline: "Physics",
		description: "Analytical derivation and physical modeling across Mechanics, Electromagnetism, Thermodynamics, and Waves/Modern Physics.",
		workspaceMedia: Object.freeze(["Derivation notebook", "Diagram upload", "Dimensional & SymPy check"]),
		rubricProfile: "Per-subpart marking with Error Carried Forward",
	}),
	IOI: Object.freeze({
		id: "IOI",
		name: "International Olympiad in Informatics",
		discipline: "Algorithms & Informatics",
		description: "Algorithmic design, proof of correctness, and complexity engineering across Data Structures, Graphs, DP, and Strings/Geometry.",
		workspaceMedia: Object.freeze(["Algorithm & proof editor", "C++ / Python solution", "Local testdata timing"]),
		rubricProfile: "Subtask correctness, local timing estimate, and complexity audit",
	}),
	IAIO: Object.freeze({
		id: "IAIO",
		name: "International Olympiad in Artificial Intelligence",
		discipline: "Artificial Intelligence & Machine Learning",
		description: "Mathematical ML foundations, probabilistic modeling, deep learning architectures, and empirical validation workflows.",
		workspaceMedia: Object.freeze(["Theory derivation notes", "Python / PyTorch workspace", "Local validation metric"]),
		rubricProfile: "ML theory rubric and local validation metric evaluation",
	}),
});

export interface SyllabusNode {
	id: string;
	title: string;
	tier: TierId;
	soloMinutes: number;
	notes: string;
	keywords: string[];
	seed: boolean;
	children: SyllabusNode[];
}

export type SyllabiByTrack = Record<TrackId, SyllabusNode[]>;

export interface OlympiadSettings {
	defaultTrack: TrackId;
	tierSoloMinutes: Record<TierId, number>;
}

export interface ReservedTaskRecord {
	id: string;
	trackId: TrackId;
	tier: TierId;
	title: string;
	createdAt: string;
}

export interface ReservedAttemptRecord {
	id: string;
	taskId: string;
	trackId: TrackId;
	createdAt: string;
}

export const MAX_NODE_TITLE_LENGTH = 120;
export const MAX_NODE_NOTES_LENGTH = 4000;
export const MAX_NODE_DEPTH = 8;
export const MAX_NODE_KEYWORDS = 32;
export const MAX_KEYWORD_LENGTH = 80;
export const MIN_NODE_SOLO_MINUTES = 5;
export const MAX_NODE_SOLO_MINUTES = 600;

const NODE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const TRACK_ID_SET: ReadonlySet<string> = new Set(TRACK_IDS);
const TIER_ID_SET: ReadonlySet<string> = new Set(TIER_IDS);
const SYLLABUS_NODE_KEYS = ["id", "title", "tier", "soloMinutes", "notes", "keywords", "seed", "children"] as const;
const SETTINGS_KEYS = ["defaultTrack", "tierSoloMinutes"] as const;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
	const actual = Object.keys(record);
	if (actual.length !== keys.length) return false;
	for (const key of keys) {
		if (!Object.hasOwn(record, key)) return false;
	}
	return true;
}

function isNonBlankBoundedString(value: unknown, maxLength: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isValidNodeId(value: unknown): value is string {
	return typeof value === "string" && NODE_ID_PATTERN.test(value);
}

function isValidKeywordList(value: unknown): value is string[] {
	if (!Array.isArray(value) || value.length > MAX_NODE_KEYWORDS) return false;
	for (const item of value) {
		if (!isNonBlankBoundedString(item, MAX_KEYWORD_LENGTH)) return false;
	}
	return true;
}

function normalizeKeywords(keywords: readonly string[] | undefined): string[] {
	if (keywords === undefined) return [];
	if (!Array.isArray(keywords) || keywords.length > MAX_NODE_KEYWORDS) {
		throw new Error(`Keywords must be an array of at most ${MAX_NODE_KEYWORDS} items.`);
	}
	const result: string[] = [];
	for (const raw of keywords) {
		if (typeof raw !== "string") {
			throw new Error("Each keyword must be a non-empty string.");
		}
		const trimmed = raw.trim();
		if (trimmed.length === 0 || trimmed.length > MAX_KEYWORD_LENGTH) {
			throw new Error(`Each keyword must be 1–${MAX_KEYWORD_LENGTH} characters.`);
		}
		result.push(trimmed);
	}
	return result;
}

function normalizeTitle(title: unknown): string {
	if (typeof title !== "string") {
		throw new Error("Syllabus node title must be a string.");
	}
	const trimmed = title.trim();
	if (trimmed.length === 0 || trimmed.length > MAX_NODE_TITLE_LENGTH) {
		throw new Error(`Syllabus node title must be 1–${MAX_NODE_TITLE_LENGTH} characters.`);
	}
	return trimmed;
}

function validateNotes(notes: unknown): string {
	if (typeof notes !== "string" || notes.length > MAX_NODE_NOTES_LENGTH) {
		throw new Error(`Syllabus node notes must be a string of at most ${MAX_NODE_NOTES_LENGTH} characters.`);
	}
	return notes;
}

export function defaultSettings(): OlympiadSettings {
	return {
		defaultTrack: "IMO",
		tierSoloMinutes: {
			T1: TIER_DEFINITIONS.T1.defaultSoloMinutes,
			T2: TIER_DEFINITIONS.T2.defaultSoloMinutes,
			T3: TIER_DEFINITIONS.T3.defaultSoloMinutes,
			T4: TIER_DEFINITIONS.T4.defaultSoloMinutes,
			T5: TIER_DEFINITIONS.T5.defaultSoloMinutes,
		},
	};
}

export function isTrackId(value: unknown): value is TrackId {
	return typeof value === "string" && TRACK_ID_SET.has(value);
}

export function isTierId(value: unknown): value is TierId {
	return typeof value === "string" && TIER_ID_SET.has(value);
}

export function isValidSoloMinutesForTier(tier: TierId, minutes: unknown): minutes is number {
	if (!isTierId(tier) || typeof minutes !== "number" || !Number.isSafeInteger(minutes)) return false;
	const def = TIER_DEFINITIONS[tier];
	return minutes >= def.minSoloMinutes && minutes <= def.maxSoloMinutes;
}

export function isValidNodeSoloMinutes(minutes: unknown): minutes is number {
	return (
		typeof minutes === "number" &&
		Number.isSafeInteger(minutes) &&
		minutes >= MIN_NODE_SOLO_MINUTES &&
		minutes <= MAX_NODE_SOLO_MINUTES
	);
}

export function formatTierSoloBudgetError(tier: TierId): string {
	const def = TIER_DEFINITIONS[tier];
	return `${tier} (${def.name}) solo budget must be a whole number between ${def.minSoloMinutes} and ${def.maxSoloMinutes} minutes.`;
}

export function formatNodeSoloMinutesError(): string {
	return `Solo minutes must be a whole number between ${MIN_NODE_SOLO_MINUTES} and ${MAX_NODE_SOLO_MINUTES}.`;
}

function validateNodeList(value: unknown, depth: number, seenIds: Set<string>): value is SyllabusNode[] {
	if (!Array.isArray(value)) return false;
	if (value.length > 0 && depth > MAX_NODE_DEPTH) return false;
	for (const entry of value) {
		if (!isPlainObject(entry) || !hasExactKeys(entry, SYLLABUS_NODE_KEYS)) return false;
		const { id, title, tier, soloMinutes, notes, keywords, seed, children } = entry;
		if (!isValidNodeId(id) || seenIds.has(id)) return false;
		if (!isNonBlankBoundedString(title, MAX_NODE_TITLE_LENGTH)) return false;
		if (!isTierId(tier)) return false;
		if (!isValidNodeSoloMinutes(soloMinutes)) return false;
		if (typeof notes !== "string" || notes.length > MAX_NODE_NOTES_LENGTH) return false;
		if (!isValidKeywordList(keywords)) return false;
		if (typeof seed !== "boolean") return false;
		seenIds.add(id);
		if (!validateNodeList(children, depth + 1, seenIds)) return false;
	}
	return true;
}

export function isValidSyllabusNodeList(value: unknown): value is SyllabusNode[] {
	return validateNodeList(value, 1, new Set<string>());
}

export function isValidSyllabiByTrack(value: unknown): value is SyllabiByTrack {
	if (!isPlainObject(value) || !hasExactKeys(value, TRACK_IDS)) return false;
	for (const trackId of TRACK_IDS) {
		if (!isValidSyllabusNodeList(value[trackId])) return false;
	}
	return true;
}

export function isValidSettings(value: unknown): value is OlympiadSettings {
	if (!isPlainObject(value) || !hasExactKeys(value, SETTINGS_KEYS)) return false;
	const { defaultTrack, tierSoloMinutes } = value;
	if (!isTrackId(defaultTrack)) return false;
	if (!isPlainObject(tierSoloMinutes) || !hasExactKeys(tierSoloMinutes, TIER_IDS)) return false;
	for (const tier of TIER_IDS) {
		if (!isValidSoloMinutesForTier(tier, tierSoloMinutes[tier])) return false;
	}
	return true;
}

export function isReservedTaskRecord(value: unknown): value is ReservedTaskRecord {
	if (!isPlainObject(value)) return false;
	return (
		isNonBlankBoundedString(value.id, 120) &&
		isTrackId(value.trackId) &&
		isTierId(value.tier) &&
		isNonBlankBoundedString(value.title, 240) &&
		isNonBlankBoundedString(value.createdAt, 64)
	);
}

export function isReservedAttemptRecord(value: unknown): value is ReservedAttemptRecord {
	if (!isPlainObject(value)) return false;
	return (
		isNonBlankBoundedString(value.id, 120) &&
		isNonBlankBoundedString(value.taskId, 120) &&
		isTrackId(value.trackId) &&
		isNonBlankBoundedString(value.createdAt, 64)
	);
}

export function isValidReservedTaskList(value: unknown): value is ReservedTaskRecord[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isReservedTaskRecord(item) || seen.has(item.id)) return false;
		seen.add(item.id);
	}
	return true;
}

export function isValidReservedAttemptList(value: unknown): value is ReservedAttemptRecord[] {
	if (!Array.isArray(value)) return false;
	const seen = new Set<string>();
	for (const item of value) {
		if (!isReservedAttemptRecord(item) || seen.has(item.id)) return false;
		seen.add(item.id);
	}
	return true;
}

function cloneNode(node: SyllabusNode): SyllabusNode {
	return {
		id: node.id,
		title: node.title,
		tier: node.tier,
		soloMinutes: node.soloMinutes,
		notes: node.notes,
		keywords: [...node.keywords],
		seed: node.seed,
		children: node.children.map(cloneNode),
	};
}

function cloneSyllabi(syllabi: SyllabiByTrack): SyllabiByTrack {
	return {
		IMO: syllabi.IMO.map(cloneNode),
		IPhO: syllabi.IPhO.map(cloneNode),
		IOI: syllabi.IOI.map(cloneNode),
		IAIO: syllabi.IAIO.map(cloneNode),
	};
}

function findNodeWithDepth(
	nodes: SyllabusNode[],
	nodeId: string,
	depth = 1,
): { node: SyllabusNode; depth: number } | undefined {
	for (const node of nodes) {
		if (node.id === nodeId) return { node, depth };
		const found = findNodeWithDepth(node.children, nodeId, depth + 1);
		if (found) return found;
	}
	return undefined;
}

function findSiblingLocation(
	nodes: SyllabusNode[],
	nodeId: string,
): { siblings: SyllabusNode[]; index: number } | undefined {
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (!node) continue;
		if (node.id === nodeId) return { siblings: nodes, index };
		const found = findSiblingLocation(node.children, nodeId);
		if (found) return found;
	}
	return undefined;
}

export function findSyllabusNode(nodes: readonly SyllabusNode[], nodeId: string): SyllabusNode | undefined {
	for (const node of nodes) {
		if (node.id === nodeId) return node;
		const found = findSyllabusNode(node.children, nodeId);
		if (found) return found;
	}
	return undefined;
}

export function addSyllabusNode(
	syllabi: SyllabiByTrack,
	input: {
		trackId: TrackId;
		parentId: string | null;
		id: string;
		title: string;
		tier: TierId;
		soloMinutes: number;
		notes?: string;
		keywords?: string[];
	},
): SyllabiByTrack {
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID: ${String(input.trackId)}.`);
	}
	if (!isValidNodeId(input.id)) {
		throw new Error("Invalid syllabus node ID.");
	}
	if (!isTierId(input.tier)) {
		throw new Error(`Invalid Tier ID: ${String(input.tier)}.`);
	}
	if (!isValidNodeSoloMinutes(input.soloMinutes)) {
		throw new Error(formatNodeSoloMinutesError());
	}
	const title = normalizeTitle(input.title);
	const notes = validateNotes(input.notes ?? "");
	const keywords = normalizeKeywords(input.keywords);

	const next = cloneSyllabi(syllabi);
	const trackNodes = next[input.trackId];
	if (findSyllabusNode(trackNodes, input.id)) {
		throw new Error(`Syllabus node ID "${input.id}" already exists in Track ${input.trackId}.`);
	}

	const created: SyllabusNode = {
		id: input.id,
		title,
		tier: input.tier,
		soloMinutes: input.soloMinutes,
		notes,
		keywords,
		seed: false,
		children: [],
	};

	if (input.parentId === null) {
		trackNodes.push(created);
		return next;
	}

	const parent = findNodeWithDepth(trackNodes, input.parentId);
	if (!parent) {
		throw new Error(`Parent syllabus node "${input.parentId}" not found in Track ${input.trackId}.`);
	}
	if (parent.depth >= MAX_NODE_DEPTH) {
		throw new Error(`Cannot add child beyond maximum syllabus depth (${MAX_NODE_DEPTH}).`);
	}
	parent.node.children.push(created);
	return next;
}

export function renameSyllabusNode(
	syllabi: SyllabiByTrack,
	input: { trackId: TrackId; nodeId: string; title: string },
): SyllabiByTrack {
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID: ${String(input.trackId)}.`);
	}
	const title = normalizeTitle(input.title);
	const next = cloneSyllabi(syllabi);
	const target = findSyllabusNode(next[input.trackId], input.nodeId);
	if (!target) {
		throw new Error(`Syllabus node "${input.nodeId}" not found in Track ${input.trackId}.`);
	}
	target.title = title;
	return next;
}

export function reorderSyllabusNode(
	syllabi: SyllabiByTrack,
	input: { trackId: TrackId; nodeId: string; direction: -1 | 1 },
): SyllabiByTrack {
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID: ${String(input.trackId)}.`);
	}
	if (input.direction !== -1 && input.direction !== 1) {
		throw new Error("Reorder direction must be -1 or 1.");
	}
	const next = cloneSyllabi(syllabi);
	const location = findSiblingLocation(next[input.trackId], input.nodeId);
	if (!location) {
		throw new Error(`Syllabus node "${input.nodeId}" not found in Track ${input.trackId}.`);
	}
	const { siblings, index } = location;
	const targetIndex = index + input.direction;
	if (targetIndex < 0 || targetIndex >= siblings.length) {
		throw new Error("Cannot reorder syllabus node beyond sibling bounds.");
	}
	const current = siblings[index];
	const neighbor = siblings[targetIndex];
	if (!current || !neighbor) {
		throw new Error("Cannot reorder syllabus node beyond sibling bounds.");
	}
	siblings[index] = neighbor;
	siblings[targetIndex] = current;
	return next;
}

export function annotateSyllabusNode(
	syllabi: SyllabiByTrack,
	input: {
		trackId: TrackId;
		nodeId: string;
		notes: string;
		tier?: TierId;
		soloMinutes?: number;
		keywords?: string[];
	},
): SyllabiByTrack {
	if (!isTrackId(input.trackId)) {
		throw new Error(`Invalid Track ID: ${String(input.trackId)}.`);
	}
	const notes = validateNotes(input.notes);
	if (input.tier !== undefined && !isTierId(input.tier)) {
		throw new Error(`Invalid Tier ID: ${String(input.tier)}.`);
	}
	if (input.soloMinutes !== undefined && !isValidNodeSoloMinutes(input.soloMinutes)) {
		throw new Error(formatNodeSoloMinutesError());
	}
	const keywords = input.keywords !== undefined ? normalizeKeywords(input.keywords) : undefined;

	const next = cloneSyllabi(syllabi);
	const target = findSyllabusNode(next[input.trackId], input.nodeId);
	if (!target) {
		throw new Error(`Syllabus node "${input.nodeId}" not found in Track ${input.trackId}.`);
	}
	target.notes = notes;
	if (input.tier !== undefined) target.tier = input.tier;
	if (input.soloMinutes !== undefined) target.soloMinutes = input.soloMinutes;
	if (keywords !== undefined) target.keywords = keywords;
	return next;
}

export function formatSoloMinutes(minutes: number): string {
	const total = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
	if (total < 60) return `${total} min`;
	const hours = Math.floor(total / 60);
	const remainder = total % 60;
	if (remainder === 0) return `${hours} hr`;
	if (remainder === 30) return `${hours}.5 hr`;
	return `${hours} hr ${remainder} min`;
}
