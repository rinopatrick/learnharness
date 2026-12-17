import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { GraphNode, PluginBackendContext, PluginInferenceRequest } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { capability, concepts, eligible, extract, extractSessionTexts, recommendations } from "../src/catalog.ts";

const astroSource = { id: "src_astro", filePath: "C:\\notes\\Astronomy.pdf", importedAt: "2026-12-16" };
const opticsSource = { id: "src_optics", filePath: "C:\\notes\\Optics.pdf", importedAt: "2026-12-16" };

function makeNode(
	id: string,
	name: string,
	statement: string,
	chatId: string,
	aliases: string[] = [],
	createdAt = "2026-12-01",
): GraphNode {
	return { id, name, statement, aliases, createdAt, provenance: [{ chatId, messageId: "" }] };
}

function makeFixture(t: TestContext, init?: {
	propositions?: GraphNode[];
	sources?: { id: string; filePath: string; importedAt: string }[];
	sessions?: { title: string; updatedAt: string }[];
}) {
	const dataDirectory = mkdtempSync(join(tmpdir(), "il-match-"));
	t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
	const sources = init?.sources ?? [{ ...astroSource }];
	const graph = { propositions: init?.propositions ?? [], chains: [] };
	const sessions = init?.sessions ?? [
		{ title: "Linear algebra review", updatedAt: "2026-12-16" },
		{ title: "History essay", updatedAt: "2026-12-15" },
	];
	const handlers = new Map<string, (input: unknown) => unknown>();
	const calls: PluginInferenceRequest[] = [];
	const fake = { answer: (): unknown => null };
	const dispose = activate({
		dataDirectory, signal: new AbortController().signal,
		handle: (op: string, handler: (input: unknown) => unknown) => handlers.set(op, handler),
		learning: { graph: () => graph, listSessions: () => sessions, readGraphFile: () => sources },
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
	return { sources, graph, sessions, calls, fake, call };
}

test("bilingual stem and synonym matching handles inflections while avoiding false positives", () => {
	assert.equal(capability("Kenapa kemiringannya membuat bayangannya meleset saat gerhananya?"), "shadow");
	assert.equal(capability("How does Young's experiment produce constructive interference?"), "interference");
	assert.equal(capability("Why do we see a waxing crescent turn into a full moon?"), "phase");
	assert.equal(capability("Mengapa bulan baru berubah menjadi bulan purnama?"), "phase");
	assert.equal(capability("Bagaimana panjang gelombangnya mengubah pola pita terang gelap?"), "interference");
	// Negative exclusions remain intact.
	assert.equal(capability("Why does a lunar eclipse look red?"), undefined);
	assert.equal(capability("Kenapa gerhana bulan berwarna merah?"), undefined);
	assert.equal(capability("How does a sundial tell time?"), undefined);
	// Guard against substring false positives.
	assert.equal(concepts("abandon the little experiment").has("bands"), false);
	assert.equal(concepts("little slit").has("light"), false);
	assert.equal(concepts("membayangkan liburan di pantai").has("shadow"), false);
	assert.equal(concepts("Sunday morning walk").has("celestial"), false);
});

test("node name and aliases enrich local matching without polluting persisted Evidence objects", () => {
	const propositions = [
		makeNode(
			"n_young",
			"Double-slit interference",
			"Increasing wavelength widens the bright fringes on the screen.",
			opticsSource.id,
			["percobaan Young"],
		),
	];
	const items = extract({ propositions, chains: [] }, [opticsSource]);
	assert.equal(items.length, 1);
	assert.deepEqual(Object.keys(items[0]!).sort(), ["assertion", "importedAt", "source", "sourceId", "statement"]);
	const result = eligible("How does wavelength change interference fringes?", items);
	assert.equal(result.scene, "interference");
	assert.equal(result.supporting.length, 1);
	assert.equal(result.unavailable, undefined);
	assert.match(result.summary!, /3D: Double-slit interference · 1 statement in Optics\.pdf/);
});

test("same-Source composite propositions combine cause and effect, while Sessions never combine into Source evidence", async t => {
	const splitSameSource = [
		makeNode("n_tilt", "Lunar inclination", "The Moon's orbit is inclined by about 5 degrees relative to the ecliptic.", astroSource.id),
		makeNode("n_shadow", "New moon shadow", "At most new moons, the lunar umbra passes above or below Earth.", astroSource.id),
	];
	const { call, fake } = makeFixture(t, { propositions: splitSameSource, sources: [astroSource] });
	const searchResult = await call("search", "Why doesn't a solar eclipse happen every month?");
	assert.equal(searchResult.topics[0].unavailable, undefined);
	assert.match(searchResult.topics[0].summary, /3D: Orbital shadow · 2 statements in Astronomy\.pdf/);

	// Model cites both E1 and E2 and writes a valid English paraphrase; definition reloads cleanly.
	fake.answer = () => ({
		title: "Inclined Lunar Shadow",
		explanation: "The 5-degree inclination shifts the lunar umbra north or south of our planet during most new moons.",
		components: ["light", "body", "orbit", "shadow"],
		controls: ["inclination", "position"],
		tour: [{ view: "Orbit", text: "Reduce orbital inclination to 0 degrees." }],
		references: ["E1", "E2"],
	});
	const rev = await call("review", { question: "Why doesn't a solar eclipse happen every month?" });
	const { moduleId } = await call("submit", { id: rev.id, selected: [] });
	const opened = await call("open", moduleId);
	assert.equal(opened.def.evidence.length, 2);
	assert.deepEqual(opened.available, [true, true]);

	// Split across Source + Session MUST NOT combine.
	const mixed = [
		makeNode("n_tilt_src", "Lunar inclination", "The Moon's orbit is inclined by about 5 degrees.", astroSource.id),
		makeNode("n_shadow_sess", "Session shadow", "At most new moons, the Moon's shadow misses Earth due to orbital inclination.", "session_1"),
	];
	const items = extract({ propositions: mixed, chains: [] }, [astroSource]);
	const sessionTexts = extractSessionTexts({ propositions: mixed, chains: [] }, [astroSource]);
	const blocked = eligible("Why doesn't a solar eclipse happen every month?", items, sessionTexts);
	assert.equal(blocked.supporting.length, 0);
	assert.match(blocked.unavailable!, /Sessions/);
	assert.match(blocked.unavailable!, /Source/);
	assert.equal(blocked.canCheckWithModel, true);
});

test("recommendations rank ready-to-build topics ahead of unrelated newer Sessions", () => {
	const propositions = [
		makeNode(
			"n_eclipse",
			"Why doesn't a solar eclipse happen every month?",
			"The Moon's tilted orbit makes its shadow miss Earth at most new moons.",
			astroSource.id,
			[],
			"2026-10-01",
		),
	];
	const sessions = Array.from({ length: 5 }, (_, i) => ({
		title: "Unrelated topic " + i,
		updatedAt: "2026-12-1" + i,
	}));
	const items = extract({ propositions, chains: [] }, [astroSource]);
	const topics = recommendations(sessions, propositions, [], items);
	assert.equal(topics.length, 5);
	assert.equal(topics[0]!.question, "Why doesn't a solar eclipse happen every month?");
	assert.equal(topics[0]!.unavailable, undefined);
	assert.equal(topics[0]!.reason, "From Astronomy.pdf");
	assert.match(topics[0]!.summary!, /3D: Orbital shadow/);
});

test("explicit Check with model requires imported Sources, handles null fallback, and accepts cross-language matches", async t => {
	// With zero imported Source statements, modelCheck is disabled and rejected.
	const empty = makeFixture(t, { propositions: [], sources: [astroSource] });
	const emptySearch = await empty.call("search", "なぜ毎月日食が起きないのですか？");
	assert.equal(emptySearch.topics[0].canCheckWithModel, false);
	await assert.rejects(empty.call("review", { question: "なぜ毎月日食が起きないのですか？", modelCheck: true }), /Sources/);

	// With imported Sources, non-EN/ID question offers Check with model.
	const jpQuestion = "なぜ毎月日食が起きないのですか？";
	const { call, fake, calls } = makeFixture(t, {
		propositions: [
			makeNode("n_1", "Lunar tilt", "The Moon's 5-degree orbital tilt causes its shadow to miss Earth at most new moons.", astroSource.id),
		],
		sources: [astroSource],
	});
	const found = await call("search", jpQuestion);
	assert.ok(found.topics[0].unavailable);
	assert.equal(found.topics[0].canCheckWithModel, true);
	assert.equal(calls.length, 0);

	// Returning null leaves zero saved drafts and explains fallback clearly.
	fake.answer = () => null;
	const firstReview = await call("review", { question: jpQuestion, modelCheck: true });
	assert.equal(firstReview.checked, false);
	assert.equal(firstReview.modelCheck, true);
	await assert.rejects(call("submit", { id: firstReview.id, selected: [] }), /could not match/);
	assert.equal((await call("search", "")).drafts.length, 0);

	// Returning a valid Japanese lesson citing E1 commits cleanly and reloads cleanly.
	fake.answer = () => ({
		scene: "shadow",
		title: "月の軌道と日食",
		explanation: "月の軌道が傾いているため、月の影は多くの新月で地球を外れます。",
		components: ["light", "body", "orbit", "shadow"],
		controls: ["inclination", "position"],
		tour: [{ view: "Orbit", text: "軌道の傾きを0度にして確認しましょう。" }],
		references: ["E1"],
	});
	const secondReview = await call("review", { question: jpQuestion, modelCheck: true });
	const { moduleId } = await call("submit", { id: secondReview.id, selected: [] });
	const opened = await call("open", moduleId);
	assert.equal(opened.def.scene, "shadow");
	assert.equal(opened.def.lesson.title, "月の軌道と日食");
	assert.equal(opened.def.evidence.length, 1);
	assert.deepEqual(opened.available, [true]);
});
