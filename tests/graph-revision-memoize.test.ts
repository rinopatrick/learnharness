import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";
import { getGraph } from "../src/core/graph.ts";
import type { GraphStore } from "../src/core/ports.ts";

function makeNode(id: string, name = `Node ${id}`): GraphNode {
	return {
		id,
		name,
		statement: `${name} holds`,
		aliases: [`${name} alias`],
		createdAt: "2026-12-01T00:00:00.000Z",
		provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
	};
}

function makeChain(id: string, premises: string[], conclusion: string): GraphChain {
	return {
		id,
		premises,
		conclusion,
		createdAt: "2026-12-01T00:01:00.000Z",
		provenance: [{ chatId: "chat-1", messageId: "msg-2" }],
	};
}

describe("getGraph memoization via GraphStore.graphRevision()", () => {
	it("hits cache on unchanged revision, defensively clones results, and invalidates on revision change", () => {
		let rev: string | number = 1;
		let readNodesCalls = 0;
		let readChainsCalls = 0;
		const nodes: GraphNode[] = [makeNode("n_a", "Alpha"), makeNode("n_b", "Beta")];
		const chains: GraphChain[] = [makeChain("arg_1", ["n_a"], "n_b")];

		const store: Pick<GraphStore, "readNodes" | "readChains" | "graphRevision"> = {
			readNodes() {
				readNodesCalls++;
				return nodes;
			},
			readChains() {
				readChainsCalls++;
				return chains;
			},
			graphRevision() {
				return rev;
			},
		};

		const first = getGraph(store);
		assert.equal(readNodesCalls, 1);
		assert.equal(readChainsCalls, 1);
		assert.equal(first.nodes.length, 2);
		assert.equal(first.chains.length, 1);

		// Mutate every returned container to prove subsequent cache hits are isolated clones.
		first.nodes[0]!.name = "Mutated";
		first.nodes[0]!.aliases.push("poison-alias");
		first.nodes[0]!.provenance[0]!.chatId = "poison-chat";
		first.chains[0]!.premises.push("n_poison");
		first.chains[0]!.provenance[0]!.messageId = "poison-msg";
		first.nodes.pop();
		first.chains.pop();

		const second = getGraph(store);
		assert.equal(readNodesCalls, 1, "unchanged revision hits cache without re-reading nodes");
		assert.equal(readChainsCalls, 1, "unchanged revision hits cache without re-reading chains");
		assert.equal(second.nodes.length, 2);
		assert.equal(second.nodes[0]!.name, "Alpha");
		assert.deepEqual(second.nodes[0]!.aliases, ["Alpha alias"]);
		assert.equal(second.nodes[0]!.provenance[0]!.chatId, "chat-1");
		assert.deepEqual(second.chains[0]!.premises, ["n_a"]);
		assert.equal(second.chains[0]!.provenance[0]!.messageId, "msg-2");

		// Bump revision -> recomputes on next read.
		nodes.push(makeNode("n_c", "Gamma"));
		rev = 2;
		const third = getGraph(store);
		assert.equal(readNodesCalls, 2);
		assert.equal(readChainsCalls, 2);
		assert.equal(third.nodes.length, 3);
	});

	it("bypasses memoization when graphRevision is omitted or returns null", () => {
		let readCount = 0;
		const withoutRev: Pick<GraphStore, "readNodes" | "readChains"> = {
			readNodes() {
				readCount++;
				return [makeNode("n_1")];
			},
			readChains() {
				readCount++;
				return [];
			},
		};
		getGraph(withoutRev);
		getGraph(withoutRev);
		assert.equal(readCount, 4);

		let nullReadCount = 0;
		const nullRev: Pick<GraphStore, "readNodes" | "readChains" | "graphRevision"> = {
			readNodes() {
				nullReadCount++;
				return [makeNode("n_1")];
			},
			readChains() {
				nullReadCount++;
				return [];
			},
			graphRevision() {
				return null;
			},
		};
		getGraph(nullRev);
		getGraph(nullRev);
		assert.equal(nullReadCount, 4);
	});
});

describe("fs graphStore.graphRevision() invalidation and format safety", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graph-rev-"));
	const prevDataDir = process.env.LH_DATA_DIR;

	after(() => {
		if (prevDataDir === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = prevDataDir;
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it("invalidates across same-tick writes, rewrites, external appends, and refuses future format stamps", async () => {
		process.env.LH_DATA_DIR = tmpDir;
		const [{ GRAPH_FORMAT_FILE, LEDGER_FILES }, { graphStore }] = await Promise.all([
			import("../config.ts"),
			import("../src/store/graph.ts"),
		]);

		assert.deepEqual(getGraph(graphStore), { nodes: [], chains: [] });
		const rev0 = graphStore.graphRevision?.();
		assert.equal(typeof rev0, "string");

		// Same-tick appendNode + appendChain writes invalidate immediately.
		const n1 = makeNode("n_one", "One");
		const n2 = makeNode("n_two", "Two");
		graphStore.appendNode(n1);
		const rev1 = graphStore.graphRevision?.();
		assert.notEqual(rev1, rev0);
		assert.equal(getGraph(graphStore).nodes.length, 1);

		graphStore.appendNode(n2);
		const c1 = makeChain("arg_12", ["n_one"], "n_two");
		graphStore.appendChain(c1);
		const rev2 = graphStore.graphRevision?.();
		assert.notEqual(rev2, rev1);
		const derived2 = getGraph(graphStore);
		assert.equal(derived2.nodes.length, 2);
		assert.equal(derived2.chains.length, 1);

		// External append directly on disk invalidates via file stat signature.
		const n3 = makeNode("n_three", "Three");
		fs.appendFileSync(LEDGER_FILES.nodes, `${JSON.stringify(n3)}\n`, "utf-8");
		const rev3 = graphStore.graphRevision?.();
		assert.notEqual(rev3, rev2);
		assert.equal(getGraph(graphStore).nodes.length, 3);

		// rewriteLedgers invalidates even within the same tick.
		graphStore.rewriteLedgers({ nodes: [n1], chains: [] });
		const rev4 = graphStore.graphRevision?.();
		assert.notEqual(rev4, rev3);
		const derived4 = getGraph(graphStore);
		assert.equal(derived4.nodes.length, 1);
		assert.equal(derived4.chains.length, 0);

		// Newer format stamp must still refuse even after a cached read.
		fs.mkdirSync(path.dirname(GRAPH_FORMAT_FILE), { recursive: true });
		fs.writeFileSync(GRAPH_FORMAT_FILE, JSON.stringify({ version: 999 }), "utf-8");
		assert.throws(() => getGraph(graphStore), /format version 999/);
	});
});
