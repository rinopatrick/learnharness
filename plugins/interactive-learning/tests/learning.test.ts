import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginBackendContext, PluginInferenceRequest, GraphNode } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { builtInCards, eligible, extract, pilot, search } from "../src/catalog.ts";
import { validLesson } from "../src/definition.ts";
import { orbit } from "../src/orbit.ts";

const question = "Kenapa gerhana tidak terjadi setiap bulan?";
const lesson = {
	title: "Gerhana Matahari", explanation: "Kemiringan orbit Bulan menyebabkan bayangan Bulan sering meleset dari Bumi.",
	components: ["light", "body", "orbit", "shadow"], controls: ["inclination", "position"],
	tour: [{ view: "Orbit", text: "Ubah kemiringan orbit Bulan." }], references: ["E1"],
};
const source = { id: "src_1", filePath: "C:\\private\\Astronomi.pdf", importedAt: "2026-12-15" };
function node(id: string, statement: string, chatId = source.id): GraphNode {
	return { id, statement, name: "Gerhana", createdAt: "2026-01-01", aliases: [], provenance: [{ chatId, messageId: "" }] };
}
function fixture(t: TestContext) {
	const dataDirectory = mkdtempSync(join(tmpdir(), "il-test-"));
	t.after(() => rmSync(dataDirectory, { recursive: true, force: true }));
	const sources = [{ ...source }];
	const graph = { propositions: [node("n_1", lesson.explanation)], chains: [] };
	const sessions = Array.from({ length: 7 }, (_, i) => ({ title: "S" + i, updatedAt: "2026-12-0" + (i + 1), settings: "secret" }));
	const handlers = new Map<string, (input: unknown) => unknown>();
	const calls: PluginInferenceRequest[] = [];
	const fake = { answer: (): unknown => lesson };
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
	async function call(op: string, input?: unknown) {
		return await handlers.get(op)!(input) as any;
	}
	async function create() {
		const review = await call("review", { question });
		assert.equal(review.checked, false);
		return call("submit", { id: review.id, selected: [] });
	}
	return { dataDirectory, sources, graph, sessions, calls, fake, call, create };
}

test("local discovery, repeated questions, bookmarks, collection, independent progress and removal", async t => {
	const { call, create, sources, calls } = fixture(t);
	assert.deepEqual((await call("search", "")).cards, builtInCards);
	assert.equal((await call("search", "gerhana")).cards.length, 0);
	assert.equal(await call("open", "unknown"), null);
	assert.equal(calls.length, 0);
	const first = (await create()).moduleId;
	const state = { moduleId: first, tour: { status: "paused", step: 0 }, inclination: 0, position: 0 };
	assert.equal(await call("save", { moduleId: first, progress: state, revision: 0 }), 1);
	assert.equal((await call("search", "")).cards.length, builtInCards.length);
	assert.equal((await call("search", question)).cards[0].moduleId, first);
	assert.equal((await call("search", "eclipse")).cards[0].moduleId, first);
	const second = (await create()).moduleId;
	assert.notEqual(first, second);
	assert.equal((await call("open", second)).progress, null);
	assert.deepEqual((await call("open", first)).progress, state);
	await call("add", first);
	await call("add", first);
	assert.equal((await call("search", "")).cards.length, builtInCards.length + 1);
	assert.equal((await call("search", "gerhana")).cards.length, 2);
	assert.deepEqual((await call("open", first)).available, [true]);
	sources.length = 0;
	for (const id of [first, second]) assert.deepEqual((await call("open", id)).available, [false]);
	assert.match((await call("search", question)).topics[0].unavailable, /Source/);
	await assert.rejects(create(), /Source/);
	assert.equal(calls.length, 2);
	const other = fixture(t);
	assert.equal(await other.call("open", first), null);
	assert.equal(other.calls.length, 0);
});

test("review is action-specific, freezes exact strings and never includes paths or unselected titles", async t => {
	const { call, fake, calls, sessions } = fixture(t);
	const review = await call("review", {});
	assert.equal(review.checked, true);
	assert.deepEqual(review.titles, ["S6", "S5", "S4", "S3", "S2"]);
	sessions[6]!.title = "Changed";
	fake.answer = () => [{ question, reason: "Recent astronomy lesson" }];
	const request = { id: review.id, selected: [0, 1, 3, 4] };
	await Promise.all([call("submit", request), call("submit", request)]);
	assert.equal(calls.length, 1);
	const payload = (i: number) => JSON.parse(String(calls[i]!.context.messages[0]!.content));
	assert.deepEqual(payload(0).sessionTitles, ["S6", "S5", "S3", "S2"]);
	assert.equal(payload(0).evidence[0].source, "Astronomi.pdf");
	assert.doesNotMatch(JSON.stringify(calls[0]!.context), /private|secret|Changed|S4|src_1/);
	fake.answer = () => lesson;
	const next = await call("review", { question });
	assert.equal(next.checked, false);
	await call("submit", { id: next.id, selected: [1] });
	assert.deepEqual(payload(1).sessionTitles, ["S5"]);
	assert.equal(payload(1).question, question);
	assert.equal(calls[1]!.model.id, "strong");
	assert.equal(calls[1]!.purpose, "user");
	assert.equal((await call("review", { question })).checked, false);
});

test("re-import during inference, cancellation and invalid output never commit", async t => {
	const { call, create, fake, sources, calls } = fixture(t);
	fake.answer = () => { sources[0]!.importedAt = "new"; return lesson; };
	await assert.rejects(create(), /changed/);
	fake.answer = () => ({ ...lesson, references: ["E99"] });
	await assert.rejects(create(), /invalid/);
	fake.answer = () => ({ ...lesson, explanation: "A rainbow forms when light passes through droplets." });
	await assert.rejects(create(), /relationship/);
	const { id } = await call("review", { question });
	fake.answer = async () => { await call("cancel", id); return lesson; };
	await assert.rejects(call("submit", { id, selected: [] }));
	assert.ok(calls.at(-1)?.signal?.aborted);
	assert.equal((await call("search", question)).cards.length, 0);
});

test("Chain evidence uses its own provenance, resolves all premises, and excludes irrelevant text", () => {
	const propositions = [node("a", "The lunar orbit is tilted.", "chat"), node("b", "The shadow often misses Earth.", "chat")];
	const chain = { id: "arg_1", premises: ["a"], conclusion: "b", provenance: [{ chatId: source.id, messageId: "" }], createdAt: "" };
	const graph = { propositions, chains: [chain] };
	const items = extract(graph, [source]);
	assert.equal(items.length, 1);
	assert.equal(eligible("Why isn't there a solar eclipse every month?", items).supporting.length, 1);
	assert.equal(eligible(question, [{ ...items[0]!, statement: "An eclipse makes the sky dark." }]).supporting.length, 0);
	assert.equal(eligible("How do steam engines work?", items).scene, undefined);
	chain.premises.push("missing");
	assert.equal(extract(graph, [source]).length, 0);
	assert.equal(extract(graph, []).length, 0);
	assert.equal(search([pilot], "celah ganda")[0], pilot);
});

test("only supported scene data is accepted and the ideal orbit has hits, misses and phases", () => {
	assert.ok(validLesson(lesson, "shadow", ["E1"]));
	for (const bad of [{ title: "x".repeat(101) }, { url: "external" }, { explanation: "<script>" }, { controls: ["position"] },
		{ controls: ["inclination", "code"] }, { tour: Array(7).fill(lesson.tour[0]) }, { components: ["shadow"] }]) {
		assert.ok(!validLesson({ ...lesson, ...bad }, "shadow", ["E1"]));
	}
	assert.ok(orbit(0, 0).hits);
	assert.ok(!orbit(5, 0).hits);
	assert.ok(!orbit(0, 180).hits);
	assert.equal(orbit(0, 0).illuminated, 0);
	assert.equal(orbit(0, 180).illuminated, 1);
});

test("the same generator can assemble lunar phases and a wavelength experiment", async t => {
	const { graph, call, fake, calls } = fixture(t);
	const topics = [
		{
			question: "How do moon phases change?",
			title: "Moon phases", scene: "phase",
			explanation: "As the Moon moves in its orbit, the visible illuminated fraction changes.",
			components: ["light", "body", "orbit"], controls: ["position"],
			tour: [{ view: "Observer", text: "Change the orbital position." }],
		},
		{
			question: "How does wavelength affect double-slit fringes?",
			title: "Band spacing", scene: "interference",
			explanation: "A longer wavelength increases the spacing of double-slit interference fringes.",
			components: ["doubleSlit", "screen"], controls: ["wavelength"],
			tour: [{ view: "Detector", text: "Increase the wavelength." }],
		},
	];
	for (const { question, scene, ...content } of topics) {
		graph.propositions.push(node("n_" + scene, content.explanation));
		fake.answer = () => ({ ...content, references: ["E1"] });
		const { id } = await call("review", { question });
		const { moduleId } = await call("submit", { id, selected: [] });
		const { def } = await call("open", moduleId);
		assert.equal(def.scene, scene);
		assert.equal(def.evidence[0].statement, content.explanation);
		assert.equal(def.lesson.title, content.title);
		assert.equal(def.evidence.length, 1);
	}
	assert.equal(calls.length, 2);
});

test("recent activity gives an explicit Teach fallback without turning a Session into evidence", async t => {
	const { graph, sessions, call, calls, create } = fixture(t);
	sessions[6]!.title = question;
	graph.propositions = [node("eclipse", lesson.explanation, "session_1")];
	const result = await call("search", "");
	assert.equal(result.topics.length, 5);
	assert.equal(result.topics[0].question, question);
	assert.match(result.topics[0].unavailable, /Source/);
	await assert.rejects(create(), /Source/);
	assert.equal(calls.length, 0);
});

test("collection removal, renaming, deletion, and drafts separation protect built-in modules", async t => {
	const { call, create } = fixture(t);
	const created = (await create()).moduleId;
	const state = { moduleId: created, tour: { status: "paused", step: 0 }, inclination: 2, position: 45 };
	await call("save", { moduleId: created, progress: state, revision: 0 });

	// Uncollected draft appears in drafts (not cards) on empty search, and stays out of recommendations.
	const initial = await call("search", "");
	assert.deepEqual(initial.cards, builtInCards);
	assert.equal(initial.drafts.length, 1);
	assert.equal(initial.drafts[0].moduleId, created);
	assert.equal(initial.drafts[0].collected, false);
	assert.equal(initial.topics.some((item: { match?: { moduleId: string } }) => item.match?.moduleId === created), false);

	// Non-empty search returns matching drafts in cards and leaves drafts empty.
	const searched = await call("search", "gerhana");
	assert.equal(searched.cards.length, 1);
	assert.equal(searched.cards[0].moduleId, created);
	assert.deepEqual(searched.drafts, []);

	// Adding moves draft to collection; removing returns it to drafts without losing progress.
	await call("add", created);
	let home = await call("search", "");
	assert.equal(home.cards.length, builtInCards.length + 1);
	assert.equal(home.drafts.length, 0);
	assert.equal((await call("open", created)).collected, true);

	await call("removeFromCollection", created);
	home = await call("search", "");
	assert.equal(home.cards.length, builtInCards.length);
	assert.equal(home.drafts.length, 1);
	assert.equal((await call("open", created)).collected, false);
	assert.deepEqual((await call("open", created)).progress, state);

	// Renaming updates title safely and rejects invalid/unsafe titles and built-in module.
	const renamed = await call("rename", { moduleId: created, title: "  Solar Eclipse Tilt  " });
	assert.equal(renamed.title, "Solar Eclipse Tilt");
	assert.equal((await call("open", created)).def.lesson.title, "Solar Eclipse Tilt");
	assert.equal((await call("search", "")).drafts[0].title, "Solar Eclipse Tilt");
	await assert.rejects(call("rename", { moduleId: created, title: "   " }), /Title/);
	await assert.rejects(call("rename", { moduleId: created, title: "https://example.com" }), /Title/);
	await assert.rejects(call("rename", { moduleId: created, title: "a".repeat(101) }), /Title/);
	await assert.rejects(call("rename", { moduleId: pilot.moduleId, title: "Custom" }), /Built-in/);
	await assert.rejects(call("removeFromCollection", pilot.moduleId), /Built-in/);
	await assert.rejects(call("delete", pilot.moduleId), /Built-in/);

	// Re-add then delete removes module from collection, definitions, and progress.
	await call("add", created);
	assert.equal(await call("delete", created), true);
	assert.equal(await call("open", created), null);
	home = await call("search", "");
	assert.deepEqual(home.cards, builtInCards);
	assert.deepEqual(home.drafts, []);
	assert.equal((await call("search", "Solar Eclipse Tilt")).cards.length, 0);
	await assert.rejects(call("delete", created), /not found/i);
});
