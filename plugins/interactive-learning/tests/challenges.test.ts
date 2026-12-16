import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate, type Progress } from "../src/backend.ts";
import { scenes, type Scene } from "../src/catalog.ts";
import { allChallenges, challengesForModule } from "../src/challenges.ts";
import { initialSettings, newPattern } from "../src/double-slit.ts";
import { initialFields } from "../src/sims/fields.ts";
import { initialGradient } from "../src/sims/gradient.ts";
import { initialLinear } from "../src/sims/linear.ts";
import { initialMolecule } from "../src/sims/molecule.ts";
import { initialOptics } from "../src/sims/optics.ts";
import { initialOscillator } from "../src/sims/oscillator.ts";

const tour = { status: "free" as const, step: 0 };

test("all 9 simulation scenes have valid curated Predict → Test challenges", () => {
	const ids = new Set<string>();
	for (const ch of allChallenges) {
		assert.match(ch.id, /^[a-z0-9-]+$/);
		assert.ok(!ids.has(ch.id), "Duplicate challenge id: " + ch.id);
		ids.add(ch.id);
		const spec = scenes[ch.scene];
		assert.ok(spec, "Unknown scene: " + ch.scene);
		assert.equal(ch.choices.length, 3);
		assert.equal(new Set(ch.choices).size, 3);
		assert.ok(ch.correctIndex >= 0 && ch.correctIndex <= 2);
		assert.ok(ch.prompt.trim().length > 0 && ch.instruction.trim().length > 0 && ch.explanation.trim().length > 0);
		if (ch.view) assert.ok(spec.views.includes(ch.view), `Invalid view ${ch.view} for ${ch.id}`);
		for (const ctrl of ch.requiredControls) {
			assert.ok(spec.controls.includes(ctrl), `Invalid control ${ctrl} for ${ch.id}`);
		}
	}
	for (const scene of Object.keys(scenes) as Scene[]) {
		const list = challengesForModule(scene, scenes[scene].controls);
		assert.ok(list.length >= 2, `Expected at least 2 challenges for ${scene}, got ${list.length}`);
	}
	// Control filtering keeps only challenges supported by enabled lesson controls.
	const waveOnly = challengesForModule("interference", ["wavelength"]);
	assert.deepEqual(waveOnly.map(c => c.id), ["interference-wavelength"]);
});

test("deterministic challenge predicates verify target 3D states and reject contrasting states", () => {
	const byId = new Map(allChallenges.map(c => [c.id, c]));
	const slit = (changes: Partial<typeof initialSettings>): Progress => ({
		moduleId: "double-slit", tour, detector: { active: newPattern({ ...initialSettings, ...changes }) },
	});

	assert.equal(byId.get("interference-wavelength")!.verify(slit({ wavelengthNm: 550 })), false);
	assert.equal(byId.get("interference-wavelength")!.verify(slit({ wavelengthNm: 660 })), true);
	assert.equal(byId.get("interference-particle")!.verify(slit({ particle: "photon" })), false);
	assert.equal(byId.get("interference-particle")!.verify(slit({ particle: "electron" })), true);
	assert.equal(byId.get("interference-which-path")!.verify(slit({ whichPath: false })), false);
	assert.equal(byId.get("interference-which-path")!.verify(slit({ whichPath: true })), true);

	const orb = (inclination: number, position: number): Progress => ({ moduleId: "m", tour, inclination, position });
	assert.equal(byId.get("shadow-zero-tilt")!.verify(orb(5, 0)), false);
	assert.equal(byId.get("shadow-zero-tilt")!.verify(orb(0, 0)), true);
	assert.equal(byId.get("shadow-tilted")!.verify(orb(0, 0)), false);
	assert.equal(byId.get("shadow-tilted")!.verify(orb(5, 0)), true);
	assert.equal(byId.get("phase-full-moon")!.verify(orb(5, 0)), false);
	assert.equal(byId.get("phase-full-moon")!.verify(orb(5, 180)), true);
	assert.equal(byId.get("phase-quarter")!.verify(orb(5, 0)), false);
	assert.equal(byId.get("phase-quarter")!.verify(orb(5, 90)), true);

	assert.equal(byId.get("gradient-converge-bowl")!.verify(initialGradient("g", tour, "bowl")), false);
	assert.equal(byId.get("gradient-converge-bowl")!.verify({ ...initialGradient("g", tour, "bowl"), x: 0.2, z: 0.2, step: 8 }), true);
	assert.equal(byId.get("gradient-high-lr")!.verify({ ...initialGradient("g", tour), learningRate: 0.4, step: 4 }), true);
	assert.equal(byId.get("gradient-saddle")!.verify({ ...initialGradient("g", tour, "saddle"), momentum: 0.7, step: 6 }), true);

	assert.equal(byId.get("optics-tir")!.verify(initialOptics("o", tour)), false);
	assert.equal(byId.get("optics-tir")!.verify({ ...initialOptics("o", tour), incidence: 55 }), true);
	assert.equal(byId.get("optics-denser-below")!.verify({ ...initialOptics("o", tour), n1: 1.0, n2: 1.5, incidence: 40 }), true);
	assert.equal(byId.get("optics-normal-incidence")!.verify({ ...initialOptics("o", tour), incidence: 0 }), true);

	assert.equal(byId.get("molecule-pyramidal")!.verify({ ...initialMolecule("m", tour), bondingPairs: 3, lonePairs: 1 }), true);
	assert.equal(byId.get("molecule-bent")!.verify({ ...initialMolecule("m", tour), bondingPairs: 2, lonePairs: 2 }), true);
	assert.equal(byId.get("molecule-square-planar")!.verify({ ...initialMolecule("m", tour), bondingPairs: 4, lonePairs: 2 }), true);

	assert.equal(byId.get("oscillator-overdamped")!.verify(initialOscillator("os", tour)), false);
	assert.equal(byId.get("oscillator-overdamped")!.verify({ ...initialOscillator("os", tour), stiffness: 5, mass: 0.5, damping: 4 }), true);
	assert.equal(byId.get("oscillator-undamped")!.verify({ ...initialOscillator("os", tour), damping: 0 }), true);

	assert.equal(byId.get("fields-like-charges")!.verify(initialFields("f", tour)), false);
	assert.equal(byId.get("fields-like-charges")!.verify({ ...initialFields("f", tour), charge1: 2, charge2: 2, probeX: 0 }), true);
	assert.equal(byId.get("fields-dipole-midpoint")!.verify(initialFields("f", tour)), true);

	assert.equal(byId.get("linear-flip-orientation")!.verify(initialLinear("l", tour)), false);
	assert.equal(byId.get("linear-flip-orientation")!.verify({ ...initialLinear("l", tour), scaleX: -1 }), true);
	assert.equal(byId.get("linear-collapse")!.verify({ ...initialLinear("l", tour), scaleX: 0 }), true);
});

test("backend persists valid completedChallenges and rejects foreign or arbitrary text entries", async (t: TestContext) => {
	const dataDirectory = mkdtempSync(join(tmpdir(), "il-ch-"));
	t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
	const handlers = new Map<string, (input: unknown) => unknown>();
	const dispose = activate({
		dataDirectory, signal: new AbortController().signal,
		handle: (op: string, handler: (input: unknown) => unknown) => handlers.set(op, handler),
		learning: { graph: () => ({ propositions: [], chains: [] }), listSessions: () => [], readGraphFile: () => [] },
		inference: { catalog: async () => ({ defaults: null }), complete: async () => { throw new Error("unused"); } },
	} as unknown as PluginBackendContext);
	t.after(dispose);
	const call = async (op: string, input?: unknown) => await handlers.get(op)!(input) as any;

	// Legacy save without completedChallenges remains accepted.
	const base = initialOptics("snell-optics", tour);
	assert.equal(await call("save", { moduleId: "snell-optics", revision: 0, progress: base }), 1);

	// Valid completed challenge IDs for this module persist and reload cleanly.
	const updated = { ...base, incidence: 55, completedChallenges: ["optics-tir"] };
	assert.equal(await call("save", { moduleId: "snell-optics", revision: 1, progress: updated }), 2);
	const opened = await call("open", "snell-optics");
	assert.deepEqual(opened.progress.completedChallenges, ["optics-tir"]);

	// Foreign scene ID, duplicate IDs, and arbitrary free text are rejected.
	await assert.rejects(call("save", {
		moduleId: "snell-optics", revision: 2, progress: { ...base, completedChallenges: ["interference-which-path"] },
	}), /Invalid/);
	await assert.rejects(call("save", {
		moduleId: "snell-optics", revision: 2, progress: { ...base, completedChallenges: ["optics-tir", "optics-tir"] },
	}), /Invalid/);
	await assert.rejects(call("save", {
		moduleId: "snell-optics", revision: 2, progress: { ...base, completedChallenges: ["my private guess!"] },
	}), /Invalid/);
});
