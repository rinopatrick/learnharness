import { builtInCards, scenes, type Evidence, type Scene } from "./catalog.ts";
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

function makeBuiltIn(
	index: number,
	explanation: string,
	tour: { view: string; text: string }[],
): Definition {
	const card = builtInCards[index]!;
	const spec = scenes[card.scene];
	return {
		moduleId: card.moduleId,
		question: card.question,
		scene: card.scene,
		evidence: [],
		lesson: {
			title: card.title,
			components: spec.components,
			controls: spec.controls,
			explanation,
			tour,
			references: [],
		},
	};
}

export const builtInDefinitions: Record<string, Definition> = {
	"double-slit": makeBuiltIn(
		0,
		"Individual hits build bright and dark bands where the two waves reinforce or cancel. Measuring which slit the particle passes through removes those bands, leaving a broad diffraction pattern.",
		doubleSlitTour.map((text, i) => ({ text, view: ["Detector", "Slits", "Overview", "Detector"][i]! })),
	),
	"gradient-descent": makeBuiltIn(
		1,
		"Gradient descent moves downhill opposite the slope of the loss surface. Higher learning rates take larger steps that can overshoot steep valleys, while momentum carries velocity across flat regions and shallow bumps.",
		[
			{ view: "Overview", text: "Press Play simulation to watch the ball roll downhill along the ripples surface." },
			{ view: "Top", text: "Increase learning rate and compare whether the trajectory converges smoothly or overshoots." },
			{ view: "Slope", text: "Switch to the saddle surface and raise momentum to see how velocity escapes near-flat saddle regions." },
		],
	),
	"snell-optics": makeBuiltIn(
		2,
		"A light ray crossing between media bends toward or away from the normal according to Snell's law. When traveling from a higher refractive index into a lower one past the critical angle, the refracted ray disappears and all light reflects back inside.",
		[
			{ view: "Overview", text: "Observe the incident ray in the upper medium splitting into reflected and refracted rays." },
			{ view: "Interface", text: "Increase the incidence angle past 42 degrees to trigger total internal reflection." },
			{ view: "Side", text: "Raise the lower refractive index above the upper one and see how the ray bends toward the normal instead." },
		],
	),
	"vsepr-geometry": makeBuiltIn(
		3,
		"Electron domains around a central atom arrange themselves in 3D to minimize repulsion. Replacing bonding pairs with lone pairs keeps the electron geometry similar while changing the visible molecular shape, compressing bond angles, and altering polarity.",
		[
			{ view: "Overview", text: "Start with four bonding pairs and zero lone pairs to inspect a symmetric tetrahedral molecule." },
			{ view: "Equatorial", text: "Reduce bonding pairs to three and add one lone pair to form a polar trigonal pyramidal shape." },
			{ view: "Axial", text: "Try four bonding pairs with one or two lone pairs to see seesaw and square planar geometries." },
		],
	),
	"harmonic-oscillator": makeBuiltIn(
		4,
		"A spring pulls a displaced mass back toward equilibrium with a restoring force proportional to displacement. Stiffness and mass determine the natural oscillation frequency, while damping drains mechanical energy and shifts the motion from underdamped to critically damped or overdamped.",
		[
			{ view: "Overview", text: "Watch the 3D mass-spring exchange potential and kinetic energy while the chart traces displacement over time." },
			{ view: "Side", text: "Increase spring stiffness or reduce mass and notice how the natural frequency increases." },
			{ view: "Spring", text: "Raise damping until the regime changes from underdamped oscillations to critically damped decay." },
		],
	),
	"electric-field": makeBuiltIn(
		5,
		"Each point charge creates a 3D electric field pointing away from positive charges and toward negative charges. The net field at any location is the vector sum of every charge's contribution, shown both by the field grid and the test probe.",
		[
			{ view: "Overview", text: "Inspect the dipole field formed by opposite charges pointing from positive red to negative blue." },
			{ view: "Top", text: "Flip the second charge to positive so both charges repel and create a zero-field region between them." },
			{ view: "Probe", text: "Move the test probe along the axis to compare electric field strength and electric potential." },
		],
	),
	"linear-transforms": makeBuiltIn(
		6,
		"A 3D linear transformation maps the standard basis vectors to the columns of its matrix, stretching, shearing, or rotating space uniformly. The determinant equals the signed volume scale factor, flipping orientation when negative and collapsing volume to zero when singular.",
		[
			{ view: "Overview", text: "Compare the wireframe unit cube with the transformed parallelepiped and press Play simulation to morph between them." },
			{ view: "Top", text: "Adjust shear and rotation and notice that both preserve the determinant and volume." },
			{ view: "Axes", text: "Slide X scale to zero to collapse the cube, then past zero to invert orientation with a negative determinant." },
		],
	),
};

export const builtIn: Definition = builtInDefinitions["double-slit"]!;

export function safeText(value: unknown, max: number): value is string {
	return typeof value === "string" && !!value.trim() && value.length <= max &&
		!/(?:[a-z]+:\/\/|www\.|javascript:|data:|<[^>]*>|\x60|\]\(|\$\$|\\(?:frac|begin)|\b(?:eval|function|import)\s*\(|[{}=])/i.test(value);
}
function list(value: unknown, allowed: string[], max: number): value is string[] {
	return Array.isArray(value) && value.length > 0 && value.length <= max &&
		new Set(value).size === value.length && value.every(item => allowed.includes(item));
}

const sceneRequiredControl: Partial<Record<Scene, string>> = {
	shadow: "inclination",
	phase: "position",
	optics: "incidence",
	molecule: "bondingPairs",
};

export function validLesson(value: unknown, scene: Scene, labels: string[]): value is Lesson {
	const allowed = scenes[scene];
	const required = sceneRequiredControl[scene];
	return fields(value, ["title", "explanation", "components", "controls", "tour", "references"]) &&
		safeText(value.title, 100) && safeText(value.explanation, 1200) &&
		list(value.components, allowed.components, 8) && value.components.length === allowed.components.length &&
		list(value.controls, allowed.controls, 4) &&
		(!required || value.controls.includes(required)) &&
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
