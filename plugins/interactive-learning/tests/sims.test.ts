import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { GraphNode, PluginBackendContext, PluginInferenceRequest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { builtInCards, capability, scenes, type Scene } from "../src/catalog.ts";
import { electricFieldAt, initialFields, validFieldsProgress } from "../src/sims/fields.ts";
import { gradientMetrics, initialGradient, resetGradientBall, stepGradient, validGradientProgress } from "../src/sims/gradient.ts";
import { initialLinear, lerpMatrix, linearTransform, resetLinearIdentity, validLinearProgress } from "../src/sims/linear.ts";
import { clampMolecule, initialMolecule, moleculeGeometry, validMoleculeProgress } from "../src/sims/molecule.ts";
import { initialOptics, refract, validOpticsProgress } from "../src/sims/optics.ts";
import { initialOscillator, oscillatorMetrics, sampleOscillatorWaveform, stepOscillator, validOscillatorProgress } from "../src/sims/oscillator.ts";

const tour = { status: "free" as const, step: 0 };

test("gradient descent math converges on bowl and validates progress bounds", () => {
	let g = initialGradient("gradient-descent", tour, "bowl");
	const initialLoss = gradientMetrics(g).loss;
	for (let i = 0; i < 40; i++) g = stepGradient(g);
	assert.equal(g.step, 40);
	assert.ok(gradientMetrics(g).loss < initialLoss * 0.05);
	assert.ok(validGradientProgress(g, "gradient-descent", 3));
	assert.ok(!validGradientProgress({ ...g, learningRate: 2 }, "gradient-descent", 3));
	assert.ok(!validGradientProgress({ ...g, surface: "invalid" }, "gradient-descent", 3));
	const reset = resetGradientBall(g, "saddle");
	assert.equal(reset.step, 0);
	assert.equal(reset.surface, "saddle");
});

test("Snell's law optics computes refraction, critical angle, and total internal reflection", () => {
	const glassToAir = refract(30, 1.5, 1.0);
	assert.equal(glassToAir.totalInternalReflection, false);
	assert.ok(Math.abs(glassToAir.refractedDeg! - 48.5904) < 0.01);
	assert.ok(Math.abs(glassToAir.criticalAngleDeg! - 41.8103) < 0.01);
	assert.ok(glassToAir.reflectance > 0 && glassToAir.reflectance < 0.5);

	const tir = refract(45, 1.5, 1.0);
	assert.equal(tir.totalInternalReflection, true);
	assert.equal(tir.refractedDeg, null);
	assert.equal(tir.reflectance, 1);

	const airToGlass = refract(45, 1.0, 1.5);
	assert.equal(airToGlass.criticalAngleDeg, null);
	assert.ok(airToGlass.refractedDeg! < 45);

	const state = initialOptics("snell-optics", tour);
	assert.ok(validOpticsProgress(state, "snell-optics", 3));
	assert.ok(!validOpticsProgress({ ...state, n1: 0.5 }, "snell-optics", 3));
});

test("VSEPR geometry computes exact shapes, trans/equatorial lone pairs, polarity, and steric bounds", () => {
	assert.equal(moleculeGeometry(4, 0).shape, "Tetrahedral");
	assert.equal(moleculeGeometry(4, 0).polar, false);
	assert.equal(moleculeGeometry(3, 1).shape, "Trigonal pyramidal");
	assert.equal(moleculeGeometry(3, 1).polar, true);
	assert.equal(moleculeGeometry(2, 2).shape, "Bent");
	assert.equal(moleculeGeometry(4, 1).shape, "Seesaw");
	const sqPlanar = moleculeGeometry(4, 2);
	assert.equal(sqPlanar.shape, "Square planar");
	assert.equal(sqPlanar.polar, false);
	// Two lone pairs in steric 6 must be opposite (dot product == -1).
	const [l1, l2] = sqPlanar.loneVectors;
	assert.ok(Math.abs(l1![0] * l2![0] + l1![1] * l2![1] + l1![2] * l2![2] + 1) < 1e-6);

	assert.deepEqual(clampMolecule(5, 3, "bonding"), { bondingPairs: 5, lonePairs: 1 });
	assert.deepEqual(clampMolecule(5, 3, "lone"), { bondingPairs: 3, lonePairs: 3 });

	const state = initialMolecule("vsepr-geometry", tour);
	assert.ok(validMoleculeProgress(state, "vsepr-geometry", 3));
	assert.ok(!validMoleculeProgress({ ...state, bondingPairs: 5, lonePairs: 2 }, "vsepr-geometry", 3));
});

test("RK4 damped harmonic oscillator conserves undamped energy and classifies damping regimes", () => {
	const undamped = { ...initialOscillator("harmonic-oscillator", tour), damping: 0 };
	const e0 = oscillatorMetrics(undamped).energy;
	let cur = undamped;
	for (let i = 0; i < 200; i++) cur = stepOscillator(cur, 0.02);
	const e1 = oscillatorMetrics(cur).energy;
	assert.ok(Math.abs(e1 - e0) < 1e-4, `Expected energy conservation, got ${e0} -> ${e1}`);

	assert.equal(oscillatorMetrics({ ...undamped, damping: 0.4 }).regime, "Underdamped");
	// Critical damping for k=20, m=1 is c = 2*sqrt(20) ~= 8.94; with k=5, m=0.5, c_crit = 2*sqrt(2.5) ~= 3.162.
	assert.equal(oscillatorMetrics({ ...undamped, stiffness: 5, mass: 0.5, damping: 3.16 }).regime, "Critically damped");
	assert.equal(oscillatorMetrics({ ...undamped, stiffness: 5, mass: 0.5, damping: 4.0 }).regime, "Overdamped");

	const wave = sampleOscillatorWaveform(initialOscillator("harmonic-oscillator", tour), 10, 200);
	assert.equal(wave.length, 200);
	assert.equal(wave[0]!.x, 1);
	assert.ok(Math.abs(wave.at(-1)!.x) < 0.35);
	assert.ok(validOscillatorProgress(cur, "harmonic-oscillator", 3));
	assert.ok(!validOscillatorProgress({ ...cur, stiffness: 100 }, "harmonic-oscillator", 3));
});

test("3D electric field obeys symmetry for dipole and like charges and validates bounds", () => {
	const dipole = initialFields("electric-field", tour);
	const mid = electricFieldAt(dipole, 0, 0, 0);
	assert.ok(mid.ex > 0);
	assert.ok(Math.abs(mid.potential) < 1e-9);

	const like = { ...dipole, charge1: 2, charge2: 2 };
	const zeroMid = electricFieldAt(like, 0, 0, 0);
	assert.ok(zeroMid.magnitude < 1e-9);
	assert.ok(zeroMid.potential > 0);

	assert.ok(validFieldsProgress(dipole, "electric-field", 3));
	assert.ok(!validFieldsProgress({ ...dipole, separation: 0.2 }, "electric-field", 3));
});

test("3D linear transform determinant equals scaleX*scaleY regardless of shear and rotation", () => {
	const state = initialLinear("linear-transforms", tour);
	const tr = linearTransform(state);
	assert.ok(Math.abs(tr.determinant - 1.5) < 1e-9);
	assert.equal(tr.orientation, "Preserved");

	const flipped = linearTransform({ ...state, scaleX: -1.2, scaleY: 1.5, shearXY: 1.2, rotateZ: 135 });
	assert.ok(Math.abs(flipped.determinant - -1.8) < 1e-9);
	assert.equal(flipped.orientation, "Flipped");

	const collapsed = linearTransform({ ...state, scaleX: 0 });
	assert.equal(collapsed.orientation, "Collapsed");

	assert.deepEqual(lerpMatrix(0, tr.matrix), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
	assert.deepEqual(lerpMatrix(1, tr.matrix), tr.matrix);

	const id = resetLinearIdentity(state);
	assert.equal(linearTransform(id).determinant, 1);
	assert.ok(validLinearProgress(state, "linear-transforms", 3));
	assert.ok(!validLinearProgress({ ...state, rotateZ: 270 }, "linear-transforms", 3));
});

test("all 7 built-in modules open, save progress, stay protected, and all 6 new scenes generate from Sources", async (t: TestContext) => {
	const dataDirectory = mkdtempSync(join(tmpdir(), "il-sims-"));
	t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
	const source = { id: "src_stem", filePath: "C:\\notes\\STEM.pdf", importedAt: "2026-12-16" };
	const cases: { scene: Scene; question: string; explanation: string; title: string; controls: string[] }[] = [
		{
			scene: "gradient",
			question: "Bagaimana learning rate dan momentum memengaruhi penurunan gradien pada loss surface?",
			title: "Penurunan Gradien",
			explanation: "Learning rate yang terlalu besar membuat penurunan gradien melewati minimum lokal, sedangkan momentum menjaga arah langkah.",
			controls: ["surface", "learningRate", "momentum"],
		},
		{
			scene: "optics",
			question: "When does total internal reflection happen under Snell's law?",
			title: "Total Internal Reflection",
			explanation: "Under Snell's law, when incidence angle exceeds the critical angle from a higher refractive index medium, total internal reflection occurs.",
			controls: ["incidence", "n1", "n2"],
		},
		{
			scene: "molecule",
			question: "How do lone pairs change VSEPR molecular geometry and bond angles?",
			title: "VSEPR Lone Pairs",
			explanation: "In VSEPR molecular geometry, lone pair repulsion compresses bond angles and produces polar bent or pyramidal shapes.",
			controls: ["bondingPairs", "lonePairs"],
		},
		{
			scene: "oscillator",
			question: "How does damping affect a mass-spring harmonic oscillator?",
			title: "Damped Oscillator",
			explanation: "Increasing damping in a mass-spring harmonic oscillator dissipates energy and shifts the motion from underdamped to critically damped.",
			controls: ["stiffness", "mass", "damping"],
		},
		{
			scene: "fields",
			question: "How do two point charges shape an electric field and electric potential?",
			title: "Electric Dipole Field",
			explanation: "Opposite point charges create a 3D electric field pointing from positive to negative charge while altering electric potential with distance.",
			controls: ["charge1", "charge2", "separation", "probeX"],
		},
		{
			scene: "linear",
			question: "How does a linear transformation matrix change basis vectors and determinant?",
			title: "Matrix Determinant",
			explanation: "A linear transformation maps basis vectors to matrix columns, and its determinant measures how unit cube volume scales or flips orientation.",
			controls: ["scaleX", "scaleY", "shearXY", "rotateZ"],
		},
	];
	const propositions: GraphNode[] = cases.map((c, idx) => ({
		id: "n_" + idx, name: c.title, statement: c.explanation, aliases: [], createdAt: "2026-12-16",
		provenance: [{ chatId: source.id, messageId: "" }],
	}));
	const handlers = new Map<string, (input: unknown) => unknown>();
	const fake = { answer: (): unknown => null };
	const dispose = activate({
		dataDirectory, signal: new AbortController().signal,
		handle: (op: string, handler: (input: unknown) => unknown) => handlers.set(op, handler),
		learning: {
			graph: () => ({ propositions, chains: [] }),
			listSessions: () => [],
			readGraphFile: () => [source],
		},
		inference: {
			catalog: async () => ({ defaults: { model: { provider: "fake", id: "strong" }, thinkingLevel: "low" } }),
			async complete(_input: PluginInferenceRequest) {
				return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(await fake.answer()) }] };
			},
		},
	} as unknown as PluginBackendContext);
	t.after(dispose);
	const call = async (op: string, input?: unknown) => await handlers.get(op)!(input) as any;

	// All 7 built-in modules open cleanly and are protected against modification.
	assert.equal(builtInCards.length, 7);
	for (const card of builtInCards) {
		const opened = await call("open", card.moduleId);
		assert.equal(opened.def.moduleId, card.moduleId);
		assert.equal(opened.def.scene, card.scene);
		await assert.rejects(call("rename", { moduleId: card.moduleId, title: "X" }), /Built-in/);
		await assert.rejects(call("delete", card.moduleId), /Built-in/);
		await assert.rejects(call("removeFromCollection", card.moduleId), /Built-in/);
	}

	// All 6 new scenes match capability and generate valid reloadable modules.
	for (const c of cases) {
		assert.equal(capability(c.question), c.scene);
		const spec = scenes[c.scene];
		fake.answer = () => ({
			title: c.title,
			explanation: c.explanation,
			components: spec.components,
			controls: c.controls,
			tour: [{ view: spec.views[0]!, text: "Explore the 3D scene controls." }],
			references: ["E1"],
		});
		const rev = await call("review", { question: c.question });
		const { moduleId } = await call("submit", { id: rev.id, selected: [] });
		const opened = await call("open", moduleId);
		assert.equal(opened.def.scene, c.scene);
		assert.equal(opened.def.lesson.title, c.title);
		assert.deepEqual(opened.available, [true]);
	}
});
