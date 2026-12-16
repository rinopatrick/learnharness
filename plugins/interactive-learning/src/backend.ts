import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { eligible, extract, pilot, recent, recommendations, sameEvidence, scenes, search, supports, topic, type Card, type Scene } from "./catalog.ts";
import { builtIn, draftId, safeText, validDefinition, type Definition } from "./definition.ts";
import { contextEvidence, infer, parseLesson, parseSuggestions, requiredControls } from "./inference.ts";
import { fields, validSlitProgress, validTour, type SlitProgress, type Tour } from "./progress.ts";
import { record } from "./records.ts";

export interface OrbitProgress {
	moduleId: string;
	tour: Tour;
	inclination: number;
	position: number;
}
export type Progress = SlitProgress | OrbitProgress;

function compatible(def: Definition, value: unknown): value is Progress {
	const steps = def.lesson.tour.length;
	if (def.scene === "interference") return validSlitProgress(value, def.moduleId, steps);
	return fields(value, ["moduleId", "tour", "inclination", "position"]) && value.moduleId === def.moduleId &&
		validTour(value.tour, steps) && typeof value.inclination === "number" && value.inclination >= 0 && value.inclination <= 10 &&
		typeof value.position === "number" && value.position >= 0 && value.position <= 360;
}

export function activate(ctx: PluginBackendContext) {
	const dir = ctx.dataDirectory, definitions = join(dir, "definitions");
	const collection = record(dir, "collection", (v): v is string[] => Array.isArray(v) &&
		v.every(id => typeof id === "string" && draftId(id)));
	const definition = (id: string) => record(definitions, id, (v): v is Definition => validDefinition(v) && v.moduleId === id);
	const progress = (def: Definition) => record(join(dir, "progress"), def.moduleId, (v): v is Progress => compatible(def, v));
	function lookup(id: unknown) {
		if (id === pilot.moduleId) return builtIn;
		if (typeof id === "string" && draftId(id)) return definition(id).read()?.value;
	}
	function catalog(): Card[] {
		const cards = [pilot];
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
	const evidence = (graph = ctx.learning.graph()) => extract(graph, ctx.learning.readGraphFile("sources.json"));
	ctx.handle("search", input => {
		if (typeof input !== "string") throw new Error("Invalid question.");
		const cards = catalog(), graph = ctx.learning.graph(), items = evidence(graph);
		const trimmed = input.trim();
		return {
			cards: search(cards, input),
			drafts: trimmed ? [] : cards.filter(c => c.moduleId !== pilot.moduleId && !c.collected),
			topics: trimmed ? [topic(input, "", cards, items)] :
				recommendations(ctx.learning.listSessions(), graph.propositions, cards, items),
		};
	});
	ctx.handle("open", id => {
		const def = lookup(id);
		if (!def) return null;
		const saved = progress(def).read();
		const current = def.evidence.length ? evidence() : [];
		return { def, revision: saved?.revision ?? 0, progress: saved?.value ?? null,
			collected: def !== builtIn && !!collection.read()?.value.includes(def.moduleId),
			available: def.evidence.map(e => current.some(c => sameEvidence(e, c))) };
	});
	ctx.handle("add", id => {
		if (id === pilot.moduleId) throw new Error("Built-in modules are always available.");
		if (typeof id !== "string" || !draftId(id) || !lookup(id)) throw new Error("Module not found.");
		const saved = collection.read();
		if (!saved?.value.includes(id)) collection.write(saved?.revision ?? 0, [...(saved?.value ?? []), id]);
		return true;
	});
	ctx.handle("removeFromCollection", id => {
		if (id === pilot.moduleId) throw new Error("Built-in modules cannot be removed.");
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
		if (input.moduleId === pilot.moduleId) throw new Error("Built-in modules cannot be renamed.");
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
		if (id === pilot.moduleId) throw new Error("Built-in modules cannot be deleted.");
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
		question?: string; titles: string[]; controller: AbortController; result?: Promise<unknown>;
	}>();
	ctx.handle("review", input => {
		if (!fields(input, ["question"]) || (input.question !== undefined &&
			(typeof input.question !== "string" || !input.question.trim()))) throw new Error("Invalid review.");
		const titles = recent(ctx.learning.listSessions()).map(s => s.title);
		const id = randomUUID();
		requests.set(id, { question: input.question, titles, controller: new AbortController() });
		return { id, titles, checked: input.question === undefined };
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
		const { question, titles, controller } = request;
		const selected: unknown[] = input.selected;
		if (!selected.every(i => typeof i === "number" && Number.isInteger(i) && i >= 0 && i < titles.length)) throw new Error("Invalid title selection.");
		const sessionTitles = titles.filter((_, i) => selected.includes(i));
		const signal = AbortSignal.any([ctx.signal, controller.signal]);
		request.result ??= (async () => {
			signal.throwIfAborted();
			const items = evidence();
			if (!question) {
				const cards = search(catalog(), "");
				const relevant = items.filter(item => (Object.keys(scenes) as Scene[]).some(key => supports(key, "", item.statement)));
				const answer = await infer(ctx, signal, { sessionTitles, evidence: contextEvidence(relevant),
					modules: cards.map(c => c.title) });
				const current = evidence();
				return { topics: parseSuggestions(answer).map(s => topic(s.question, s.reason, cards, current)) };
			}
			const { scene, supporting, unavailable } = eligible(question, items);
			if (!scene || unavailable) throw new Error(unavailable);
			const response = await infer(ctx, signal, { question, sessionTitles, evidence: contextEvidence(supporting),
				simulation: scene === "interference" ? "Two slits and a detector. Compare wavelength, slit separation, particles and which-path measurement." :
					scene === "shadow" ? "Change lunar orbital inclination to see whether the Moon’s shadow reaches Earth." :
					"Change lunar orbital position to observe the illuminated fraction visible from Earth.",
				...scenes[scene], requiredControls: requiredControls(scene, question) }, scene);
			const parsed = parseLesson(response, scene, question, supporting);
			const current = evidence();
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
