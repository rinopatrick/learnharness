import type { GraphNode, GraphChain, NotesSource, ChatListItem } from "learnharness-plugin-api";

export const scenes = {
	interference: {
		label: "Double-slit interference",
		description: "Two slits and a detector. Compare wavelength, slit separation, particles and which-path measurement.",
		components: ["doubleSlit", "screen"],
		controls: ["particle", "wavelength", "separation", "whichPath"],
		views: ["Overview", "Slits", "Detector"],
	},
	shadow: {
		label: "Orbital shadow",
		description: "Change lunar orbital inclination and position to see whether the Moon’s shadow reaches Earth.",
		components: ["light", "body", "orbit", "shadow"],
		controls: ["inclination", "position"],
		views: ["Overview", "Orbit", "Observer"],
	},
	phase: {
		label: "Lunar phases",
		description: "Change lunar orbital position and inclination to observe the illuminated fraction visible from Earth.",
		components: ["light", "body", "orbit"],
		controls: ["position", "inclination"],
		views: ["Overview", "Orbit", "Observer"],
	},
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
	scene?: Scene;
	summary?: string;
	unavailable?: string;
	canCheckWithModel?: boolean;
	match?: Card;
}

export const pilot: Card = {
	moduleId: "double-slit", title: "Double-slit experiment", question: "How does measurement change an interference pattern?",
	scene: "interference", collected: false,
};

interface ConceptRule {
	phrases?: string[];
	exact?: string[];
	prefixes?: string[];
}

const conceptRules: Record<string, ConceptRule> = {
	slit: {
		phrases: [
			"double slit", "two slit", "celah ganda", "dua celah", "which path", "which slit",
			"young s experiment", "percobaan young", "eksperimen young", "interferensi celah",
		],
		exact: ["young", "youngs"],
		prefixes: ["slit", "celah", "antarcelah", "interferen", "diffrac", "difraksi", "diffraksi", "coheren", "koheren", "decoheren", "dekoheren"],
	},
	spacing: {
		phrases: ["slit spacing", "slit separation", "jarak antarcelah", "jarak celah", "jarak antar celah", "jarak kedua celah", "lebar celah"],
		prefixes: ["separat", "spacing", "antarcelah"],
	},
	wave: {
		phrases: ["panjang gelombang", "de broglie", "wave length"],
		exact: ["lambda"],
		prefixes: ["wavelength"],
	},
	measurement: {
		phrases: [
			"which path", "which slit", "informasi jalur", "jalur partikel", "path information",
			"path detector", "slit detector", "sensor celah", "detektor celah", "detektor jalur",
		],
		prefixes: ["measur", "pengukur", "mengukur", "diukur", "terukur", "decoheren", "dekoheren"],
	},
	particle: {
		phrases: ["wave particle", "gelombang partikel", "sifat partikel"],
		prefixes: ["photon", "foton", "electron", "elektron", "dualisme", "duality", "kuantum", "quantum"],
	},
	bands: {
		phrases: [
			"terang gelap", "bright dark", "pita terang", "pita gelap", "pola terang", "pola gelap", "pola pita",
			"bright band", "dark band", "bright fringe", "dark fringe", "jarak pita", "jarak antar pita",
			"constructive interference", "destructive interference", "interferensi konstruktif", "interferensi destruktif",
		],
		exact: ["band", "bands"],
		prefixes: ["fringe", "pita", "pola", "pattern", "interferen", "diffrac", "difraksi", "diffraksi", "konstruktif", "destruktif", "constructive", "destructive"],
	},
	shadow: {
		phrases: ["solar eclipse", "gerhana matahari", "moon shadow", "lunar shadow", "bayangan bulan"],
		prefixes: ["eclipse", "gerhana", "shadow", "bayangan", "umbra", "penumbra"],
	},
	tilt: {
		phrases: ["orbital plane", "bidang orbit", "bidang ekliptika", "sudut orbit", "sudut kemiringan"],
		exact: ["node", "nodes"],
		prefixes: ["tilt", "inclin", "kemiring", "miring", "inklinasi", "ecliptic", "ekliptika", "nodal"],
	},
	orbit: {
		phrases: ["lintasan bulan", "garis edar", "revolusi bulan", "mengelilingi bumi", "around earth", "revolve around"],
		prefixes: ["orbit", "lintasan", "revolusi", "revolv", "syzygy", "conjunction", "konjungsi"],
	},
	phase: {
		phrases: [
			"moon phase", "lunar phase", "phases of the moon", "fase bulan", "fase fase bulan",
			"new moon", "full moon", "quarter moon", "half moon", "waxing crescent", "waning crescent",
			"waxing gibbous", "waning gibbous", "bulan baru", "bulan purnama", "bulan sabit",
			"bulan separuh", "bulan cembung", "kuartal pertama", "kuartal ketiga",
		],
		prefixes: ["crescent", "sabit", "gibbous", "purnama", "waxing", "waning"],
	},
	light: {
		phrases: [
			"visible illuminated", "bagian terang", "sisi terang", "bagian yang disinari",
			"bagian tersinari", "terkena cahaya", "sinar matahari", "cahaya matahari",
		],
		exact: ["lit"],
		prefixes: ["illuminat", "sunlight", "sunlit", "cahaya", "sinar", "disinari", "tersinari", "diterangi", "menyinari", "terang"],
	},
	celestial: {
		exact: ["sun", "moon", "earth", "bumi", "bulan"],
		prefixes: ["lunar", "solar", "matahari", "bulannya", "buminya"],
	},
	alignment: {
		phrases: ["di atas", "di bawah", "tidak selalu", "tidak setiap", "tidak terjadi", "above or below", "north or south"],
		prefixes: [
			"miss", "reach", "align", "pass", "prevent", "avoid", "cast", "fall", "above", "below",
			"block", "cover", "shift", "meleset", "mengenai", "sejajar", "jatuh", "melewati",
			"mencapai", "melintas", "menghalangi", "menutupi", "selaras", "segaris", "terhalang",
		],
	},
};

type Concept = keyof typeof conceptRules;

const evidenceContext = new WeakMap<Evidence, string>();

export function normalize(text: string) {
	return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function tokens(text: string) {
	const norm = normalize(text);
	return norm ? norm.split(" ") : [];
}

function matchesPhrase(words: string[], phraseWords: string[]) {
	if (phraseWords.length > words.length) return false;
	const lastIdx = phraseWords.length - 1;
	for (let i = 0; i <= words.length - phraseWords.length; i++) {
		let ok = true;
		for (let j = 0; j < lastIdx; j++) {
			if (words[i + j] !== phraseWords[j]) { ok = false; break; }
		}
		if (!ok) continue;
		const tail = words[i + lastIdx]!;
		const expected = phraseWords[lastIdx]!;
		if (tail === expected || tail.startsWith(expected)) return true;
	}
	return false;
}

const compiledRules = (Object.keys(conceptRules) as Concept[]).map(key => {
	const rule = conceptRules[key]!;
	return {
		key,
		phrases: (rule.phrases ?? []).map(p => p.split(" ")),
		exact: new Set(rule.exact ?? []),
		prefixes: rule.prefixes ?? [],
	};
});

export function concepts(text: string) {
	const words = tokens(text);
	const matched = new Set<Concept>();
	if (!words.length) return matched;
	for (const rule of compiledRules) {
		if (rule.phrases.some(p => matchesPhrase(words, p)) ||
			words.some(w => rule.exact.has(w) || rule.prefixes.some(pre => w.startsWith(pre)))) {
			matched.add(rule.key);
		}
	}
	return matched;
}

export function evidenceText(item: Evidence) {
	return evidenceContext.get(item) ?? item.statement;
}

export function capability(question: string): Scene | undefined {
	const c = concepts(question);
	if (c.has("phase") && !c.has("shadow")) return "phase";
	if (c.has("shadow") && !/lunar eclipse|gerhana bulan|sundial|jam matahari/i.test(question) &&
		(/eclipse|gerhana|umbra|penumbra/i.test(question) || c.has("orbit") || c.has("tilt") || c.has("celestial"))) return "shadow";
	if (c.has("slit") || (c.has("bands") && (c.has("wave") || c.has("measurement") || c.has("spacing") || c.has("particle")))) return "interference";
}

function relevantToScene(scene: Scene, text: string) {
	const c = concepts(text);
	if (scene === "shadow") return c.has("shadow") || c.has("tilt") || c.has("orbit") || (c.has("celestial") && c.has("alignment"));
	if (scene === "phase") return c.has("phase") || (c.has("light") && (c.has("orbit") || c.has("celestial"))) || (c.has("orbit") && c.has("celestial"));
	return c.has("slit") || c.has("bands") || c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle");
}

export function sceneCoreMatch(scene: Scene, text: string) {
	const c = concepts(text);
	if (scene === "shadow") return c.has("shadow") || c.has("tilt") || c.has("orbit") || c.has("celestial");
	if (scene === "phase") return c.has("phase") || c.has("light") || c.has("orbit") || c.has("celestial");
	return c.has("slit") || c.has("bands") || c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle");
}

// A local candidate needs both a controllable cause and an observed effect.
// The model must still explain the relationship and cite a current assertion.
export function supports(scene: Scene, question: string, statement: string) {
	const c = concepts(statement), q = concepts(question);
	if (scene === "shadow") return c.has("shadow") && c.has("tilt") && c.has("orbit") &&
		c.has("celestial") && c.has("alignment");
	if (scene === "phase") return c.has("light") && (c.has("orbit") || /position|posisi|angle|sudut/i.test(statement)) &&
		(c.has("phase") || c.has("celestial"));
	const causes = (["wave", "measurement", "spacing", "particle"] as const).filter(k => q.has(k));
	return c.has("bands") && c.has("slit") && (causes.length ? causes.every(k => c.has(k)) :
		c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle"));
}

function minimalSourceSubset(scene: Scene, question: string, items: Evidence[]): Evidence[] {
	const direct = items.filter(e => supports(scene, question, evidenceText(e)));
	if (direct.length) return direct;
	const chosen: Evidence[] = [];
	const seenConcepts = new Set<Concept>();
	for (const item of items) {
		const itemConcepts = concepts(evidenceText(item));
		const addsNew = [...itemConcepts].some(k => !seenConcepts.has(k));
		if (addsNew) {
			chosen.push(item);
			for (const k of itemConcepts) seenConcepts.add(k);
			if (supports(scene, question, chosen.map(evidenceText).join(" ")) && chosen.length >= 2) break;
		}
		if (chosen.length >= 5) break;
	}
	return supports(scene, question, chosen.map(evidenceText).join(" ")) ? chosen : items.slice(0, 5);
}

function summarizeSupport(scene: Scene, supporting: Evidence[]) {
	const sources = [...new Set(supporting.map(e => e.source))];
	const count = supporting.length === 1 ? "1 statement" : supporting.length + " statements";
	const where = sources.length === 1 ? "in " + sources[0] : "across " + sources.length + " Sources";
	return "3D: " + scenes[scene].label + " · " + count + " " + where;
}

export function eligible(question: string, evidence: Evidence[], sessionTexts: string[] = []) {
	const scene = capability(question);
	if (!scene) {
		return {
			scene: undefined,
			supporting: [] as Evidence[],
			summary: undefined,
			unavailable: "Available 3D simulations cover double-slit interference and Earth–Moon shadows and phases, so they cannot demonstrate this question yet.",
			canCheckWithModel: evidence.length > 0,
		};
	}
	const direct = evidence.filter(e => supports(scene, question, evidenceText(e)));
	const seenKeys = new Set(direct.map(e => e.sourceId + "\0" + e.assertion));
	const supporting: Evidence[] = [...direct];

	// Same-Source composite support: atomic propositions from one imported Source
	// may express cause and effect across separate nodes without a GraphChain.
	const bySource = new Map<string, Evidence[]>();
	for (const item of evidence) {
		if (!relevantToScene(scene, evidenceText(item))) continue;
		let list = bySource.get(item.sourceId);
		if (!list) { list = []; bySource.set(item.sourceId, list); }
		list.push(item);
	}
	for (const group of bySource.values()) {
		if (group.length < 2) continue;
		if (!supports(scene, question, group.map(evidenceText).join(" "))) continue;
		for (const item of minimalSourceSubset(scene, question, group)) {
			const key = item.sourceId + "\0" + item.assertion;
			if (!seenKeys.has(key)) {
				seenKeys.add(key);
				supporting.push(item);
			}
		}
	}

	if (supporting.length) {
		return {
			scene,
			supporting,
			summary: summarizeSupport(scene, supporting),
			unavailable: undefined,
			canCheckWithModel: false,
		};
	}

	const sessionMatches = sessionTexts.filter(text => supports(scene, question, text)).length;
	let unavailable: string;
	if (sessionMatches > 0) {
		unavailable = "No imported Source explains this relationship yet (found " + sessionMatches + " related " +
			(sessionMatches === 1 ? "statement" : "statements") + " in your Sessions, which cannot substitute for an imported Source).";
	} else if (!evidence.length) {
		unavailable = "No imported Sources are in your graph yet. Import a Source note covering this topic, or continue in Teach.";
	} else if (bySource.size > 0) {
		unavailable = scene === "shadow" ?
			"Imported Sources mention lunar orbits or eclipses, but no Source connects orbital inclination to whether the Moon’s shadow reaches Earth yet." :
			scene === "phase" ?
				"Imported Sources mention the Moon or sunlight, but no Source connects orbital position to the visible illuminated phase yet." :
				"Imported Sources mention waves or slits, but no Source connects the requested variable to the double-slit pattern yet.";
	} else {
		unavailable = "No imported Source explains this relationship yet.";
	}

	return {
		scene,
		supporting: [] as Evidence[],
		summary: undefined,
		unavailable,
		canCheckWithModel: evidence.length > 0,
	};
}

export function extract(graph: { propositions: GraphNode[]; chains: GraphChain[] }, sources: NotesSource[]) {
	const nodes = new Map(graph.propositions.map(n => [n.id, n]));
	const files = new Map(sources.map(s => [s.id, s]));
	const result: Evidence[] = [];
	function add(item: GraphNode | GraphChain, statement: string, richText: string) {
		for (const id of new Set(item.provenance.map(p => p.chatId))) {
			const file = files.get(id);
			if (!file || !id.startsWith("src_")) continue;
			const source = file.filePath.split(/[\\/]/).at(-1);
			if (source) {
				const entry: Evidence = { sourceId: id, source, importedAt: file.importedAt, assertion: item.id, statement };
				evidenceContext.set(entry, richText);
				result.push(entry);
			}
		}
	}
	for (const node of nodes.values()) {
		const rich = [node.name, node.statement, ...(node.aliases ?? [])].filter(Boolean).join(" ");
		add(node, node.statement, rich);
	}
	for (const chain of graph.chains) {
		const premiseNodes = chain.premises.map(id => nodes.get(id));
		const conclusionNode = nodes.get(chain.conclusion);
		if (conclusionNode && premiseNodes.length && premiseNodes.every((n): n is GraphNode => Boolean(n))) {
			const statement = premiseNodes.map(n => n.statement).join(" + ") + " → " + conclusionNode.statement;
			const rich = [
				...premiseNodes.flatMap(n => [n.name, n.statement, ...(n.aliases ?? [])]),
				conclusionNode.name, conclusionNode.statement, ...(conclusionNode.aliases ?? []),
			].filter(Boolean).join(" ");
			add(chain, statement, rich);
		}
	}
	return result;
}

export function extractSessionTexts(graph: { propositions: GraphNode[]; chains: GraphChain[] }, sources: NotesSource[]) {
	const sourceIds = new Set(sources.map(s => s.id));
	const nodes = new Map(graph.propositions.map(n => [n.id, n]));
	const texts: string[] = [];
	const hasSource = (prov: { chatId: string }[]) => prov.some(p => p.chatId.startsWith("src_") && sourceIds.has(p.chatId));
	for (const node of nodes.values()) {
		if (!hasSource(node.provenance) && node.provenance.length > 0) {
			texts.push([node.name, node.statement, ...(node.aliases ?? [])].filter(Boolean).join(" "));
		}
	}
	for (const chain of graph.chains) {
		if (hasSource(chain.provenance) || !chain.provenance.length) continue;
		const premiseNodes = chain.premises.map(id => nodes.get(id));
		const conclusionNode = nodes.get(chain.conclusion);
		if (conclusionNode && premiseNodes.length && premiseNodes.every((n): n is GraphNode => Boolean(n))) {
			texts.push([
				...premiseNodes.flatMap(n => [n.name, n.statement, ...(n.aliases ?? [])]),
				conclusionNode.name, conclusionNode.statement, ...(conclusionNode.aliases ?? []),
			].filter(Boolean).join(" "));
		}
	}
	return texts;
}

export function rankEvidenceForQuestion(question: string, items: Evidence[], limit = 25) {
	const qConcepts = concepts(question);
	const qTokens = new Set(tokens(question).filter(t => t.length >= 3));
	const scored = items.map((item, index) => {
		const text = evidenceText(item);
		const itemConcepts = concepts(text);
		let score = 0;
		for (const k of qConcepts) if (itemConcepts.has(k)) score += 4;
		if (qTokens.size) {
			for (const tok of new Set(tokens(text))) {
				if (tok.length >= 3 && qTokens.has(tok)) score += 2;
			}
		}
		if (relevantToScene("interference", text) || relevantToScene("shadow", text) || relevantToScene("phase", text)) score += 1;
		return { item, score, index };
	});
	scored.sort((a, b) => b.score - a.score || a.index - b.index);
	return scored.slice(0, limit).map(entry => entry.item);
}

export function sameEvidence(a: Evidence, b: Evidence) {
	return a.assertion === b.assertion && a.sourceId === b.sourceId && a.importedAt === b.importedAt && a.statement === b.statement;
}

export function search(cards: Card[], query: string) {
	const term = normalize(query);
	if (!term) return cards.filter(c => c.moduleId === pilot.moduleId || c.collected);
	const keys = concepts(query);
	const queryWords = new Set(tokens(query).filter(w => w.length >= 3));
	function rank(card: Card) {
		const title = normalize(card.title), question = normalize(card.question);
		if (title === term || question === term) return 0;
		if (title.includes(term)) return 1;
		if (question.includes(term)) return 2;
		const topics = concepts(title + " " + question);
		if (card.scene === "interference") for (const key of ["slit", "particle", "wave", "measurement", "spacing", "bands"] as const) topics.add(key);
		else topics.add(card.scene);
		if ([...keys].some(key => topics.has(key))) return 2;
		if (queryWords.size) {
			const cardWords = new Set(tokens(title + " " + question));
			if ([...queryWords].some(w => cardWords.has(w))) return 2.5;
		}
		return 3;
	}
	return cards.map(card => ({ card, rank: rank(card) })).filter(m => m.rank < 3)
		.sort((a, b) => a.rank - b.rank).map(m => m.card);
}

type Session = Pick<ChatListItem, "title" | "updatedAt">;
export function recent(sessions: Session[]) {
	return [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
}

export function topic(question: string, reason: string, cards: Card[], evidence: Evidence[], sessionTexts: string[] = []): Topic {
	const { scene, summary, unavailable, canCheckWithModel } = eligible(question, evidence, sessionTexts);
	const match = search(search(cards, ""), question)[0];
	return { question, reason, scene, summary, unavailable, canCheckWithModel, match };
}

export function recommendations(
	sessions: Session[],
	nodes: GraphNode[],
	cards: Card[],
	evidence: Evidence[],
	sessionTexts: string[] = [],
) {
	const sourceByAssertion = new Map(evidence.map(e => [e.assertion, e.source]));
	const activity = [
		...recent(sessions).map(s => ({ question: s.title, time: s.updatedAt, reason: "From a recent Session" })),
		...nodes.map(n => {
			const sourceName = sourceByAssertion.get(n.id);
			return {
				question: n.name,
				time: n.createdAt,
				reason: sourceName ? "From " + sourceName : "From your knowledge graph",
			};
		}),
	].sort((a, b) => b.time.localeCompare(a.time));

	const candidates: { entry: Topic; tier: number; time: string }[] = [];
	const seen = new Set<string>();
	for (const item of activity) {
		const key = normalize(item.question);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		const entry = topic(item.question, item.reason, cards, evidence, sessionTexts);
		const tier = !entry.unavailable ? (entry.match ? 1 : 0) : (entry.scene ? 2 : 3);
		candidates.push({ entry, tier, time: item.time });
	}
	candidates.sort((a, b) => a.tier - b.tier || b.time.localeCompare(a.time));
	return candidates.slice(0, 5).map(c => c.entry);
}
