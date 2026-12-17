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
	gradient: {
		label: "Gradient descent",
		description: "Change loss surface, learning rate and momentum to watch gradient descent navigate valleys and saddle points.",
		components: ["surface", "ball", "gradientVector"],
		controls: ["surface", "learningRate", "momentum"],
		views: ["Overview", "Top", "Slope"],
	},
	optics: {
		label: "Snell's law optics",
		description: "Change incidence angle and refractive indices across a boundary to explore refraction and total internal reflection.",
		components: ["medium1", "medium2", "incidentRay", "refractedRay", "reflectedRay"],
		controls: ["incidence", "n1", "n2"],
		views: ["Overview", "Interface", "Side"],
	},
	molecule: {
		label: "VSEPR molecular geometry",
		description: "Change bonding pairs and lone pairs around a central atom to see 3D electron-pair repulsion, bond angles and polarity.",
		components: ["centralAtom", "bonds", "lonePairs"],
		controls: ["bondingPairs", "lonePairs"],
		views: ["Overview", "Equatorial", "Axial"],
	},
	oscillator: {
		label: "Harmonic oscillator",
		description: "Change spring stiffness, mass and damping to compare underdamped, critically damped and overdamped harmonic motion.",
		components: ["anchor", "spring", "mass", "vectors"],
		controls: ["stiffness", "mass", "damping"],
		views: ["Overview", "Side", "Spring"],
	},
	fields: {
		label: "Electric field & charges",
		description: "Change two point charges, separation and a test probe to inspect 3D electric field vectors and electric potential.",
		components: ["charges", "fieldGrid", "probe"],
		controls: ["charge1", "charge2", "separation", "probeX"],
		views: ["Overview", "Top", "Probe"],
	},
	linear: {
		label: "3D linear transformations",
		description: "Change scaling, shear and rotation to see how a 3D matrix transforms basis vectors, volume and orientation.",
		components: ["unitCube", "transformedCube", "basisVectors"],
		controls: ["scaleX", "scaleY", "shearXY", "rotateZ"],
		views: ["Overview", "Top", "Axes"],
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

export const builtInCards: Card[] = [
	{
		moduleId: "double-slit",
		title: "Double-slit experiment",
		question: "How does measurement change an interference pattern?",
		scene: "interference",
		collected: false,
	},
	{
		moduleId: "gradient-descent",
		title: "Gradient descent",
		question: "How do learning rate and momentum affect gradient descent on a loss surface?",
		scene: "gradient",
		collected: false,
	},
	{
		moduleId: "snell-optics",
		title: "Snell's law & refraction",
		question: "When does light refract or undergo total internal reflection at a boundary?",
		scene: "optics",
		collected: false,
	},
	{
		moduleId: "vsepr-geometry",
		title: "VSEPR molecular geometry",
		question: "How do lone pairs and bonding pairs determine 3D molecular shape and bond angles?",
		scene: "molecule",
		collected: false,
	},
	{
		moduleId: "harmonic-oscillator",
		title: "Harmonic oscillator",
		question: "How do spring stiffness, mass, and damping change harmonic oscillation?",
		scene: "oscillator",
		collected: false,
	},
	{
		moduleId: "electric-field",
		title: "Electric field & charges",
		question: "How do two point charges shape the 3D electric field and electric potential?",
		scene: "fields",
		collected: false,
	},
	{
		moduleId: "linear-transforms",
		title: "Linear transformations",
		question: "How does a matrix transformation affect basis vectors, volume, and determinant?",
		scene: "linear",
		collected: false,
	},
];

export const pilot: Card = builtInCards[0]!;
const builtInIdSet = new Set(builtInCards.map(c => c.moduleId));

export function isBuiltIn(moduleId: unknown): boolean {
	return typeof moduleId === "string" && builtInIdSet.has(moduleId);
}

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
	gradOpt: {
		phrases: [
			"gradient descent", "penurunan gradien", "loss landscape", "loss surface", "fungsi rugi",
			"fungsi biaya", "cost function", "local minimum", "local minima", "saddle point",
			"titik pelana", "minimum lokal", "global minimum",
		],
		prefixes: ["gradien", "gradient", "optimiz", "optimasi", "backprop"],
	},
	gradRate: {
		phrases: ["learning rate", "laju belajar", "step size", "ukuran langkah"],
		prefixes: ["momentum", "converg", "konverg", "diverg", "overshoot"],
	},
	optics: {
		phrases: [
			"snell s law", "hukum snell", "hukum snellius", "total internal reflection",
			"pemantulan sempurna", "pemantulan total", "critical angle", "sudut kritis",
			"refractive index", "indeks bias", "angle of incidence", "sudut datang",
			"sudut bias", "pembiasan cahaya", "fiber optic", "serat optik",
		],
		exact: ["snell", "snellius"],
		prefixes: ["refract", "pembiasan", "membias", "dibiaskan", "prism", "prisma", "optic", "optik"],
	},
	opticsCause: {
		phrases: [
			"critical angle", "sudut kritis", "refractive index", "indeks bias",
			"angle of incidence", "sudut datang", "sudut bias", "batas medium",
			"total internal reflection", "pemantulan sempurna", "pemantulan total",
		],
		exact: ["medium", "normal", "boundary"],
		prefixes: ["inciden", "reflec", "pantul", "memantul", "dipantulkan", "kerapatan"],
	},
	vsepr: {
		phrases: [
			"molecular geometry", "molecular shape", "geometri molekul", "bentuk molekul",
			"bond angle", "sudut ikatan", "steric number", "bilangan sterik",
			"trigonal planar", "trigonal pyramidal", "trigonal bipyramidal",
			"square planar", "square pyramidal", "electron domain", "domain elektron",
			"bent molecule", "bent shape", "bentuk bengkok",
		],
		exact: ["vsepr", "seesaw"],
		prefixes: ["tetrahedr", "octahedr", "oktahedr"],
	},
	vseprPairs: {
		phrases: [
			"lone pair", "bonding pair", "pasangan elektron bebas", "pasangan elektron ikatan",
			"electron pair repulsion", "tolakan pasangan elektron", "bond angle", "sudut ikatan",
			"molecular polarity", "kepolaran molekul",
		],
		exact: ["peb", "pei"],
		prefixes: ["repuls", "tolakan", "polar"],
	},
	oscillator: {
		phrases: [
			"harmonic oscillator", "harmonic motion", "simple harmonic", "gerak harmonik",
			"osilator harmonik", "hooke s law", "hukum hooke", "mass spring", "pegas massa",
			"sistem pegas", "natural frequency", "frekuensi alami", "restoring force",
			"gaya pemulih", "spring constant", "konstanta pegas", "spring stiffness", "helical spring",
		],
		exact: ["hooke", "shm", "ghs"],
		prefixes: ["oscillat", "osilas", "pegas", "pendul", "bandul"],
	},
	damping: {
		phrases: [
			"critically damped", "teredam kritis", "terredam kritis",
			"damping ratio", "rasio redaman", "koefisien redaman",
		],
		prefixes: ["damp", "overdamp", "underdamp", "redam", "teredam", "stiff", "kekakuan", "resonanc", "resonans"],
	},
	emField: {
		phrases: [
			"electric field", "medan listrik", "electric potential", "potensial listrik",
			"coulomb s law", "hukum coulomb", "point charge", "muatan titik",
			"electric dipole", "dipol listrik", "test charge", "muatan uji",
			"field lines", "garis medan", "electrostatic force", "gaya elektrostatik", "gaya coulomb",
		],
		exact: ["coulomb"],
		prefixes: ["elektrostat", "electrostat", "muatan"],
	},
	emCause: {
		phrases: [
			"point charge", "muatan titik", "opposite charge", "like charge",
			"muatan positif", "muatan negatif", "electric dipole", "dipol listrik",
			"inverse square", "kuadrat terbalik", "test charge", "muatan uji",
		],
		prefixes: ["charge", "muatan", "potensial", "potential", "volt", "repel", "attract", "tarik", "tolak"],
	},
	linearAlg: {
		phrases: [
			"linear transformation", "transformasi linear", "transformasi matriks", "matrix transformation",
			"basis vector", "vektor basis", "unit cube", "kubus satuan",
			"shear matrix", "matriks geser", "rotation matrix", "matriks rotasi",
			"linear map", "pemetaan linear", "vektor eigen", "nilai eigen",
		],
		prefixes: ["determinan", "determinant", "eigenv", "matriks", "matrix", "matrices"],
	},
	linearOps: {
		phrases: [
			"basis vector", "vektor basis", "unit cube", "unit square",
			"flip orientation", "skala volume", "area scaling", "skala luas",
		],
		exact: ["volume", "singular", "collinear"],
		prefixes: ["shear", "geser", "determinan", "determinant", "scal", "skala", "rotat", "rotas", "transfor", "orienta"],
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
	if (c.has("optics") && !c.has("slit") && !c.has("bands")) return "optics";
	if (c.has("slit") || (c.has("bands") && (c.has("wave") || c.has("measurement") || c.has("spacing") || c.has("particle")))) return "interference";
	if (c.has("gradOpt") || (c.has("gradRate") && /loss|surface|minimum|minima|saddle|pelana|slope|lereng|rugi|biaya|cost/i.test(question))) return "gradient";
	if (c.has("vsepr") || (c.has("vseprPairs") && /molecul|molekul|atom|ikatan|bond|shape|geometri|vsepr/i.test(question))) return "molecule";
	if (c.has("oscillator") || (c.has("damping") && /spring|pegas|mass|massa|harmon|vibrat|getar|frequen|frekuens/i.test(question))) return "oscillator";
	if (c.has("emField")) return "fields";
	if ((c.has("linearAlg") && c.has("linearOps")) || /linear transformation|transformasi linear|matrix transformation|transformasi matriks|basis vector|vektor basis|determinant|determinan/i.test(question)) return "linear";
}

function relevantToScene(scene: Scene, text: string) {
	const c = concepts(text);
	if (scene === "shadow") return c.has("shadow") || c.has("tilt") || c.has("orbit") || (c.has("celestial") && c.has("alignment"));
	if (scene === "phase") return c.has("phase") || (c.has("light") && (c.has("orbit") || c.has("celestial"))) || (c.has("orbit") && c.has("celestial"));
	if (scene === "interference") return c.has("slit") || c.has("bands") || c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle");
	if (scene === "gradient") return c.has("gradOpt") || c.has("gradRate");
	if (scene === "optics") return c.has("optics") || c.has("opticsCause");
	if (scene === "molecule") return c.has("vsepr") || c.has("vseprPairs");
	if (scene === "oscillator") return c.has("oscillator") || c.has("damping");
	if (scene === "fields") return c.has("emField") || c.has("emCause");
	return c.has("linearAlg") || c.has("linearOps");
}

export function sceneCoreMatch(scene: Scene, text: string) {
	const c = concepts(text);
	if (scene === "shadow") return c.has("shadow") || c.has("tilt") || c.has("orbit") || c.has("celestial");
	if (scene === "phase") return c.has("phase") || c.has("light") || c.has("orbit") || c.has("celestial");
	if (scene === "interference") return c.has("slit") || c.has("bands") || c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle");
	if (scene === "gradient") return c.has("gradOpt") || c.has("gradRate");
	if (scene === "optics") return c.has("optics") || c.has("opticsCause");
	if (scene === "molecule") return c.has("vsepr") || c.has("vseprPairs");
	if (scene === "oscillator") return c.has("oscillator") || c.has("damping");
	if (scene === "fields") return c.has("emField") || c.has("emCause");
	return c.has("linearAlg") || c.has("linearOps");
}

// A local candidate needs both a controllable cause and an observed effect.
// The model must still explain the relationship and cite a current assertion.
export function supports(scene: Scene, question: string, statement: string) {
	const c = concepts(statement), q = concepts(question);
	if (scene === "shadow") return c.has("shadow") && c.has("tilt") && c.has("orbit") &&
		c.has("celestial") && c.has("alignment");
	if (scene === "phase") return c.has("light") && (c.has("orbit") || /position|posisi|angle|sudut/i.test(statement)) &&
		(c.has("phase") || c.has("celestial"));
	if (scene === "interference") {
		const causes = (["wave", "measurement", "spacing", "particle"] as const).filter(k => q.has(k));
		return c.has("bands") && c.has("slit") && (causes.length ? causes.every(k => c.has(k)) :
			c.has("wave") || c.has("spacing") || c.has("measurement") || c.has("particle"));
	}
	if (scene === "gradient") {
		return c.has("gradOpt") && (c.has("gradRate") || /minimum|minima|saddle|pelana|slope|lereng|loss|rugi|converg|konverg|overshoot|step|langkah/i.test(statement));
	}
	if (scene === "optics") {
		return c.has("optics") && (c.has("opticsCause") || /bend|membelok|normal|angle|sudut|glass|kaca|water|air|diamond|intan/i.test(statement));
	}
	if (scene === "molecule") {
		return (c.has("vsepr") || c.has("vseprPairs")) &&
			(c.has("vsepr") || /molecul|molekul|atom/i.test(statement)) &&
			(c.has("vseprPairs") || /angle|sudut|shape|geometri|bentuk|repuls|tolak|steric|sterik/i.test(statement));
	}
	if (scene === "oscillator") {
		return c.has("oscillator") && (c.has("damping") || /mass|massa|stiff|kaku|constant|konstanta|frequen|frekuens|period|periode|energy|energi|force|gaya|amplitud/i.test(statement));
	}
	if (scene === "fields") {
		return c.has("emField") && (c.has("emCause") || /distance|jarak|separat|vector|vektor|direction|arah|strength|kuat|magnitud|field|medan/i.test(statement));
	}
	return (c.has("linearAlg") || /matrix|matriks|vector|vektor|linear/i.test(statement)) &&
		c.has("linearOps") &&
		(c.has("linearAlg") || /determinant|determinan|basis|shear|geser|linear/i.test(statement));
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

const partialHint: Record<Scene, string> = {
	shadow: "Imported Sources mention lunar orbits or eclipses, but no Source connects orbital inclination to whether the Moon’s shadow reaches Earth yet.",
	phase: "Imported Sources mention the Moon or sunlight, but no Source connects orbital position to the visible illuminated phase yet.",
	interference: "Imported Sources mention waves or slits, but no Source connects the requested variable to the double-slit pattern yet.",
	gradient: "Imported Sources mention optimization or gradients, but no Source connects learning rate, momentum, or surface shape to convergence yet.",
	optics: "Imported Sources mention refraction or boundaries, but no Source connects incidence angle or refractive index to refraction or reflection yet.",
	molecule: "Imported Sources mention molecules or electron pairs, but no Source connects bonding and lone pairs to 3D geometry or bond angles yet.",
	oscillator: "Imported Sources mention springs or oscillations, but no Source connects stiffness, mass, or damping to the motion yet.",
	fields: "Imported Sources mention electric charges or fields, but no Source connects charges or separation to the electric field or potential yet.",
	linear: "Imported Sources mention matrices or vectors, but no Source connects a linear transformation to basis vectors, volume, or determinant yet.",
};

export function eligible(question: string, evidence: Evidence[], sessionTexts: string[] = []) {
	const scene = capability(question);
	if (!scene) {
		return {
			scene: undefined,
			supporting: [] as Evidence[],
			summary: undefined,
			unavailable: "Available 3D simulations cover interference, lunar shadows/phases, gradient descent, Snell's law optics, VSEPR molecules, harmonic oscillators, electric fields, and linear transformations, so they cannot demonstrate this question yet.",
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
		unavailable = partialHint[scene];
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

const allScenes = Object.keys(scenes) as Scene[];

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
		if (allScenes.some(sc => relevantToScene(sc, text))) score += 1;
		return { item, score, index };
	});
	scored.sort((a, b) => b.score - a.score || a.index - b.index);
	return scored.slice(0, limit).map(entry => entry.item);
}

export function sameEvidence(a: Evidence, b: Evidence) {
	return a.assertion === b.assertion && a.sourceId === b.sourceId && a.importedAt === b.importedAt && a.statement === b.statement;
}

const sceneSearchConcepts: Record<Scene, Concept[]> = {
	interference: ["slit", "particle", "wave", "measurement", "spacing", "bands"],
	shadow: ["shadow", "tilt", "orbit"],
	phase: ["phase", "light", "orbit"],
	gradient: ["gradOpt", "gradRate"],
	optics: ["optics", "opticsCause"],
	molecule: ["vsepr", "vseprPairs"],
	oscillator: ["oscillator", "damping"],
	fields: ["emField", "emCause"],
	linear: ["linearAlg", "linearOps"],
};

const STOPWORDS = new Set([
	"the", "and", "for", "are", "but", "not", "you", "all", "can", "was", "were", "has", "have", "had",
	"how", "why", "what", "when", "where", "which", "who", "does", "did", "with", "from", "that", "this",
	"these", "those", "into", "over", "under", "about", "across", "between", "through", "they", "their",
	"them", "our", "your", "its", "one", "two", "will", "would", "could", "should",
	"yang", "dan", "dari", "untuk", "pada", "dengan", "tidak", "bisa", "atau", "saat", "jika", "apa",
	"bagaimana", "kenapa", "mengapa", "oleh", "agar", "karena", "dalam", "sebagai", "terhadap", "adalah",
]);

function contentTokens(text: string) {
	return tokens(text).filter(w => w.length >= 3 && !STOPWORDS.has(w));
}

export function search(cards: Card[], query: string) {
	const term = normalize(query);
	if (!term) return cards.filter(c => isBuiltIn(c.moduleId) || c.collected);
	const keys = concepts(query);
	const queryWords = new Set(contentTokens(query));
	function rank(card: Card) {
		const title = normalize(card.title), question = normalize(card.question);
		if (title === term || question === term) return 0;
		if (title.includes(term)) return 1;
		if (question.includes(term)) return 2;
		const topics = concepts(title + " " + question);
		for (const key of sceneSearchConcepts[card.scene]) topics.add(key);
		if ([...keys].some(key => topics.has(key))) return 2;
		if (queryWords.size) {
			const cardWords = new Set(contentTokens(title + " " + question));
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

export interface ContextMatchResult {
	detectedScene?: Scene;
	sceneLabel?: string;
	suggestedQuery: string;
	matched: Card[];
	builtIns: Card[];
	topic: Topic | null;
}

function conciseQuery(raw: string, detectedScene?: Scene) {
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (!cleaned) return "";
	if (cleaned.length <= 120) return cleaned;
	const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0]?.trim() ?? "";
	if (firstSentence.length >= 8 && firstSentence.length <= 120) return firstSentence;
	if (detectedScene) return scenes[detectedScene].label;
	return cleaned.slice(0, 120).trim();
}

export function matchContext(
	query: string,
	cards: Card[],
	evidence: Evidence[],
	sessionTexts: string[] = [],
): ContextMatchResult {
	const trimmed = query.trim().slice(0, 4000);
	if (!trimmed) {
		return { detectedScene: undefined, sceneLabel: undefined, suggestedQuery: "", matched: [], builtIns: builtInCards, topic: null };
	}
	const detectedScene = capability(trimmed);
	const sceneLabel = detectedScene ? scenes[detectedScene].label : undefined;
	const suggestedQuery = conciseQuery(trimmed, detectedScene);
	const seen = new Set<string>();
	const matched: Card[] = [];
	const pushUnique = (card: Card) => {
		if (seen.has(card.moduleId) || matched.length >= 6) return;
		seen.add(card.moduleId);
		matched.push(card);
	};
	if (detectedScene) {
		for (const card of cards) if (card.scene === detectedScene && card.collected) pushUnique(card);
		for (const card of cards) if (card.scene === detectedScene && isBuiltIn(card.moduleId)) pushUnique(card);
		for (const card of cards) if (card.scene === detectedScene && !card.collected && !isBuiltIn(card.moduleId)) pushUnique(card);
	}
	for (const card of search(cards, suggestedQuery)) pushUnique(card);
	const topicResult = topic(suggestedQuery, "", cards, evidence, sessionTexts);
	return { detectedScene, sceneLabel, suggestedQuery, matched, builtIns: builtInCards, topic: topicResult };
}

export interface GraphOverviewResult {
	readyModules: Card[];
	readyToGenerate: Topic[];
	builtIns: Card[];
	stats: { sources: number; statements: number; propositions: number };
}

export function graphOverview(
	nodes: GraphNode[],
	cards: Card[],
	evidence: Evidence[],
	sessionTexts: string[] = [],
): GraphOverviewResult {
	const detectedScenes = new Set<Scene>();
	for (const node of nodes) {
		const sc = capability(node.name + " " + node.statement);
		if (sc) detectedScenes.add(sc);
	}
	for (const item of evidence) {
		const sc = capability(evidenceText(item));
		if (sc) detectedScenes.add(sc);
	}
	const readyModules: Card[] = [];
	const seenMod = new Set<string>();
	for (const card of cards) {
		if (!detectedScenes.has(card.scene) || seenMod.has(card.moduleId)) continue;
		if (card.collected || isBuiltIn(card.moduleId)) {
			seenMod.add(card.moduleId);
			readyModules.push(card);
		}
	}
	readyModules.sort((a, b) => Number(b.collected) - Number(a.collected));

	const sourceByAssertion = new Map(evidence.map(e => [e.assertion, e.source]));
	const sortedNodes = [...nodes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const readyToGenerate: Topic[] = [];
	const seenTopics = new Set<string>();
	for (const node of sortedNodes) {
		const key = normalize(node.name);
		if (!key || seenTopics.has(key)) continue;
		const reason = sourceByAssertion.has(node.id) ? "From " + sourceByAssertion.get(node.id)! : "From your knowledge graph";
		const entry = topic(node.name, reason, cards, evidence, sessionTexts);
		if (!entry.unavailable) {
			seenTopics.add(key);
			readyToGenerate.push(entry);
			if (readyToGenerate.length >= 8) break;
		}
	}

	return {
		readyModules,
		readyToGenerate,
		builtIns: builtInCards,
		stats: {
			sources: new Set(evidence.map(e => e.sourceId)).size,
			statements: evidence.length,
			propositions: nodes.length,
		},
	};
}
