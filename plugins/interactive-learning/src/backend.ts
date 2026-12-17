import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import {
	builtInCards, eligible, evidenceText, extract, extractSessionTexts, graphOverview, isBuiltIn,
	matchContext, rankEvidenceForQuestion, recent, recommendations, sameEvidence, sceneCoreMatch,
	scenes, search, topic, type Card, type Scene,
} from "./catalog.ts";
import { challengesForModule } from "./challenges.ts";
import { builtInDefinitions, draftId, safeText, validDefinition, type Definition } from "./definition.ts";
import {
	contextEvidence, infer, inferModelCheck, parseLesson, parseModelCheckedLesson,
	parseSuggestions, requiredControls,
} from "./inference.ts";
import { fields, optionalCompletedChallenges, validSlitProgress, validTour, type SlitProgress, type Tour } from "./progress.ts";
import { record } from "./records.ts";
import { validFieldsProgress, type FieldsProgress } from "./sims/fields.ts";
import { validGradientProgress, type GradientProgress } from "./sims/gradient.ts";
import { validLinearProgress, type LinearProgress } from "./sims/linear.ts";
import { validMoleculeProgress, type MoleculeProgress } from "./sims/molecule.ts";
import { validOpticsProgress, type OpticsProgress } from "./sims/optics.ts";
import { validOscillatorProgress, type OscillatorProgress } from "./sims/oscillator.ts";

export interface OrbitProgress {
	moduleId: string;
	tour: Tour;
	inclination: number;
	position: number;
	completedChallenges?: string[];
}
export type Progress =
	| SlitProgress
	| OrbitProgress
	| GradientProgress
	| OpticsProgress
	| MoleculeProgress
	| OscillatorProgress
	| FieldsProgress
	| LinearProgress;

function compatible(def: Definition, value: unknown): value is Progress {
	const steps = def.lesson.tour.length;
	let valid = false;
	if (def.scene === "interference") valid = validSlitProgress(value, def.moduleId, steps);
	else if (def.scene === "shadow" || def.scene === "phase") {
		valid = fields(value, ["moduleId", "tour", "inclination", "position", "completedChallenges"]) && value.moduleId === def.moduleId &&
			validTour(value.tour, steps) && optionalCompletedChallenges(value.completedChallenges) &&
			typeof value.inclination === "number" && value.inclination >= 0 && value.inclination <= 10 &&
			typeof value.position === "number" && value.position >= 0 && value.position <= 360;
	} else if (def.scene === "gradient") valid = validGradientProgress(value, def.moduleId, steps);
	else if (def.scene === "optics") valid = validOpticsProgress(value, def.moduleId, steps);
	else if (def.scene === "molecule") valid = validMoleculeProgress(value, def.moduleId, steps);
	else if (def.scene === "oscillator") valid = validOscillatorProgress(value, def.moduleId, steps);
	else if (def.scene === "fields") valid = validFieldsProgress(value, def.moduleId, steps);
	else valid = validLinearProgress(value, def.moduleId, steps);
	if (!valid) return false;
	const completed = (value as Progress).completedChallenges;
	if (!completed?.length) return true;
	const allowed = new Set(challengesForModule(def.scene, def.lesson.controls).map(c => c.id));
	return completed.every(id => allowed.has(id));
}

export function activate(ctx: PluginBackendContext) {
	const dir = ctx.dataDirectory, definitions = join(dir, "definitions");
	const collection = record(dir, "collection", (v): v is string[] => Array.isArray(v) &&
		v.every(id => typeof id === "string" && draftId(id)));
	const definition = (id: string) => record(definitions, id, (v): v is Definition => validDefinition(v) && v.moduleId === id);
	const progress = (def: Definition) => record(join(dir, "progress"), def.moduleId, (v): v is Progress => compatible(def, v));
	function lookup(id: unknown) {
		if (typeof id === "string" && isBuiltIn(id)) return builtInDefinitions[id];
		if (typeof id === "string" && draftId(id)) return definition(id).read()?.value;
	}
	function catalog(): Card[] {
		const cards = [...builtInCards];
		if (!existsSync(definitions)) return cards;
		const members = collection.read()?.value ?? [];
		const memberSet = new Set(members);
		const collectedOrder = new Map(members.map((id, index) => [id, index]));
		const ids = new Set(readdirSync(definitions).map(f => f.replace(/\.json(?:\.bak)?$/, "")).filter(draftId));
		const found: Card[] = [];
		for (const id of ids) {
			const def = lookup(id);
			if (def) found.push({ moduleId: id, title: def.lesson.title, question: def.question, scene: def.scene, collected: memberSet.has(id) });
		}
		found.sort((a, b) => {
			const ai = collectedOrder.get(a.moduleId), bi = collectedOrder.get(b.moduleId);
			if (ai !== undefined && bi !== undefined) return ai - bi;
			if (ai !== undefined) return -1;
			if (bi !== undefined) return 1;
			return a.title.localeCompare(b.title) || a.moduleId.localeCompare(b.moduleId);
		});
		return [...cards, ...found];
	}
	function loadEvidence(graph = ctx.learning.graph()) {
		const sources = ctx.learning.readGraphFile("sources.json");
		return { items: extract(graph, sources), sessionTexts: extractSessionTexts(graph, sources) };
	}
	ctx.handle("search", input => {
		if (typeof input !== "string") throw new Error("Invalid question.");
		const cards = catalog(), graph = ctx.learning.graph();
		const { items, sessionTexts } = loadEvidence(graph);
		const trimmed = input.trim();
		return {
			cards: search(cards, input),
			drafts: trimmed ? [] : cards.filter(c => !isBuiltIn(c.moduleId) && !c.collected),
			topics: trimmed ? [topic(input, "", cards, items, sessionTexts)] :
				recommendations(ctx.learning.listSessions(), graph.propositions, cards, items, sessionTexts),
		};
	});
	ctx.handle("matchContext", input => {
		if (!fields(input, ["query"]) || typeof input.query !== "string") throw new Error("Invalid context query.");
		const cards = catalog(), graph = ctx.learning.graph();
		const { items, sessionTexts } = loadEvidence(graph);
		return matchContext(input.query, cards, items, sessionTexts);
	});
	ctx.handle("graphOverview", () => {
		const cards = catalog(), graph = ctx.learning.graph();
		const { items, sessionTexts } = loadEvidence(graph);
		return graphOverview(graph.propositions, cards, items, sessionTexts);
	});
	ctx.handle("open", id => {
		const def = lookup(id);
		if (!def) return null;
		const saved = progress(def).read();
		const current = def.evidence.length ? loadEvidence().items : [];
		return { def, revision: saved?.revision ?? 0, progress: saved?.value ?? null,
			collected: !isBuiltIn(def.moduleId) && !!collection.read()?.value.includes(def.moduleId),
			available: def.evidence.map(e => current.some(c => sameEvidence(e, c))) };
	});
	ctx.handle("add", id => {
		if (isBuiltIn(id)) throw new Error("Built-in modules are always available.");
		if (typeof id !== "string" || !draftId(id) || !lookup(id)) throw new Error("Module not found.");
		const saved = collection.read();
		if (!saved?.value.includes(id)) collection.write(saved?.revision ?? 0, [...(saved?.value ?? []), id]);
		return true;
	});
	ctx.handle("removeFromCollection", id => {
		if (isBuiltIn(id)) throw new Error("Built-in modules cannot be removed.");
		if (typeof id !== "string" || !draftId(id) || !lookup(id)) throw new Error("Module not found.");
		const saved = collection.read();
		if (saved?.value.includes(id)) {
			collection.write(saved.revision, saved.value.filter(item => item !== id));
		}
		return true;
	});
	ctx.handle("rename", input => {
		if (!fields(input, ["moduleId", "title"]) || typeof input.moduleId !== "string" || typeof input.title !== "string") {
			throw new Error("Invalid rename request.");
		}
		if (isBuiltIn(input.moduleId)) throw new Error("Built-in modules cannot be renamed.");
		if (!draftId(input.moduleId)) throw new Error("Module not found.");
		const title = input.title.trim();
		if (!safeText(title, 100)) throw new Error("Title must be 1–100 characters without links, code, or formulas.");
		const store = definition(input.moduleId);
		const current = store.read();
		if (!current) throw new Error("Module not found.");
		if (current.value.lesson.title === title) return { title };
		store.write(current.revision, { ...current.value, lesson: { ...current.value.lesson, title } });
		return { title };
	});
	ctx.handle("delete", id => {
		if (isBuiltIn(id)) throw new Error("Built-in modules cannot be deleted.");
		if (typeof id !== "string" || !draftId(id)) throw new Error("Module not found.");
		const store = definition(id);
		const current = store.read();
		if (!current) throw new Error("Module not found.");
		const saved = collection.read();
		if (saved?.value.includes(id)) {
			collection.write(saved.revision, saved.value.filter(item => item !== id));
		}
		store.remove();
		progress(current.value).remove();
		return true;
	});
	ctx.handle("save", input => {
		if (!fields(input, ["moduleId", "revision", "progress"])) throw new Error("Invalid save.");
		const def = lookup(input.moduleId);
		if (!def || typeof input.revision !== "number" || !compatible(def, input.progress)) throw new Error("Invalid progress.");
		return progress(def).write(input.revision, input.progress).revision;
	});

	// A review freezes title strings. Only the selected indices are accepted
	// from the UI, so a renamed or newly active Session cannot be substituted.
	const requests = new Map<string, {
		question?: string; modelCheck: boolean; titles: string[]; controller: AbortController; result?: Promise<unknown>;
	}>();
	ctx.handle("review", input => {
		if (!fields(input, ["question", "modelCheck"]) ||
			(input.question !== undefined && (typeof input.question !== "string" || !input.question.trim())) ||
			(input.modelCheck !== undefined && typeof input.modelCheck !== "boolean")) throw new Error("Invalid review.");
		const modelCheck = Boolean(input.modelCheck);
		if (modelCheck) {
			if (!input.question) throw new Error("Invalid review.");
			if (!loadEvidence().items.length) throw new Error("No imported Sources are available to check.");
		}
		const titles = recent(ctx.learning.listSessions()).map(s => s.title);
		const id = randomUUID();
		requests.set(id, { question: input.question, modelCheck, titles, controller: new AbortController() });
		return { id, titles, checked: input.question === undefined, modelCheck };
	});
	ctx.handle("cancel", id => {
		if (typeof id === "string") {
			requests.get(id)?.controller.abort();
			requests.delete(id);
		}
		return true;
	});
	ctx.handle("submit", input => {
		if (!fields(input, ["id", "selected"]) || typeof input.id !== "string" || !Array.isArray(input.selected)) throw new Error("Invalid request.");
		const request = requests.get(input.id);
		if (!request) throw new Error("Review the Session titles again.");
		const { question, modelCheck, titles, controller } = request;
		const selected: unknown[] = input.selected;
		if (!selected.every(i => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < titles.length)) throw new Error("Invalid title selection.");
		const sessionTitles = titles.filter((_, i) => selected.includes(i));
		const signal = AbortSignal.any([ctx.signal, controller.signal]);
		request.result ??= (async () => {
			signal.throwIfAborted();
			const { items, sessionTexts } = loadEvidence();
			if (!question) {
				const cards = search(catalog(), "");
				const relevant = items.filter(item =>
					(Object.keys(scenes) as Scene[]).some(key => sceneCoreMatch(key, evidenceText(item)))).slice(0, 25);
				const answer = await infer(ctx, signal, { sessionTitles, evidence: contextEvidence(relevant),
					modules: cards.map(c => c.title) });
				const current = loadEvidence();
				return { topics: parseSuggestions(answer).map(s => topic(s.question, s.reason, cards, current.items, current.sessionTexts)) };
			}
			let scene: Scene;
			let parsed: ReturnType<typeof parseLesson>;
			if (modelCheck) {
				if (!items.length) throw new Error("No imported Sources are available to check.");
				const candidates = rankEvidenceForQuestion(question, items, 25);
				const availableSimulations = (Object.keys(scenes) as Scene[]).map(key => ({
					scene: key,
					description: scenes[key].description,
					components: scenes[key].components,
					controls: scenes[key].controls,
					views: scenes[key].views,
				}));
				const response = await inferModelCheck(ctx, signal, {
					question, sessionTitles, evidence: contextEvidence(candidates), availableSimulations,
				});
				const matched = parseModelCheckedLesson(response, question, candidates);
				scene = matched.scene;
				parsed = { lesson: matched.lesson, evidence: matched.evidence };
			} else {
				const match = eligible(question, items, sessionTexts);
				if (!match.scene || match.unavailable) throw new Error(match.unavailable);
				scene = match.scene;
				const supporting = rankEvidenceForQuestion(question, match.supporting, 25);
				const response = await infer(ctx, signal, {
					question, sessionTitles, evidence: contextEvidence(supporting),
					simulation: scenes[scene].description,
					components: scenes[scene].components,
					controls: scenes[scene].controls,
					views: scenes[scene].views,
					requiredControls: requiredControls(scene, question),
				}, scene);
				parsed = parseLesson(response, scene, question, supporting);
			}
			const current = loadEvidence().items;
			if (!parsed.evidence.every(e => current.some(c => sameEvidence(e, c)))) throw new Error("The supporting Source changed. Review your question again.");
			signal.throwIfAborted();
			const moduleId = randomUUID();
			definition(moduleId).write(0, { moduleId, question, scene, ...parsed });
			return { moduleId };
		})();
		return request.result;
	});
	return () => {
		for (const request of requests.values()) request.controller.abort();
		requests.clear();
	};
}
