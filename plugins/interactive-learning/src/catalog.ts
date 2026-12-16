import type { GraphNode, GraphChain, NotesSource, ChatListItem } from "learnharness-plugin-api";

export const scenes = {
	interference: { components: ["doubleSlit", "screen"], controls: ["particle", "wavelength", "separation", "whichPath"], views: ["Overview", "Slits", "Detector"] },
	shadow: { components: ["light", "body", "orbit", "shadow"], controls: ["inclination", "position"], views: ["Overview", "Orbit", "Observer"] },
	phase: { components: ["light", "body", "orbit"], controls: ["position", "inclination"], views: ["Overview", "Orbit", "Observer"] },
};
export type Scene = keyof typeof scenes;
export interface Card {
	moduleId: string;
	title: string;
	question: string;
	scene: Scene;
	collected: boolean;
}
export interface Evidence {
	sourceId: string;
	source: string;
	importedAt: string;
	assertion: string;
	statement: string;
}
export interface Topic {
	question: string;
	reason: string;
	unavailable?: string;
	match?: Card;
}

export const pilot: Card = {
	moduleId: "double-slit", title: "Double-slit experiment", question: "How does measurement change an interference pattern?",
	scene: "interference", collected: false,
};

const aliases = {
	slit: ["double slit", "two slits", "celah ganda", "dua celah", "interference", "interferensi", "which path", "diffraksi", "difraksi", "diffraction"],
	spacing: ["slit spacing", "slit separation", "jarak antarcelah", "jarak celah", "jarak antar celah"],
	wave: ["wavelength", "panjang gelombang"],
	measurement: ["measurement", "pengukuran", "which path", "informasi jalur", "jalur partikel", "which slit"],
	particle: ["photon", "photons", "foton", "elektron", "electron", "electrons", "wave particle", "dualisme"],
	bands: ["fringe", "fringes", "bands", "pita", "pola", "pattern", "patterns", "interference", "interferensi"],
	shadow: ["eclipse", "eclipses", "gerhana", "shadow", "shadows", "bayangan", "umbra"],
	tilt: ["tilt", "tilted", "inclination", "inclined", "kemiringan", "miring", "inklinasi"],
	orbit: ["orbit", "orbital", "orbits", "lintasan bulan"],
	phase: ["moon phases", "moon phase", "phases of the moon", "lunar phases", "lunar phase", "fase bulan", "fase fase bulan", "crescent", "sabit", "purnama"],
	light: ["illuminated", "illumination", "sunlight", "sunlit", "lit", "cahaya", "disinari", "terang", "diterangi", "tersinari"],
};
type Concept = keyof typeof aliases;
function normalize(text: string) {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function concepts(text: string) {
	const words = " " + normalize(text) + " ";
	return new Set((Object.keys(aliases) as Concept[]).filter(key =>
		aliases[key].some(term => words.includes(" " + term + " "))));
}

function capability(question: string): Scene | undefined {
	const c = concepts(question);
	if (c.has("phase") && !c.has("shadow")) return "phase";
	if (c.has("shadow") && !/lunar eclipse|gerhana bulan|sundial|jam matahari/i.test(question) &&
		(/eclipse|gerhana/i.test(question) || c.has("orbit") || c.has("tilt") || /moon|bulan/i.test(question))) return "shadow";
	if (c.has("slit") || (c.has("bands") && (c.has("wave") || c.has("measurement") || c.has("spacing")))) return "interference";
}

// A local candidate needs both a controllable cause and an observed effect.
// The model must still explain the relationship and cite a current assertion.
export function supports(scene: Scene, question: string, statement: string) {
	const c = concepts(statement), q = concepts(question);
	if (scene === "shadow") return c.has("shadow") && c.has("tilt") && c.has("orbit") &&
		/earth|bumi|moon|bulan|lunar/i.test(statement) &&
		/miss|reach|align|pass|prevent|avoid|cast|fall|above|below|meleset|mengenai|sejajar|jatuh|melewati|mencapai|melintas|tidak selalu|tidak setiap|tidak terjadi|menghalangi/i.test(statement);
	if (scene === "phase") return c.has("light") && (c.has("orbit") || /position|posisi|angle|sudut/i.test(statement)) &&
		(c.has("phase") || /moon|bulan/i.test(statement));
	const causes = (["wave", "measurement", "spacing", "particle"] as const).filter(k => q.has(k));
	return c.has("bands") && c.has("slit") && (causes.length ? causes.every(k => c.has(k)) :
		c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle"));
}

export function eligible(question: string, evidence: Evidence[]) {
	const scene = capability(question);
	const supporting = scene ? evidence.filter(e => supports(scene, question, e.statement)) : [];
	const unavailable = !scene ? "The available 3D components cannot demonstrate this question." :
		!supporting.length ? "No imported Source explains this relationship yet." : undefined;
	return { scene, supporting, unavailable };
}

export function extract(graph: { propositions: GraphNode[]; chains: GraphChain[] }, sources: NotesSource[]) {
	const nodes = new Map(graph.propositions.map(n => [n.id, n]));
	const files = new Map(sources.map(s => [s.id, s]));
	const result: Evidence[] = [];
	function add(item: GraphNode | GraphChain, statement: string) {
		for (const id of new Set(item.provenance.map(p => p.chatId))) {
			const file = files.get(id);
			if (!file || !id.startsWith("src_")) continue;
			const source = file.filePath.split(/[\\/]/).at(-1);
			if (source) result.push({ sourceId: id, source, importedAt: file.importedAt, assertion: item.id, statement });
		}
	}
	for (const node of nodes.values()) add(node, node.statement);
	for (const chain of graph.chains) {
		const premises = chain.premises.map(id => nodes.get(id)?.statement);
		const conclusion = nodes.get(chain.conclusion)?.statement;
		if (conclusion && premises.length && premises.every(Boolean)) add(chain, premises.join(" + ") + " → " + conclusion);
	}
	return result;
}

export function sameEvidence(a: Evidence, b: Evidence) {
	return a.assertion === b.assertion && a.sourceId === b.sourceId && a.importedAt === b.importedAt && a.statement === b.statement;
}

export function search(cards: Card[], query: string) {
	const term = normalize(query);
	if (!term) return cards.filter(c => c.moduleId === pilot.moduleId || c.collected);
	const keys = concepts(query);
	function rank(card: Card) {
		const title = normalize(card.title), question = normalize(card.question);
		if (title === term || question === term) return 0;
		if (title.includes(term)) return 1;
		if (question.includes(term)) return 2;
		const topics = concepts(title + " " + question);
		if (card.scene === "interference") for (const key of ["slit", "particle", "wave", "measurement", "spacing"] as const) topics.add(key);
		else topics.add(card.scene);
		return [...keys].some(key => topics.has(key)) ? 2 : 3;
	}
	return cards.map(card => ({ card, rank: rank(card) })).filter(m => m.rank < 3)
		.sort((a, b) => a.rank - b.rank).map(m => m.card);
}

type Session = Pick<ChatListItem, "title" | "updatedAt">;
export function recent(sessions: Session[]) {
	return [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
}

export function topic(question: string, reason: string, cards: Card[], evidence: Evidence[]): Topic {
	const { unavailable } = eligible(question, evidence);
	const match = search(search(cards, ""), question)[0];
	return { question, reason, unavailable, match };
}

export function recommendations(sessions: Session[], nodes: GraphNode[], cards: Card[], evidence: Evidence[]) {
	const activity = [
		...recent(sessions).map(s => ({ question: s.title, time: s.updatedAt, reason: "From a recent Session" })),
		...nodes.map(n => ({ question: n.name, time: n.createdAt, reason: "From your knowledge graph" })),
	].sort((a, b) => b.time.localeCompare(a.time));
	const result: Topic[] = [];
	const seen = new Set<string>();
	for (const item of activity) {
		const key = normalize(item.question);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		result.push(topic(item.question, item.reason, cards, evidence));
		if (result.length === 5) break;
	}
	return result;
}
