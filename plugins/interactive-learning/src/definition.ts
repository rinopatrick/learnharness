import { scenes, pilot, type Evidence, type Scene } from "./catalog.ts";
import { doubleSlitTour } from "./double-slit.ts";
import { fields } from "./progress.ts";

export interface Lesson {
	title: string;
	explanation: string;
	components: string[];
	controls: string[];
	tour: { view: string; text: string }[];
	references: string[];
}
export interface Definition {
	moduleId: string;
	question: string;
	scene: Scene;
	lesson: Lesson;
	evidence: Evidence[];
}

export const builtIn: Definition = {
	moduleId: pilot.moduleId, question: pilot.question, scene: pilot.scene, evidence: [],
	lesson: {
		title: pilot.title, components: scenes.interference.components, controls: scenes.interference.controls,
		explanation: "Individual hits build bright and dark bands where the two waves reinforce or cancel. Measuring which slit the particle passes through removes those bands, leaving a broad diffraction pattern.",
		tour: doubleSlitTour.map((text, i) => ({ text, view: ["Detector", "Slits", "Overview", "Detector"][i]! })),
		references: [],
	},
};

export function safeText(value: unknown, max: number): value is string {
	return typeof value === "string" && !!value.trim() && value.length <= max &&
		!/(?:[a-z]+:\/\/|www\.|javascript:|data:|<[^>]*>|\x60|\]\(|\$\$|\\(?:frac|begin)|\b(?:eval|function|import)\s*\(|[{}=])/i.test(value);
}
function list(value: unknown, allowed: string[], max: number): value is string[] {
	return Array.isArray(value) && value.length > 0 && value.length <= max &&
		new Set(value).size === value.length && value.every(item => allowed.includes(item));
}

export function validLesson(value: unknown, scene: Scene, labels: string[]): value is Lesson {
	const allowed = scenes[scene];
	return fields(value, ["title", "explanation", "components", "controls", "tour", "references"]) &&
		safeText(value.title, 100) && safeText(value.explanation, 1200) &&
		list(value.components, allowed.components, 8) && value.components.length === allowed.components.length &&
		list(value.controls, allowed.controls, 4) &&
		(scene === "interference" || value.controls.includes(scene === "shadow" ? "inclination" : "position")) &&
		Array.isArray(value.tour) && value.tour.length >= 1 && value.tour.length <= 6 &&
		value.tour.every(step => fields(step, ["view", "text"]) && typeof step.view === "string" &&
			allowed.views.includes(step.view) && safeText(step.text, 300)) && list(value.references, labels, 5);
}

export function validDefinition(value: unknown): value is Definition {
	if (!fields(value, ["moduleId", "question", "scene", "lesson", "evidence"]) ||
		typeof value.moduleId !== "string" || !draftId(value.moduleId) ||
		typeof value.question !== "string" || !value.question.trim() ||
		typeof value.scene !== "string" || !Object.hasOwn(scenes, value.scene)) return false;
	const scene = value.scene as Scene;
	if (!Array.isArray(value.evidence) || !value.evidence.length || value.evidence.length > 5 ||
		!value.evidence.every(e => fields(e, ["sourceId", "source", "importedAt", "assertion", "statement"]) &&
			typeof e.sourceId === "string" && e.sourceId.startsWith("src_") &&
			typeof e.source === "string" && !!e.source.trim() &&
			typeof e.importedAt === "string" && !!e.importedAt.trim() &&
			typeof e.assertion === "string" && !!e.assertion.trim() &&
			typeof e.statement === "string" && !!e.statement.trim())) return false;
	return validLesson(value.lesson, scene, value.evidence.map((_, i) => "E" + (i + 1))) &&
		value.lesson.references.length === value.evidence.length;
}

export function draftId(value: string) {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
