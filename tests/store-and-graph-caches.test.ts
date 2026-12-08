import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import type {
	ChatRecord,
	CoverageEntry,
	ExtractionRunUsage,
	GraphChain,
	GraphNode,
	NotesSource,
	SessionCheckpoint,
} from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-store-graph-caches-"));
const prevDataDir = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = TMP_DATA;

const config = await import("../config.ts");
const { getGraph } = await import("../src/core/graph.ts");
const { emptySourceOrganization } = await import("../src/core/source-organization.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const { resetStorageHealthForTests, getStorageHealthSnapshot } = await import("../src/store/storage-safety.ts");
const { storageHealthGetResponse, storageHealthPostResponse } = await import("../src/server/storage-health.ts");
const { stores } = await import("../src/server/stores.ts");
const { graphCosts, graphView } = await import("../src/server/graph.ts");

const CHATS_DIR = config.PATHS.chats;
const GRAPH_DIR = config.PATHS.graph;
const PRICED_MODEL = "openrouter:z-ai/glm-5.3-flash";

function sampleExtractionRun(startedAt: number): ExtractionRunUsage {
	return {
		startedAt,
		at: new Date(startedAt).toISOString(),
		durationMs: 250,
		stages: {
			extractor: {
				model: PRICED_MODEL,
				steps: [{ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
			},
			auditor: {
				model: PRICED_MODEL,
				steps: [{ inputTokens: 800, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
			},
		},
	};
}

function clearDir(dir: string): void {
	if (!fs.existsSync(dir)) return;
	for (const entry of fs.readdirSync(dir)) {
		fs.rmSync(path.join(dir, entry), { force: true, recursive: true });
	}
}

afterEach(() => {
	resetStorageHealthForTests();
	clearDir(CHATS_DIR);
	clearDir(GRAPH_DIR);
});

after(() => {
	if (prevDataDir === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = prevDataDir;
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("graphCosts extraction cache & single-pass reads", () => {
	it("avoids 2N cold parses, caches negative hits, and invalidates across mutations", (t) => {
		fs.mkdirSync(CHATS_DIR, { recursive: true });
		const chatCount = 8;
		for (let i = 0; i < chatCount; i++) {
			const id = `chat_cost_${i}`;
			const record: ChatRecord = {
				id,
				title: `Cost Session ${i}`,
				createdAt: `2026-10-0${(i % 8) + 1}T00:00:00.000Z`,
				updatedAt: `2026-10-0${(i % 8) + 1}T01:00:00.000Z`,
				messages: [],
				version: 2,
				...(i < 3 ? { extractions: [sampleExtractionRun(1_000 + i)] } : {}),
			};
			fs.writeFileSync(path.join(CHATS_DIR, `${id}.json`), JSON.stringify(record, null, "\t"));
		}
		graphStore.upsertSource({
			id: "src_cost_1",
			filePath: "/vault/notes.md",
			importedAt: "2026-10-01T00:00:00.000Z",
			extractions: [sampleExtractionRun(2_000)],
		});

		const readSpy = t.mock.method(fs, "readFileSync");
		const getChatSpy = t.mock.method(stores.chatStore, "getChat");

		// True cold graphCosts(): at most 1N chat file reads (never 2N), 0 getChat calls.
		const coldSummary = graphCosts();
		assert.equal(coldSummary.stages.extraction.runs, 4);
		assert.ok(coldSummary.totalDollars > 0);
		assert.equal(getChatSpy.mock.callCount(), 0);
		const coldChatReads = readSpy.mock.calls.filter((c) => String(c.arguments[0]).startsWith(CHATS_DIR)).length;
		assert.equal(coldChatReads, chatCount, "cold graphCosts should read each chat file once (1N, not 2N)");

		// Subsequent listChats() and warm graphCosts() perform 0 disk reads.
		readSpy.mock.resetCalls();
		assert.equal(chatStore.listChats().length, chatCount);
		const warmSummary = graphCosts();
		assert.equal(warmSummary.stages.extraction.runs, 4);
		assert.equal(
			readSpy.mock.calls.filter((c) => {
				const p = String(c.arguments[0]);
				return p.startsWith(CHATS_DIR) || p.startsWith(GRAPH_DIR);
			}).length,
			0,
			"warm graphCosts and listChats should perform zero disk reads",
		);

		// Adding an extraction to a previously negative-hit chat invalidates and updates totals.
		chatStore.appendExtractionUsage("chat_cost_5", sampleExtractionRun(3_000));
		assert.equal(graphCosts().stages.extraction.runs, 5);

		// Renaming a chat updates recent run titles in graphCosts.
		chatStore.renameChat("chat_cost_0", "Renamed Top Run");
		chatStore.appendExtractionUsage("chat_cost_0", sampleExtractionRun(9_000));
		assert.equal(graphCosts().runs[0]?.title, "Renamed Top Run");

		// Adding source usage and deleting a chat update totals immediately.
		graphStore.appendSourceUsage("src_cost_1", sampleExtractionRun(9_500));
		assert.equal(graphCosts().stages.extraction.runs, 7);
		assert.equal(chatStore.deleteChat("chat_cost_5"), true);
		assert.equal(graphCosts().stages.extraction.runs, 6);
	});
});

describe("chatStore hybrid (mtimeMs, size, ino) listChats cache", () => {
	it("serves warm listChats without reading files and isolates returned summary mutations", (t) => {
		const a = chatStore.createChat("Session Alpha");
		chatStore.saveSettings(a.id, { model: { provider: "openai", id: "gpt-5" }, thinkingLevel: "medium" });
		chatStore.saveMessages(a.id, [{ role: "user", content: "hi", timestamp: 1 }] as never);
		const b = chatStore.createChat("Session Beta", "practice");

		const first = chatStore.listChats();
		assert.equal(first.length, 2);

		// Mutate returned summaries (top-level + nested settings) to verify isolation.
		const listedA = first.find((c) => c.id === a.id)!;
		listedA.title = "Mutated";
		listedA.settings!.model!.id = "mutated-model";
		listedA.messageCount = 999;

		const readSpy = t.mock.method(fs, "readFileSync");
		const second = chatStore.listChats();
		const freshA = second.find((c) => c.id === a.id)!;
		assert.equal(freshA.title, "Session Alpha");
		assert.equal(freshA.settings?.model?.id, "gpt-5");
		assert.equal(freshA.messageCount, 1);
		assert.equal(second.find((c) => c.id === b.id)?.kind, "practice");
		assert.equal(
			readSpy.mock.calls.filter((c) => String(c.arguments[0]).startsWith(CHATS_DIR)).length,
			0,
			"warm listChats must not re-read chat files",
		);
	});

	it("updates immediately on local mutations, external atomic writes/deletes, and getChat in-place edits", () => {
		const c = chatStore.createChat("Initial Title");
		assert.equal(chatStore.listChats()[0]?.title, "Initial Title");

		chatStore.renameChat(c.id, "Locally Renamed");
		assert.equal(chatStore.listChats()[0]?.title, "Locally Renamed");

		chatStore.saveMessages(c.id, [
			{ role: "user", content: "q1", timestamp: 1 },
			{ role: "assistant", content: [{ type: "text", text: "a1" }], timestamp: 2 },
		] as never);
		assert.equal(chatStore.listChats()[0]?.messageCount, 2);

		// Child-process atomic replace & new file create + unlink.
		const chatPath = path.join(CHATS_DIR, `${c.id}.json`);
		const extId = "chat_ext_created";
		const extPath = path.join(CHATS_DIR, `${extId}.json`);
		const script = `
			const fs = require("node:fs");
			const chatPath = ${JSON.stringify(chatPath)};
			const extPath = ${JSON.stringify(extPath)};
			const rec = JSON.parse(fs.readFileSync(chatPath, "utf8"));
			rec.title = "Atomic Child Rename";
			const tmp = chatPath + ".tmp-child";
			fs.writeFileSync(tmp, JSON.stringify(rec, null, "\\t"));
			fs.renameSync(tmp, chatPath);
			fs.writeFileSync(extPath, JSON.stringify({
				id: ${JSON.stringify(extId)},
				title: "External Created",
				createdAt: "2026-10-01T00:00:00.000Z",
				updatedAt: "2099-01-01T00:00:00.000Z",
				messages: [],
				version: 2,
			}, null, "\\t"));
		`;
		const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
		assert.equal(child.status, 0, child.stderr);

		const afterChild = chatStore.listChats();
		assert.equal(afterChild.length, 2);
		assert.equal(afterChild[0]?.id, extId);
		assert.equal(afterChild.find((x) => x.id === c.id)?.title, "Atomic Child Rename");

		// External unlink + raw in-place edit picked up synchronously by getChat().
		fs.unlinkSync(extPath);
		assert.deepEqual(chatStore.listChats().map((x) => x.id), [c.id]);

		const inPlace = JSON.parse(fs.readFileSync(chatPath, "utf8")) as ChatRecord;
		inPlace.title = "Edited In Place With Extra Bytes";
		fs.writeFileSync(chatPath, JSON.stringify(inPlace, null, "\t"));
		assert.equal(chatStore.getChat(c.id)?.title, inPlace.title);
		assert.equal(chatStore.listChats()[0]?.title, inPlace.title);

		assert.equal(chatStore.deleteChat(c.id), true);
		assert.deepEqual(chatStore.listChats(), []);
	});

	it("preserves future-version refusal, corrupt quarantine/skipping, and EACCES error reporting", (t) => {
		const valid = chatStore.createChat("Valid Chat");
		const corruptPath = path.join(CHATS_DIR, "chat_corrupt_case.json");
		const futurePath = path.join(CHATS_DIR, "chat_future_case.json");
		fs.writeFileSync(corruptPath, "{broken");
		fs.writeFileSync(
			futurePath,
			JSON.stringify({ id: "chat_future_case", title: "Future", createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z", messages: [], version: 999 }),
		);

		assert.deepEqual(chatStore.listChats().map((c) => c.id), [valid.id]);

		// Repairing the corrupt file in place without changing dir entries recovers cleanly.
		fs.writeFileSync(
			corruptPath,
			JSON.stringify({ id: "chat_corrupt_case", title: "Repaired", createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2099-01-01T00:00:00.000Z", messages: [], version: 2 }),
		);
		assert.deepEqual(chatStore.listChats().map((c) => c.id), ["chat_corrupt_case", valid.id]);

		const origReaddir = fs.readdirSync;
		t.mock.method(fs, "readdirSync", (...args: Parameters<typeof origReaddir>) => {
			if (String(args[0]) === CHATS_DIR) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
			return origReaddir(...args);
		});
		try {
			assert.deepEqual(chatStore.listChats(), []);
			assert.equal(getStorageHealthSnapshot().incidents.some((i) => i.store === "chats" && i.kind === "directory_error"), true);
		} finally {
			t.mock.restoreAll();
		}
	});
});

describe("graphStore (mtimeMs, size, ino) caches & safety", () => {
	const sampleNode = (id: string): GraphNode => ({
		id,
		name: `Node ${id}`,
		statement: `Statement ${id}`,
		aliases: ["alias-1"],
		createdAt: "2026-10-01T00:00:00.000Z",
		provenance: [{ chatId: "c1", messageId: "m1" }],
	});
	const sampleChain = (id: string): GraphChain => ({
		id,
		premises: ["n1"],
		conclusion: "n2",
		createdAt: "2026-10-01T00:00:00.000Z",
		provenance: [{ chatId: "c1", messageId: "" }],
	});

	it("caches ledgers, positions, and sources across warm reads and isolates mutations", (t) => {
		graphStore.appendNode(sampleNode("n1"));
		graphStore.appendNode(sampleNode("n2"));
		graphStore.appendChain(sampleChain("arg_1"));
		const cp: SessionCheckpoint = { chatId: "c1", foldedAt: "2026-10-01T00:00:00.000Z" };
		graphStore.appendCheckpoint(cp);
		const cov: CoverageEntry = { chatId: "c1", fp: "abc", tokens: 42, foldedAt: "2026-10-01T00:00:00.000Z" };
		graphStore.appendCoverage(cov);
		graphStore.writePositions({ n1: { x: 10, y: 20 } });
		const src: NotesSource = {
			id: "src_cache_1",
			filePath: "/vault/note.md",
			importedAt: "2026-10-01T00:00:00.000Z",
			extractions: [sampleExtractionRun(1_000)],
		};
		graphStore.upsertSource(src);

		// Populate ledger caches with initial reads.
		const n0 = graphStore.readNodes();
		const c0 = graphStore.readChains();
		const cp0 = graphStore.readCheckpoints();
		const cov0 = graphStore.readCoverage();
		const pos0 = graphStore.readPositions();
		const src0 = graphStore.readSources();

		// Mutate every returned collection and nested object.
		n0[0]!.aliases.push("mutated");
		n0[0]!.provenance.push({ chatId: "evil", messageId: "evil" });
		c0[0]!.premises.push("n999");
		cp0[0]!.foldedAt = "mutated";
		cov0[0]!.tokens = -1;
		pos0.n1!.x = 9999;
		src0[0]!.extractions!.push(sampleExtractionRun(9_999));

		const readSpy = t.mock.method(fs, "readFileSync");
		assert.deepEqual(graphStore.readNodes()[0]?.aliases, ["alias-1"]);
		assert.equal(graphStore.readNodes()[0]?.provenance.length, 1);
		assert.deepEqual(graphStore.readChains()[0]?.premises, ["n1"]);
		assert.equal(graphStore.readCheckpoints()[0]?.foldedAt, "2026-10-01T00:00:00.000Z");
		assert.equal(graphStore.readCoverage()[0]?.tokens, 42);
		assert.equal(graphStore.readPositions().n1?.x, 10);
		assert.equal(graphStore.readSources()[0]?.extractions?.length, 1);
		assert.equal(
			readSpy.mock.calls.filter((c) => String(c.arguments[0]).startsWith(GRAPH_DIR)).length,
			0,
			"warm graphStore reads should not call fs.readFileSync",
		);
	});

	it("invalidates immediately on appends, rewrites, external edits, deletions, and newer format stamps", async () => {
		graphStore.appendNode(sampleNode("n1"));
		assert.equal(graphStore.readNodes().length, 1);

		// Rapid same-tick append & rewrite invalidate immediately.
		graphStore.appendNode(sampleNode("n2"));
		assert.equal(graphStore.readNodes().length, 2);
		graphStore.rewriteLedgers({ nodes: [sampleNode("n1")] });
		assert.deepEqual(graphStore.readNodes().map((n) => n.id), ["n1"]);

		// External append & deletion are detected synchronously via stat (size/ENOENT).
		fs.appendFileSync(config.LEDGER_FILES.nodes, `${JSON.stringify(sampleNode("n3"))}\n`, "utf-8");
		assert.deepEqual(graphStore.readNodes().map((n) => n.id), ["n1", "n3"]);
		fs.rmSync(config.LEDGER_FILES.nodes, { force: true });
		assert.deepEqual(graphStore.readNodes(), []);

		// Torn ledger lines still record and dismiss corrupt_lines incidents cleanly.
		graphStore.appendNode(sampleNode("n1"));
		fs.appendFileSync(config.LEDGER_FILES.nodes, "{torn-line\n", "utf-8");
		assert.equal(graphStore.readNodes().length, 1);
		const snap1 = await (await storageHealthGetResponse()).json() as { incidents: Array<{ store: string; kind: string; corruptLineCount?: number }> };
		assert.equal(snap1.incidents.find((i) => i.store === "graph-ledger")?.corruptLineCount, 1);
		await storageHealthPostResponse(new Request("http://localhost/api/storage/health", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ op: "dismiss" }),
		}));
		// Repeat warm read keeps dismissed incident suppressed.
		assert.equal(graphStore.readNodes().length, 1);
		assert.equal(getStorageHealthSnapshot().incidents.length, 0);

		// Newer format.json refuses even when ledgers are cached!
		fs.writeFileSync(config.GRAPH_FORMAT_FILE, JSON.stringify({ version: 99 }), "utf-8");
		assert.throws(() => graphStore.readNodes(), /older than its data/);
		assert.throws(() => graphStore.graphRevision?.(), /older than its data/);
	});
});

describe("getGraph memoization & graphView composite cache", () => {
	it("memoizes getGraph by graphRevision, isolates mutations, and bypasses fakes/spread wrappers", () => {
		let rev: string | null = "rev-1";
		let nodeReadCount = 0;
		const backingNodes: GraphNode[] = [
			{ id: "n1", name: "N1", statement: "S1", aliases: [], createdAt: "2026-10-01T00:00:00.000Z", provenance: [{ chatId: "c1", messageId: "m1" }] },
		];
		const fakeWithRev = {
			readNodes: () => {
				nodeReadCount++;
				return backingNodes;
			},
			readChains: () => [],
			graphRevision: () => rev,
		};

		const g1 = getGraph(fakeWithRev);
		g1.nodes[0]!.aliases.push("caller-mutation");
		const g2 = getGraph(fakeWithRev);
		assert.equal(nodeReadCount, 1, "unchanged graphRevision should hit memoized DerivedGraph");
		assert.deepEqual(g2.nodes[0]?.aliases, [], "caller mutation must not pollute cached DerivedGraph");

		backingNodes.push({ id: "n2", name: "N2", statement: "S2", aliases: [], createdAt: "2026-10-01T00:00:00.000Z", provenance: [{ chatId: "c1", messageId: "m2" }] });
		rev = "rev-2";
		assert.equal(getGraph(fakeWithRev).nodes.length, 2);
		assert.equal(nodeReadCount, 2);

		// Omitting graphRevision or spreading over graphStore bypasses memoization.
		let fakeReads = 0;
		const unversioned = { readNodes: () => { fakeReads++; return backingNodes; }, readChains: () => [] };
		getGraph(unversioned);
		getGraph(unversioned);
		assert.equal(fakeReads, 2);

		let wrappedReads = 0;
		const wrapped = { ...graphStore, readNodes: () => { wrappedReads++; return []; }, readChains: () => [] };
		getGraph(wrapped);
		getGraph(wrapped);
		assert.equal(wrappedReads, 2, "spread wrappers overriding readNodes must never hit disk revision cache");
	});

	it("caches graphView across warm calls and invalidates on graph, chat, and source-org mutations", (t) => {
		const chat = chatStore.createChat("Graph View Session");
		graphStore.appendNode({
			id: "n_gv_1",
			name: "Alpha",
			statement: "Alpha statement",
			aliases: [],
			createdAt: "2026-10-01T00:00:00.000Z",
			provenance: [{ chatId: chat.id, messageId: "m1" }],
		});
		graphStore.writePositions({ n_gv_1: { x: 11, y: 22 } });
		graphStore.upsertSource({ id: "src_gv_1", filePath: "/vault/gv.md", importedAt: "2026-10-01T00:00:00.000Z" });
		graphStore.appendNode({
			id: "n_gv_2",
			name: "Beta",
			statement: "Beta statement",
			aliases: [],
			createdAt: "2026-10-01T00:00:00.000Z",
			provenance: [{ chatId: "src_gv_1", messageId: "" }],
		});

		const v1 = graphView();
		assert.equal(v1.sessions[chat.id], "Graph View Session");
		assert.equal(v1.positions?.n_gv_1?.x, 11);

		// Large read-only dictionaries are frozen; envelope arrays/maps are shallow copies.
		assert.equal(Object.isFrozen(v1.nodeSessions), true);
		assert.equal(Object.isFrozen(v1.nodeSessions.n_gv_1), true);
		assert.equal(Object.isFrozen(v1.positions), true);
		assert.equal(Object.isFrozen(v1.positions?.n_gv_1), true);
		assert.throws(() => { (v1.nodeSessions.n_gv_1 as string[]).push("tamper"); }, TypeError);
		v1.sessions[chat.id] = "Caller Tamper";
		v1.nodes.pop();

		const readSpy = t.mock.method(fs, "readFileSync");
		const v2 = graphView();
		assert.equal(v2.nodes.length, 2);
		assert.equal(v2.sessions[chat.id], "Graph View Session");
		assert.equal(
			readSpy.mock.calls.filter((c) => {
				const p = String(c.arguments[0]);
				return p.startsWith(GRAPH_DIR) || p.startsWith(CHATS_DIR);
			}).length,
			0,
			"warm graphView should perform zero disk reads",
		);

		// Chat rename invalidates graphView sessions map immediately.
		chatStore.renameChat(chat.id, "Updated Session Title");
		assert.equal(graphView().sessions[chat.id], "Updated Session Title");

		// Position update invalidates graphView positions immediately.
		graphStore.writePositions({ n_gv_1: { x: 99, y: 88 }, n_gv_2: { x: 1, y: 2 } });
		assert.equal(graphView().positions?.n_gv_1?.x, 99);

		// Source organization display-name override invalidates cluster labels immediately.
		graphStore.appendNode({ id: "n_gv_3", name: "Gamma", statement: "Gamma", aliases: [], createdAt: "2026-10-01T00:00:00.000Z", provenance: [{ chatId: "src_gv_1", messageId: "" }] });
		graphStore.appendNode({ id: "n_gv_4", name: "Delta", statement: "Delta", aliases: [], createdAt: "2026-10-01T00:00:00.000Z", provenance: [{ chatId: "src_gv_1", messageId: "" }] });
		const org = emptySourceOrganization();
		org.placements.src_gv_1 = { folderId: null, name: "Custom Notes Name" };
		sourceOrganizationStore.write(org);
		assert.equal(graphView().clusters.find((c) => c.id === "src_gv_1")?.label, "Custom Notes Name");

		// Deleting the chat removes it from graphView sessions.
		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(graphView().sessions[chat.id], undefined);
	});
});
