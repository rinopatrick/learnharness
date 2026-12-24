import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { GraphNode, PluginBackendContext, PluginInferenceRequest, PluginSessionViewContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { extractSessionQuery } from "../src/bridge.ts";
import { capability } from "../src/catalog.ts";

const astroSource = { id: "src_astro", filePath: "C:\\notes\\Astronomy.pdf", importedAt: "2026-12-16" };
const opticsSource = { id: "src_optics", filePath: "C:\\notes\\Optics.pdf", importedAt: "2026-12-16" };

function node(id: string, name: string, statement: string, chatId: string, createdAt = "2026-12-16"): GraphNode {
	return { id, name, statement, aliases: [], createdAt, provenance: [{ chatId, messageId: "" }] };
}

function makeFixture(t: TestContext, propositions: GraphNode[], sources = [astroSource, opticsSource]) {
	const dataDirectory = mkdtempSync(join(tmpdir(), "il-bridge-"));
	t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
	const handlers = new Map<string, (input: unknown) => unknown>();
	const calls: PluginInferenceRequest[] = [];
	const fake = { answer: (): unknown => null };
	const dispose = activate({
		dataDirectory, signal: new AbortController().signal,
		handle: (op: string, handler: (input: unknown) => unknown) => handlers.set(op, handler),
		learning: {
			graph: () => ({ propositions, chains: [] }),
			listSessions: () => [],
			readGraphFile: () => sources,
		},
		inference: {
			catalog: async () => ({ defaults: { model: { provider: "fake", id: "strong" }, thinkingLevel: "low" } }),
			async complete(input: PluginInferenceRequest) {
				calls.push(input);
				return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(await fake.answer()) }] };
			},
		},
	} as unknown as PluginBackendContext);
	t.after(dispose);
	const call = async (op: string, input?: unknown) => await handlers.get(op)!(input) as any;
	return { call, calls, fake };
}

test("matchContext matches 3D concepts locally, prioritizes collected modules, bounds suggestedQuery, and never calls the model", async t => {
	const { call, calls, fake } = makeFixture(t, [
		node("n_opt", "Snell's law refraction", "Under Snell's law, light crossing from glass into air undergoes total internal reflection past the critical angle.", opticsSource.id),
	]);

	// Direct match on a multi-sentence tutor passage picks built-in snell-optics and reports Source readiness.
	const passage = "When light travels from glass into air at an incidence angle beyond the critical angle, Snell's law predicts total internal reflection. Notice how the refracted ray disappears completely across the planar boundary.";
	const res = await call("matchContext", { query: passage });
	assert.equal(res.detectedScene, "optics");
	assert.equal(res.sceneLabel, "Snell's law optics");
	assert.equal(res.matched[0].moduleId, "snell-optics");
	assert.equal(res.builtIns.length, 7);
	assert.ok(res.suggestedQuery.length <= 120);
	assert.match(res.topic.summary, /Optics\.pdf/);
	assert.equal(calls.length, 0);

	// Collected custom module for the same scene ranks ahead of the built-in module.
	fake.answer = () => ({
		title: "Custom TIR Lab",
		explanation: "Past the critical angle under Snell's law, glass-to-air light reflects completely inside.",
		components: ["medium1", "medium2", "incidentRay", "refractedRay", "reflectedRay"],
		controls: ["incidence", "n1", "n2"],
		tour: [{ view: "Interface", text: "Increase incidence past 42 degrees." }],
		references: ["E1"],
	});
	const rev = await call("review", { question: "When does total internal reflection happen under Snell's law?" });
	const { moduleId } = await call("submit", { id: rev.id, selected: [] });
	await call("add", moduleId);

	const afterAdd = await call("matchContext", { query: "total internal reflection" });
	assert.equal(afterAdd.matched[0].moduleId, moduleId);
	assert.equal(afterAdd.matched[1].moduleId, "snell-optics");

	// Unrelated passage yields empty matched list plus all 7 built-in simulations for manual browsing.
	const unrelated = await call("matchContext", { query: "Ancient Roman trade routes across the Mediterranean" });
	assert.equal(unrelated.detectedScene, undefined);
	assert.deepEqual(unrelated.matched, []);
	assert.equal(unrelated.builtIns.length, 7);
	assert.equal(calls.length, 1); // Only the explicit submit above called the model.
});

test("graphOverview surfaces Source-backed topics and matching modules without counting Session-only propositions", async t => {
	const { call, calls } = makeFixture(t, [
		node("n_src", "Why don't solar eclipses happen every month?", "The Moon's tilted orbit shifts its shadow above or below Earth at most new moons.", astroSource.id, "2026-12-16"),
		node("n_sess", "How does gradient descent converge?", "Higher learning rates overshoot while momentum helps gradient descent escape saddle points.", "session_99", "2026-12-16"),
	]);
	const overview = await call("graphOverview");
	assert.equal(calls.length, 0);
	assert.equal(overview.stats.propositions, 2);
	assert.equal(overview.stats.sources, 1); // Only astroSource had extracted statements.
	assert.equal(overview.stats.statements, 1);
	// Only the Source-backed eclipse topic is ready to generate; the Session-only gradient proposition is NOT.
	assert.equal(overview.readyToGenerate.length, 1);
	assert.equal(overview.readyToGenerate[0].question, "Why don't solar eclipses happen every month?");
	assert.equal(overview.readyToGenerate[0].reason, "From Astronomy.pdf");
	// Matching built-in module surfaces for gradient descent (concept detected in graph).
	assert.ok(overview.readyModules.some((c: { moduleId: string }) => c.moduleId === "gradient-descent"));
	assert.equal(overview.builtIns.length, 7);
});

test("selection visibility predicate and extractSessionQuery handle all 9 scenes cleanly", () => {
	assert.equal(Boolean(capability("double-slit interference pattern")), true);
	assert.equal(Boolean(capability("solar eclipse shadow inclination")), true);
	assert.equal(Boolean(capability("waxing crescent moon phase")), true);
	assert.equal(Boolean(capability("penurunan gradien dengan learning rate")), true);
	assert.equal(Boolean(capability("hukum Snellius dan sudut kritis")), true);
	assert.equal(capability("optics"), "optics");
	assert.equal(capability("optik"), "optics");
	assert.equal(capability("wave optics interference fringes"), "interference");
	assert.equal(Boolean(capability("VSEPR tetrahedral bond angle")), true);
	assert.equal(Boolean(capability("damped harmonic oscillator")), true);
	assert.equal(Boolean(capability("electric field of a point charge")), true);
	assert.equal(Boolean(capability("determinant of a linear transformation")), true);
	assert.equal(Boolean(capability("Renaissance architecture and painting")), false);

	const fakeView = {
		title: "Optics Review",
		transcript: [
			{ id: "m1", role: "user", parts: [{ type: "text", text: "Explain Snell's law" }] },
			{ id: "m2", role: "assistant", parts: [{ type: "tool-call", toolCallId: "t1" }, { type: "text", text: "Light bends at a boundary." }] },
		],
	} as unknown as PluginSessionViewContext;
	const extracted = extractSessionQuery(fakeView);
	assert.match(extracted, /Optics Review/);
	assert.match(extracted, /Explain Snell's law/);
	assert.match(extracted, /Light bends at a boundary/);
});
