import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import type {
	GraphChain,
	GraphNode,
	GraphSnapshot,
	PluginBackendContext,
	PluginCleanup,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { findSyllabusNode, TIER_IDS, TRACK_IDS } from "../src/domain.ts";
import type { AddNodeOutput, StateMutationOutput, StudioState } from "../src/protocol.ts";

function makeTempDir(prefix = "olympiad-studio-backend-test-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object") {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child);
		}
	}
	return value;
}

function poisonService<T extends object>(label: string): T {
	return new Proxy({} as T, {
		get(_target, prop) {
			throw new Error(`Forbidden backend service access: ${label}.${String(prop)}`);
		},
	});
}

function makeGraphSnapshot(): GraphSnapshot {
	const propositions: GraphNode[] = [
		{
			id: "n_vieta",
			name: "Vieta's Formulas",
			statement: "Symmetric sums of polynomial roots equal signed coefficient ratios.",
			aliases: ["Vieta formula"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
		},
		{
			id: "n_amgm",
			name: "AM-GM Inequality",
			statement: "The arithmetic mean of non-negative reals is at least the geometric mean.",
			aliases: ["Cauchy-Schwarz companion"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-1", messageId: "msg-2" }],
		},
		{
			id: "n_gauss",
			name: "Gauss's Law",
			statement: "Closed electric flux equals enclosed charge divided by permittivity.",
			aliases: ["Gauss law"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-2", messageId: "msg-3" }],
		},
		{
			id: "n_dinic",
			name: "Dinic Blocking Flows",
			statement: "Layered level graphs compute maximum flow efficiently via Dinic algorithm.",
			aliases: ["max-flow min-cut"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-3", messageId: "msg-4" }],
		},
		{
			id: "n_attn",
			name: "Self-Attention Mechanism",
			statement: "Scaled dot-product self-attention weights value vectors in a transformer architecture.",
			aliases: ["self-attention"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-4", messageId: "msg-5" }],
		},
	];
	const chains: GraphChain[] = [
		{
			id: "arg_alg_1",
			premises: ["n_vieta"],
			conclusion: "n_amgm",
			provenance: [{ chatId: "chat-1", messageId: "msg-2" }],
			createdAt: "2026-12-22T00:00:00.000Z",
		},
	];
	return deepFreeze({
		nodes: propositions,
		propositions,
		edges: [{ from: "n_vieta", to: "n_amgm" }],
		logicalEdges: [{ from: "n_vieta", to: "n_amgm" }],
		impLinks: [],
		chains,
		sessions: { "chat-1": "Algebra warmup" },
		fileSources: {},
		nodeSessions: { n_vieta: ["chat-1"], n_amgm: ["chat-1"] },
		clusters: [],
	});
}

function createBackendHarness(dataDirectory: string, graph: GraphSnapshot = makeGraphSnapshot()) {
	const controller = new AbortController();
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const registeredWorkers = new Set<string>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const cleanups: PluginCleanup[] = [];
	let graphReadCount = 0;

	const ctx: PluginBackendContext = {
		manifest: {
			apiVersion: 1,
			id: "olympiad-studio",
			name: "Olympiad Studio",
			version: "0.1.0",
			minAppVersion: "0.9.0",
			main: "main.js",
			backend: "backend.cjs",
			styles: "styles.css",
		},
		directory: path.resolve(dataDirectory, ".."),
		dataDirectory,
		signal: controller.signal,
		cleanup(fn) {
			cleanups.push(fn);
		},
		learning: {
			directory: path.join(os.tmpdir(), "readonly-learning"),
			listSessions() {
				return [];
			},
			getSession() {
				return null;
			},
			graph() {
				graphReadCount++;
				return graph;
			},
			readGraphFile() {
				throw new Error("readGraphFile should not be required for Olympiad Studio tracer bullet");
			},
		},
		inference: poisonService("ctx.inference"),
		agents: poisonService("ctx.agents"),
		workers: {
			register(definition) {
				if (registeredWorkers.has(definition.id)) {
					throw new Error(`Duplicate worker registered: ${definition.id}`);
				}
				registeredWorkers.add(definition.id);
				return () => {
					registeredWorkers.delete(definition.id);
				};
			},
			list() {
				return [];
			},
			start() {
				throw new Error("Forbidden backend service access: ctx.workers.start");
			},
			get() {
				throw new Error("Forbidden backend service access: ctx.workers.get");
			},
			subscribe() {
				throw new Error("Forbidden backend service access: ctx.workers.subscribe");
			},
			wait() {
				throw new Error("Forbidden backend service access: ctx.workers.wait");
			},
			cancel() {
				throw new Error("Forbidden backend service access: ctx.workers.cancel");
			},
			async dispose() {},
		},
		createBackgroundTool() {
			throw new Error("Forbidden backend service access: createBackgroundTool");
		},
		registerInstructions() {
			throw new Error("Forbidden backend service access: registerInstructions");
		},
		registerTools() {
			throw new Error("Forbidden backend service access: registerTools");
		},
		registerQuestionType() {
			throw new Error("Forbidden backend service access: registerQuestionType");
		},
		registerProblemType() {
			throw new Error("Forbidden backend service access: registerProblemType");
		},
		handle(name, handler) {
			if (handlers.has(name)) {
				throw new Error(`Duplicate handler registered: ${name}`);
			}
			handlers.set(name, handler);
			return () => {
				handlers.delete(name);
			};
		},
		events: {
			on() {
				return () => {};
			},
			emit(topic, data) {
				if (controller.signal.aborted) return;
				emitted.push({ topic, data });
			},
		},
	};

	const dispose = activate(ctx);

	async function call<T>(name: string, input?: unknown): Promise<T> {
		const handler = handlers.get(name);
		assert.ok(handler, `Expected registered handler "${name}"`);
		return (await handler(input)) as T;
	}

	async function deactivate(): Promise<void> {
		controller.abort();
		dispose();
		for (const fn of cleanups.splice(0).reverse()) {
			await fn();
		}
	}

	return {
		ctx,
		handlers,
		registeredWorkers,
		emitted,
		dispose,
		call,
		deactivate,
		get graphReadCount() {
			return graphReadCount;
		},
	};
}

describe("Olympiad Studio backend RPC activation and persistence", () => {
	test("initializes stores exclusively inside dataDirectory and returns full read-only state without model or graph writes", async () => {
		const outer = makeTempDir();
		const dataDir = path.join(outer, "plugin-data");
		const harness = createBackendHarness(dataDir);
		try {
			assert.equal(harness.registeredWorkers.has("olympiad-task-parser-v1"), true);
			assert.deepEqual(fs.readdirSync(outer), ["plugin-data"]);
			assert.deepEqual(
				fs.readdirSync(dataDir).sort(),
				["attempts.json", "settings.json", "syllabus.json", "tasks.json"],
			);

			const state = await harness.call<StudioState>("get-state");
			assert.deepEqual(
				state.tracks.map((t) => t.id),
				[...TRACK_IDS],
			);
			assert.deepEqual(
				state.tiers.map((t) => t.id),
				[...TIER_IDS],
			);
			assert.equal(state.settings.defaultTrack, "IMO");
			assert.equal(state.ledgers.tasksCount, 0);
			assert.equal(state.ledgers.attemptsCount, 0);
			assert.deepEqual(state.revisions, {
				syllabus: 1,
				settings: 1,
				tasks: 1,
				attempts: 1,
				drafts: 0,
				reattempts: 0,
				placement: 0,
			});
			assert.equal(fs.existsSync(path.join(dataDir, "placement.json")), false);
			assert.deepEqual(state.recoveryNotices, []);
			assert.equal(harness.graphReadCount, 1);

			assert.equal(state.coverage.IMO["imo-alg"]?.status, "covered");
			assert.equal(state.coverage.IMO["imo-alg"]?.subtreePropositionCount, 2);
			assert.equal(state.coverage.IMO["imo-alg"]?.subtreeChainCount, 1);
			assert.equal(state.coverage.IPhO["ipho-em-stat"]?.directPropositionCount, 1);
			assert.equal(state.coverage.IOI["ioi-graph-flow"]?.directPropositionCount, 1);
			assert.equal(state.coverage.IAIO["iaio-dl-attn"]?.directPropositionCount, 1);
		} finally {
			await harness.deactivate();
			cleanupDir(outer);
		}
	});

	test("persists full syllabus CRUD and settings updates atomically across deactivation and fresh reactivation", async () => {
		const dataDir = makeTempDir();
		const first = createBackendHarness(dataDir);
		try {
			const initial = await first.call<StudioState>("get-state");

			const savedSettings = await first.call<StateMutationOutput>("save-settings", {
				defaultTrack: "IOI",
				tierSoloMinutes: { T1: 15, T3: 75 },
				expectedRevision: initial.revisions.settings,
			});
			assert.equal(savedSettings.state.settings.defaultTrack, "IOI");
			assert.equal(savedSettings.state.settings.tierSoloMinutes.T1, 15);
			assert.equal(savedSettings.state.settings.tierSoloMinutes.T3, 75);
			assert.equal(savedSettings.state.settings.tierSoloMinutes.T5, 240);
			assert.equal(savedSettings.state.revisions.settings, 2);
			assert.deepEqual(first.emitted.at(-1), { topic: "changed", data: { kind: "settings" } });

			const addedRoot = await first.call<AddNodeOutput>("add-node", {
				trackId: "IOI",
				parentId: null,
				title: "Interactive & Communication Tasks",
				tier: "T3",
				expectedRevision: savedSettings.state.revisions.syllabus,
			});
			assert.match(addedRoot.nodeId, /^node_/);
			const createdRoot = findSyllabusNode(addedRoot.state.syllabi.IOI, addedRoot.nodeId);
			assert.ok(createdRoot);
			assert.equal(createdRoot.soloMinutes, 75, "omitted soloMinutes should default to configured tier budget");
			assert.equal(addedRoot.state.revisions.syllabus, 2);
			assert.deepEqual(first.emitted.at(-1), {
				topic: "changed",
				data: { kind: "syllabus", trackId: "IOI" },
			});

			const addedChild = await first.call<AddNodeOutput>("add-node", {
				trackId: "IOI",
				parentId: addedRoot.nodeId,
				title: "Binary Search on Hidden Oracles",
				tier: "T1",
				soloMinutes: 20,
				notes: "Check query bounds first.",
				keywords: ["binary search", "oracle query"],
				expectedRevision: addedRoot.state.revisions.syllabus,
			});
			assert.equal(addedChild.state.revisions.syllabus, 3);

			const renamed = await first.call<StateMutationOutput>("rename-node", {
				trackId: "IOI",
				nodeId: addedChild.nodeId,
				title: "Adaptive Oracle Binary Search",
				expectedRevision: addedChild.state.revisions.syllabus,
			});
			assert.equal(
				findSyllabusNode(renamed.state.syllabi.IOI, addedChild.nodeId)?.title,
				"Adaptive Oracle Binary Search",
			);

			const reordered = await first.call<StateMutationOutput>("reorder-node", {
				trackId: "IOI",
				nodeId: addedRoot.nodeId,
				direction: -1,
				expectedRevision: renamed.state.revisions.syllabus,
			});
			assert.equal(reordered.state.syllabi.IOI[3]?.id, addedRoot.nodeId);

			const annotated = await first.call<StateMutationOutput>("annotate-node", {
				trackId: "IOI",
				nodeId: addedChild.nodeId,
				notes: "Verify worst-case query budget and interactive flush.",
				tier: "T2",
				soloMinutes: 40,
				keywords: ["interactive query", "binary search"],
				expectedRevision: reordered.state.revisions.syllabus,
			});
			const updatedChild = findSyllabusNode(annotated.state.syllabi.IOI, addedChild.nodeId);
			assert.ok(updatedChild);
			assert.equal(updatedChild.notes, "Verify worst-case query budget and interactive flush.");
			assert.equal(updatedChild.tier, "T2");
			assert.equal(updatedChild.soloMinutes, 40);
			assert.deepEqual(updatedChild.keywords, ["interactive query", "binary search"]);
			assert.equal(annotated.state.revisions.syllabus, 6);

			await first.deactivate();
			assert.equal(first.handlers.size, 0, "deactivation must unregister every handler");
			assert.equal(first.registeredWorkers.size, 0, "deactivation must unregister parser worker");
			first.dispose();
			assert.equal(fs.existsSync(path.join(dataDir, "syllabus.json")), true, "deactivation must preserve saved data");

			const second = createBackendHarness(dataDir);
			try {
				const reloaded = await second.call<StudioState>("get-state");
				assert.equal(reloaded.settings.defaultTrack, "IOI");
				assert.equal(reloaded.settings.tierSoloMinutes.T1, 15);
				assert.equal(reloaded.settings.tierSoloMinutes.T3, 75);
				assert.equal(reloaded.revisions.settings, 2);
				assert.equal(reloaded.revisions.syllabus, 6);
				assert.equal(reloaded.syllabi.IOI[3]?.id, addedRoot.nodeId);
				const reloadedChild = findSyllabusNode(reloaded.syllabi.IOI, addedChild.nodeId);
				assert.ok(reloadedChild);
				assert.equal(reloadedChild.title, "Adaptive Oracle Binary Search");
				assert.equal(reloadedChild.notes, "Verify worst-case query budget and interactive flush.");
				assert.equal(reloadedChild.tier, "T2");
				assert.equal(reloadedChild.soloMinutes, 40);
			} finally {
				await second.deactivate();
			}
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("restores corrupt primary from valid .bak with non-silent recoveryNotices and never downgrades unsupported future versions", async () => {
		const dataDir = makeTempDir();
		try {
			const seed = createBackendHarness(dataDir);
			const initial = await seed.call<StudioState>("get-state");
			await seed.call<StateMutationOutput>("save-settings", {
				defaultTrack: "IPhO",
				expectedRevision: initial.revisions.settings,
			});
			await seed.call<StateMutationOutput>("save-settings", {
				defaultTrack: "IOI",
				expectedRevision: 2,
			});
			await seed.deactivate();

			// Corrupt settings.json when valid .bak (rev 2, IPhO) exists.
			const settingsPath = path.join(dataDir, "settings.json");
			const corruptBytes = "{ corrupt settings";
			fs.writeFileSync(settingsPath, corruptBytes, "utf8");

			const recovered = createBackendHarness(dataDir);
			try {
				const state = await recovered.call<StudioState>("get-state");
				assert.equal(state.settings.defaultTrack, "IPhO");
				assert.equal(state.revisions.settings, 2);
				assert.equal(state.recoveryNotices.length, 1);
				assert.match(state.recoveryNotices[0]!, /settings\.json.*settings\.json\.bak.*corrupt-/);
			} finally {
				await recovered.deactivate();
			}

			// Now write an unsupported future schema version while a valid .bak exists -> must NOT downgrade or quarantine!
			const futurePayload = JSON.stringify({ version: 99, revision: 5, value: {} });
			fs.writeFileSync(settingsPath, futurePayload, "utf8");
			const beforeCorruptCount = fs
				.readdirSync(dataDir)
				.filter((name) => name.startsWith("settings.json.corrupt-")).length;

			const futureHarness = createBackendHarness(dataDir);
			try {
				await assert.rejects(() => futureHarness.call("get-state"), /settings\.json.*version 99/i);
				assert.equal(fs.readFileSync(settingsPath, "utf8"), futurePayload);
				assert.equal(
					fs.readdirSync(dataDir).filter((name) => name.startsWith("settings.json.corrupt-")).length,
					beforeCorruptCount,
				);
			} finally {
				await futureHarness.deactivate();
			}
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("surfaces corrupt or unsupported stores cleanly without crashing activation or altering files on disk", async () => {
		for (const scenario of [
			{ name: "corrupt JSON", payload: "{ broken json", expectsQuarantine: true },
			{
				name: "unsupported schema version",
				payload: JSON.stringify({ version: 99, revision: 1, value: {} }),
				expectsQuarantine: false,
			},
		]) {
			const dataDir = makeTempDir();
			try {
				const seed = createBackendHarness(dataDir);
				await seed.deactivate();

				const syllabusPath = path.join(dataDir, "syllabus.json");
				fs.writeFileSync(syllabusPath, scenario.payload, "utf8");

				const harness = createBackendHarness(dataDir);
				try {
					assert.ok(harness.handlers.has("get-state"), `activate() must succeed despite ${scenario.name}`);
					await assert.rejects(() => harness.call("get-state"), /syllabus\.json.*unchanged/i);
					await assert.rejects(
						() =>
							harness.call("add-node", {
								trackId: "IMO",
								parentId: null,
								title: "Blocked",
								tier: "T1",
								expectedRevision: 1,
							}),
						/syllabus\.json.*unchanged/i,
					);
					await assert.rejects(
						() =>
							harness.call("rename-node", {
								trackId: "IMO",
								nodeId: "imo-alg",
								title: "Blocked",
								expectedRevision: 1,
							}),
						/syllabus\.json.*unchanged/i,
					);
					await assert.rejects(
						() =>
							harness.call("reorder-node", {
								trackId: "IMO",
								nodeId: "imo-alg",
								direction: 1,
								expectedRevision: 1,
							}),
						/syllabus\.json.*unchanged/i,
					);
					await assert.rejects(
						() =>
							harness.call("annotate-node", {
								trackId: "IMO",
								nodeId: "imo-alg",
								notes: "Blocked",
								expectedRevision: 1,
							}),
						/syllabus\.json.*unchanged/i,
					);
					await assert.rejects(
						() =>
							harness.call("save-settings", {
								defaultTrack: "IPhO",
								expectedRevision: 1,
							}),
						/syllabus\.json.*unchanged/i,
					);
					assert.equal(
						fs.readFileSync(syllabusPath, "utf8"),
						scenario.payload,
						`${scenario.name} file must remain byte-for-byte intact`,
					);
					const quarantineFiles = fs
						.readdirSync(dataDir)
						.filter((name) => name.startsWith("syllabus.json.corrupt-"));
					assert.equal(
						quarantineFiles.length,
						scenario.expectsQuarantine ? 1 : 0,
						`${scenario.name} quarantine file count mismatch`,
					);
				} finally {
					await harness.deactivate();
				}
			} finally {
				cleanupDir(dataDir);
			}
		}
	});

	test("rejects malformed inputs, extra fields, out-of-range settings, stale revisions, and calls after abort", async () => {
		const dataDir = makeTempDir();
		const harness = createBackendHarness(dataDir);
		try {
			const state = await harness.call<StudioState>("get-state");
			const syllabusBefore = fs.readFileSync(path.join(dataDir, "syllabus.json"), "utf8");
			const settingsBefore = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");

			await assert.rejects(() => harness.call("get-state", { unexpected: true }));
			await assert.rejects(() => harness.call("add-node", null));
			await assert.rejects(() =>
				harness.call("add-node", {
					trackId: "IMO",
					parentId: null,
					title: "Extra Field",
					tier: "T1",
					expectedRevision: state.revisions.syllabus,
					extra: 123,
				}),
			);
			await assert.rejects(() =>
				harness.call("add-node", {
					trackId: "IMO",
					parentId: null,
					title: "Missing Rev",
					tier: "T1",
				}),
			);
			await assert.rejects(() =>
				harness.call("add-node", {
					trackId: "IMO",
					parentId: null,
					title: "Stale Rev",
					tier: "T1",
					expectedRevision: 99,
				}),
				/conflict/i,
			);
			await assert.rejects(() =>
				harness.call("reorder-node", {
					trackId: "IMO",
					nodeId: "imo-alg",
					direction: 2,
					expectedRevision: state.revisions.syllabus,
				}),
			);
			await assert.rejects(() =>
				harness.call("reorder-node", {
					trackId: "IMO",
					nodeId: "imo-alg",
					direction: -1,
					expectedRevision: state.revisions.syllabus,
				}),
			);
			await assert.rejects(() =>
				harness.call("save-settings", {
					defaultTrack: "IChO",
					expectedRevision: state.revisions.settings,
				}),
			);
			await assert.rejects(() =>
				harness.call("save-settings", {
					tierSoloMinutes: { T1: 500 },
					expectedRevision: state.revisions.settings,
				}),
				/T1.*10.*25/i,
			);
			await assert.rejects(() =>
				harness.call("save-settings", {
					tierSoloMinutes: { T9: 20 },
					expectedRevision: state.revisions.settings,
				}),
			);
			await assert.rejects(() =>
				harness.call("save-settings", {
					defaultTrack: "IPhO",
					expectedRevision: 0,
				}),
				/conflict/i,
			);

			assert.equal(harness.emitted.length, 0, "rejected mutations must not emit notifications");
			assert.equal(fs.readFileSync(path.join(dataDir, "syllabus.json"), "utf8"), syllabusBefore);
			assert.equal(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"), settingsBefore);

			const getStateHandler = harness.handlers.get("get-state")!;
			await harness.deactivate();
			await assert.rejects(async () => getStateHandler(undefined), /not active/i);
		} finally {
			cleanupDir(dataDir);
		}
	});
});
