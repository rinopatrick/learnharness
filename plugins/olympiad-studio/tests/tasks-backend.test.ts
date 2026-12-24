import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import type {
	GraphSnapshot,
	ModelCatalogResponse,
	PluginBackendContext,
	PluginCleanup,
	PluginTaskError,
	PluginTaskOutcome,
	PluginTaskSnapshot,
	PluginWorkerDefinition,
	PluginWorkerService,
	PluginWorkerStartOptions,
} from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { PARSER_WORKER_ID } from "../src/parser-worker.ts";
import { createOlympiadStores } from "../src/storage.ts";
import { createTaskRecord } from "../src/tasks.ts";
import type {
	CommitParserDraftOutput,
	CompleteAttemptOutput,
	ConfirmTaskSpoilerUnlockOutput,
	CreateTaskOutput,
	GetParserDraftOutput,
	GetTaskOutput,
	ListTasksOutput,
	ModelRoutingStateOutput,
	ReadTaskSpoilerOutput,
	RequestTaskSpoilerUnlockOutput,
	StartAttemptOutput,
	StartParserDraftOutput,
	StateMutationOutput,
	StudioState,
	UpdateTaskOutput,
} from "../src/protocol.ts";

const PNG_1X1_DATA_URI =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SECRET_SOLUTION = "SECRET_PROOF_STEP_ALPHA_918273645";
const SECRET_SCHEME = "SECRET_RUBRIC_POINTS_BETA_546372819";

function makeTempDir(prefix = "olympiad-studio-tasks-backend-"): string {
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

function makeEmptyGraph(): GraphSnapshot {
	return deepFreeze({
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	});
}

function makeCatalog(overrides?: {
	slots?: Partial<ModelCatalogResponse["slots"]>;
	providers?: ModelCatalogResponse["providers"];
	models?: ModelCatalogResponse["models"];
}): ModelCatalogResponse {
	const models: ModelCatalogResponse["models"] = overrides?.models ?? [
		{
			id: "claude-opus-4-6",
			name: "Claude Opus 4.6",
			provider: "anthropic",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["off", "low", "medium", "high"],
			cost: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
			contextWindow: 200_000,
			maxTokens: 32_000,
		},
		{
			id: "gpt-4.1-mini",
			name: "GPT-4.1 Mini",
			provider: "openai",
			reasoning: false,
			input: ["text"],
			supportedLevels: ["off"],
			cost: { input: 0.4, output: 1.6, cacheRead: 0.1, cacheWrite: 0.4 },
			contextWindow: 128_000,
			maxTokens: 16_384,
		},
		{
			id: "gemini-2.5-flash",
			name: "Gemini 2.5 Flash",
			provider: "google",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["off", "minimal", "low", "medium", "high"],
			cost: { input: 0.15, output: 0.6, cacheRead: 0.04, cacheWrite: 0.15 },
			contextWindow: 1_000_000,
			maxTokens: 65_536,
		},
		{
			id: "deepseek-r1",
			name: "DeepSeek R1",
			provider: "deepseek",
			reasoning: true,
			input: ["text"],
			supportedLevels: ["low", "high"],
			cost: { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
			contextWindow: 64_000,
			maxTokens: 8_192,
		},
	];
	const providers: ModelCatalogResponse["providers"] = overrides?.providers ?? [
		{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
		{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
		{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
		{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: false },
	];
	const slots: ModelCatalogResponse["slots"] = {
		strong: { model: { provider: "anthropic", id: "claude-opus-4-6" }, thinkingLevel: "high" },
		cheap: { model: { provider: "openai", id: "gpt-4.1-mini" } },
		vision: { model: { provider: "google", id: "gemini-2.5-flash" }, thinkingLevel: "medium" },
		...overrides?.slots,
	};
	return deepFreeze({
		models,
		defaults: slots.strong
			? { model: slots.strong.model, thinkingLevel: slots.strong.thinkingLevel }
			: null,
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
		slots,
		providers,
	});
}

interface FakeWorkerTaskEntry {
	snapshot: PluginTaskSnapshot;
	listeners: Set<(snapshot: PluginTaskSnapshot) => void>;
	waiters: Array<{
		resolve: (outcome: PluginTaskOutcome) => void;
		reject: (error: unknown) => void;
	}>;
}

class FakeWorkerHub {
	readonly definitions = new Map<string, PluginWorkerDefinition>();
	readonly tasks = new Map<string, FakeWorkerTaskEntry>();
	readonly startCalls: Array<{ definitionId: string; options: PluginWorkerStartOptions }> = [];
	readonly cancelledIds: string[] = [];
	nextStartError: Error | null = null;
	private seq = 0;

	createService(): PluginWorkerService {
		return {
			register: (definition) => {
				if (this.definitions.has(definition.id)) {
					throw new Error(`Duplicate worker definition: ${definition.id}`);
				}
				this.definitions.set(definition.id, definition);
				return () => {
					this.definitions.delete(definition.id);
					for (const entry of this.tasks.values()) {
						if (
							entry.snapshot.definitionId === definition.id &&
							(entry.snapshot.status === "queued" || entry.snapshot.status === "running")
						) {
							this.settle(entry.snapshot.id, "interrupted", undefined, {
								code: "interrupted",
								message: "Worker definition unregistered during deactivation.",
							});
						}
					}
				};
			},
			start: (definitionId, options) => {
				if (!this.definitions.has(definitionId)) {
					throw new Error(`Unknown worker definition: ${definitionId}`);
				}
				this.startCalls.push({ definitionId, options: structuredClone(options) });
				if (this.nextStartError) {
					const err = this.nextStartError;
					this.nextStartError = null;
					throw err;
				}
				for (const existing of this.tasks.values()) {
					if (existing.snapshot.definitionId === definitionId && existing.snapshot.requestId === options.requestId) {
						return structuredClone(existing.snapshot);
					}
				}
				const id = `wtask_${++this.seq}`;
				const now = new Date().toISOString();
				const snapshot: PluginTaskSnapshot = {
					version: 1,
					id,
					definitionId,
					createdAt: now,
					updatedAt: now,
					status: "queued",
					messages: [],
					turns: 0,
					...structuredClone(options),
				};
				this.tasks.set(id, {
					snapshot,
					listeners: new Set(),
					waiters: [],
				});
				return structuredClone(snapshot);
			},
			list: () => [...this.tasks.values()].map((entry) => structuredClone(entry.snapshot)),
			get: (id) => {
				const entry = this.tasks.get(id);
				if (!entry) throw new Error(`Unknown worker task: ${id}`);
				return structuredClone(entry.snapshot);
			},
			subscribe: (id, listener) => {
				const entry = this.tasks.get(id);
				if (!entry) throw new Error(`Unknown worker task: ${id}`);
				entry.listeners.add(listener);
				listener(structuredClone(entry.snapshot));
				return () => {
					entry.listeners.delete(listener);
				};
			},
			wait: (id, signal) => {
				const entry = this.tasks.get(id);
				if (!entry) throw new Error(`Unknown worker task: ${id}`);
				const outcome = this.toOutcome(entry.snapshot);
				if (outcome) return Promise.resolve(outcome);
				return new Promise<PluginTaskOutcome>((resolve, reject) => {
					if (signal?.aborted) {
						reject(new Error("Aborted"));
						return;
					}
					const waiter = { resolve, reject };
					entry.waiters.push(waiter);
					signal?.addEventListener(
						"abort",
						() => {
							const idx = entry.waiters.indexOf(waiter);
							if (idx !== -1) entry.waiters.splice(idx, 1);
							reject(new Error("Aborted"));
						},
						{ once: true },
					);
				});
			},
			cancel: (id) => {
				const entry = this.tasks.get(id);
				if (!entry) throw new Error(`Unknown worker task: ${id}`);
				this.cancelledIds.push(id);
				if (entry.snapshot.status === "queued" || entry.snapshot.status === "running") {
					this.settle(id, "cancelled", undefined, {
						code: "cancelled",
						message: "Cancelled by caller.",
					});
				}
			},
			dispose: async () => {},
		};
	}

	markRunning(id: string): void {
		const entry = this.tasks.get(id);
		assert.ok(entry, `Expected worker task ${id}`);
		entry.snapshot = {
			...entry.snapshot,
			status: "running",
			updatedAt: new Date().toISOString(),
		};
		for (const listener of [...entry.listeners]) {
			listener(structuredClone(entry.snapshot));
		}
	}

	async succeed(id: string, result: unknown): Promise<void> {
		const entry = this.tasks.get(id);
		assert.ok(entry, `Expected worker task ${id}`);
		const def = this.definitions.get(entry.snapshot.definitionId);
		if (def?.validateResult) {
			await def.validateResult(result, {
				taskId: id,
				input: entry.snapshot.input,
				signal: new AbortController().signal,
			});
		}
		this.settle(id, "succeeded", result);
	}

	succeedRaw(id: string, result: unknown): void {
		this.settle(id, "succeeded", result);
	}

	fail(id: string, message: string): void {
		this.settle(id, "failed", undefined, { code: "run_error", message });
	}

	clearTasks(): void {
		this.tasks.clear();
	}

	private toOutcome(snapshot: PluginTaskSnapshot): PluginTaskOutcome | null {
		if (snapshot.status === "succeeded") {
			return { id: snapshot.id, status: "succeeded", result: structuredClone(snapshot.result) };
		}
		if (
			snapshot.status === "failed" ||
			snapshot.status === "cancelled" ||
			snapshot.status === "interrupted"
		) {
			return {
				id: snapshot.id,
				status: snapshot.status,
				error: snapshot.error ?? { code: "run_error", message: "Worker failed." },
			};
		}
		return null;
	}

	private settle(
		id: string,
		status: "succeeded" | "failed" | "cancelled" | "interrupted",
		result?: unknown,
		error?: PluginTaskError,
	): void {
		const entry = this.tasks.get(id);
		assert.ok(entry, `Expected worker task ${id}`);
		const now = new Date().toISOString();
		entry.snapshot = {
			...entry.snapshot,
			status,
			updatedAt: now,
			completedAt: now,
			...(status === "succeeded" ? { result: structuredClone(result) } : {}),
			...(error ? { error } : {}),
		};
		for (const listener of [...entry.listeners]) {
			listener(structuredClone(entry.snapshot));
		}
		const outcome = this.toOutcome(entry.snapshot);
		if (outcome) {
			for (const waiter of entry.waiters.splice(0)) {
				waiter.resolve(outcome);
			}
		}
	}
}

function flush(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

function createHarness(options: {
	dataDirectory: string;
	catalog?: ModelCatalogResponse;
	workerHub?: FakeWorkerHub;
	omitWorkers?: boolean;
}) {
	const controller = new AbortController();
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const cleanups: PluginCleanup[] = [];
	let currentCatalog = options.catalog ?? makeCatalog();
	let catalogCalls = 0;
	const workerHub = options.workerHub ?? new FakeWorkerHub();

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
		directory: path.resolve(options.dataDirectory, ".."),
		dataDirectory: options.dataDirectory,
		signal: controller.signal,
		cleanup(fn) {
			cleanups.push(fn);
		},
		learning: {
			directory: path.join(os.tmpdir(), "readonly-learning"),
			listSessions: () => [],
			getSession: () => null,
			graph: () => makeEmptyGraph(),
			readGraphFile() {
				throw new Error("readGraphFile not used");
			},
		},
		inference: {
			async catalog() {
				catalogCalls++;
				return currentCatalog;
			},
			stream() {
				throw new Error("inference.stream forbidden in task bank tests");
			},
			complete() {
				throw new Error("inference.complete forbidden in task bank tests");
			},
		},
		agents: new Proxy({} as PluginBackendContext["agents"], {
			get(_target, prop) {
				throw new Error(`Forbidden agents access: ${String(prop)}`);
			},
		}),
		workers: options.omitWorkers
			? ({ dispose() {} } as unknown as PluginWorkerService)
			: workerHub.createService(),
		createBackgroundTool() {
			throw new Error("createBackgroundTool forbidden");
		},
		registerInstructions() {
			throw new Error("registerInstructions forbidden");
		},
		registerTools() {
			throw new Error("registerTools forbidden");
		},
		registerQuestionType() {
			throw new Error("registerQuestionType forbidden");
		},
		registerProblemType() {
			throw new Error("registerProblemType forbidden");
		},
		handle(name, handler) {
			if (handlers.has(name)) throw new Error(`Duplicate handler: ${name}`);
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
		call,
		deactivate,
		emitted,
		workerHub,
		handlers,
		setCatalog(next: ModelCatalogResponse) {
			currentCatalog = next;
		},
		get catalogCalls() {
			return catalogCalls;
		},
	};
}

describe("Olympiad Studio task bank CRUD, provenance guards, diagrams, and workspaces", () => {
	test("creates, reads, updates, deletes, and persists curated tasks with subparts, CSP-safe diagrams, workspace paths, and split provenance guards", async () => {
		const dataDir = makeTempDir();
		const harness = createHarness({ dataDirectory: dataDir });
		try {
			const initial = await harness.call<StudioState>("get-state");
			assert.equal(harness.catalogCalls, 0);
			assert.equal(fs.existsSync(path.join(dataDir, "drafts.json")), false);

			const iphoTask = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "IPhO 2023 Magnetic Pendulum",
				statement: "Analyze the damped magnetic pendulum with coupled subparts.",
				subparts: [
					{ id: "part-a1", label: "A.1", prompt: "Derive the magnetic torque.", maxPoints: 3.5 },
					{ id: "part-a2", label: "A.2", prompt: "Find the small-oscillation frequency.", maxPoints: 4 },
				],
				syllabusNodeIds: ["ipho-em-stat", "ipho-mech-nonin"],
				diagrams: [
					{
						id: "diag-1",
						src: PNG_1X1_DATA_URI,
						mimeType: "image/png",
						caption: "Pendulum geometry",
					},
					{
						id: "diag-2",
						src: "/assets/pendulum-axes.png",
						mimeType: "image/png",
						caption: "Coordinate axes",
					},
				],
				sourceKind: "curated_external",
				originFormat: "pdf",
				sourceCitation: "IPhO 2023 Problem 1",
				importedFileName: "ipho-2023-p1.pdf",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: initial.revisions.tasks,
			});

			assert.equal(iphoTask.task.trackId, "IPhO");
			assert.equal(iphoTask.task.tier, "T4");
			assert.equal(iphoTask.task.soloMinutes, 150);
			assert.equal(iphoTask.task.provenance, "official");
			assert.equal(iphoTask.task.originFormat, "pdf");
			assert.equal(iphoTask.task.importedFileName, "ipho-2023-p1.pdf");
			assert.equal(iphoTask.task.subparts.length, 2);
			assert.deepEqual(iphoTask.task.spoilerLock, {
				state: "locked",
				hasReferenceSolution: true,
				hasMarkingScheme: true,
			});
			assert.equal(iphoTask.task.solutionViewedAt, null);
			assert.equal(iphoTask.task.nextAttemptProvenance, "blind_solo");
			assert.equal(JSON.stringify(iphoTask).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(iphoTask).includes(SECRET_SCHEME), false);

			const ioiTask = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IOI",
				tier: "T3",
				title: "IOI 2022 Circuit",
				statement: "Compute modular gate assignments on a tree.",
				syllabusNodeIds: ["ioi-ds-seg"],
				workspaceLinks: { ioiTestdataPath: "/home/learner/ioi/2022-circuit/testdata" },
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: iphoTask.state.revisions.tasks,
			});
			assert.equal(ioiTask.task.provenance, "ungrounded");
			assert.deepEqual(ioiTask.task.spoilerLock, { state: "none" });
			assert.equal(ioiTask.task.workspaceLinks?.ioiTestdataPath, "/home/learner/ioi/2022-circuit/testdata");

			const iaioTask = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IAIO",
				tier: "T2",
				title: "Attention Scaling Warmup",
				statement: "Derive variance scaling of dot-product attention.",
				syllabusNodeIds: ["iaio-dl-attn"],
				workspaceLinks: { iaioWorkspacePath: "C:/work/iaio/attention-lab" },
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				expectedRevision: ioiTask.state.revisions.tasks,
			});
			assert.equal(iaioTask.task.provenance, "ai_generated");
			assert.equal(iaioTask.task.workspaceLinks?.iaioWorkspacePath, "C:/work/iaio/attention-lab");

			const textbookT1 = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T1",
				title: "Engel Invariant Exercise",
				statement: "Prove the parity invariant holds after every move.",
				syllabusNodeIds: ["imo-comb-inv"],
				sourceKind: "general_textbook",
				originFormat: "manual",
				expectedRevision: iaioTask.state.revisions.tasks,
			});
			assert.equal(textbookT1.task.provenance, "ungrounded");

			const rev = textbookT1.state.revisions.tasks;
			for (const tier of ["T3", "T4", "T5"] as const) {
				for (const sourceKind of ["general_textbook", "ai_generated"] as const) {
					await assert.rejects(
						() =>
							harness.call("create-task", {
								trackId: "IMO",
								tier,
								title: `Forbidden ${tier} ${sourceKind}`,
								statement: "Blocked by split provenance guard.",
								sourceKind,
								originFormat: "manual",
								expectedRevision: rev,
							}),
						/curated_external/i,
					);
				}
			}

			for (const badSrc of [
				"blob:https://localhost/abc",
				"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
				"https://example.com/diagram.png",
				"http://localhost/diagram.png",
				"/../etc/passwd.png",
			]) {
				await assert.rejects(
					() =>
						harness.call("create-task", {
							trackId: "IMO",
							tier: "T1",
							title: "Bad Diagram",
							statement: "Invalid CSP src.",
							diagrams: [{ id: "d1", src: badSrc, mimeType: "image/png", caption: "bad" }],
							sourceKind: "general_textbook",
							originFormat: "manual",
							expectedRevision: rev,
						}),
					/disallowed|invalid image src/i,
				);
			}

			await assert.rejects(
				() =>
					harness.call("create-task", {
						trackId: "IMO",
						tier: "T3",
						title: "Cross-track workspace",
						statement: "Should reject IOI testdata path on IMO.",
						workspaceLinks: { ioiTestdataPath: "/tmp/testdata" },
						sourceKind: "curated_external",
						originFormat: "manual",
						expectedRevision: rev,
					}),
				/only permitted on Track IOI/i,
			);

			await assert.rejects(
				() =>
					harness.call("create-task", {
						trackId: "IOI",
						tier: "T3",
						title: "Cross-track IAIO workspace",
						statement: "Should reject IAIO path on IOI.",
						workspaceLinks: { iaioWorkspacePath: "/tmp/iaio" },
						sourceKind: "curated_external",
						originFormat: "manual",
						expectedRevision: rev,
					}),
				/only permitted on Track IAIO/i,
			);

			await assert.rejects(
				() =>
					harness.call("create-task", {
						trackId: "IMO",
						tier: "T3",
						title: "Bad syllabus link",
						statement: "IPhO node linked on IMO task.",
						syllabusNodeIds: ["ipho-em-stat"],
						sourceKind: "curated_external",
						originFormat: "manual",
						expectedRevision: rev,
					}),
				/does not exist in Track IMO/i,
			);

			await assert.rejects(
				() =>
					harness.call("update-task", {
						taskId: iphoTask.task.id,
						title: "Attempted spoof",
						solutionViewedAt: "2026-12-22T00:00:00.000Z",
						expectedRevision: rev,
					}),
				/unexpected field "solutionViewedAt"/i,
			);

			const updated = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: textbookT1.task.id,
				title: "Engel Parity Invariant Exercise",
				soloMinutes: 25,
				expectedRevision: rev,
			});
			assert.equal(updated.task.title, "Engel Parity Invariant Exercise");
			assert.equal(updated.task.soloMinutes, 25);

			const fetched = await harness.call<GetTaskOutput>("get-task", {
				taskId: iphoTask.task.id,
			});
			assert.equal(fetched.task.id, iphoTask.task.id);
			assert.deepEqual(fetched.attempts, []);
			assert.equal(JSON.stringify(fetched).includes(SECRET_SOLUTION), false);

			const startedAttempt = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: ioiTask.task.id,
				expectedRevision: updated.state.revisions.attempts,
			});
			await assert.rejects(
				() =>
					harness.call("update-task", {
						taskId: ioiTask.task.id,
						trackId: "IMO",
						syllabusNodeIds: [],
						workspaceLinks: null,
						expectedRevision: startedAttempt.state.revisions.tasks,
					}),
				/cannot change track.*recorded attempts/i,
			);
			const updatedSameTrack = await harness.call<UpdateTaskOutput>("update-task", {
				taskId: ioiTask.task.id,
				trackId: "IOI",
				title: "IOI 2022 Circuit (Updated)",
				expectedRevision: startedAttempt.state.revisions.tasks,
			});
			assert.equal(updatedSameTrack.task.title, "IOI 2022 Circuit (Updated)");

			await assert.rejects(
				() =>
					harness.call("delete-task", {
						taskId: ioiTask.task.id,
						expectedTasksRevision: updatedSameTrack.state.revisions.tasks,
					}),
				/recorded attempts/i,
			);

			const deleted = await harness.call<StateMutationOutput>("delete-task", {
				taskId: textbookT1.task.id,
				expectedTasksRevision: updatedSameTrack.state.revisions.tasks,
				expectedAttemptsRevision: updatedSameTrack.state.revisions.attempts,
			});
			assert.equal(deleted.state.tasks.some((t) => t.id === textbookT1.task.id), false);

			await harness.deactivate();

			const restarted = createHarness({ dataDirectory: dataDir });
			try {
				const stateAfterRestart = await restarted.call<StudioState>("get-state");
				assert.equal(stateAfterRestart.tasks.length, 3);
				assert.equal(JSON.stringify(stateAfterRestart).includes(SECRET_SOLUTION), false);
				assert.equal(JSON.stringify(stateAfterRestart).includes(SECRET_SCHEME), false);
			} finally {
				await restarted.deactivate();
			}
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});
});

describe("Olympiad Studio async AI Parser Draft worker lifecycle and restart reconciliation", () => {
	test("routes parser via cheap slot or explicit override without fallback, isolates spoilers from worker and RPC payloads, and commits locked tasks", async () => {
		const dataDir = makeTempDir();
		const workerHub = new FakeWorkerHub();
		const harness = createHarness({ dataDirectory: dataDir, workerHub });
		try {
			const initial = await harness.call<StudioState>("get-state");

			const started = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IPhO",
				sourceKind: "curated_external",
				originFormat: "pdf",
				importedFileName: "ipho-2024-q2.pdf",
				preferredTier: "T4",
				rawStatementMarkdown: "# Magnetic Trap\nPart A.1: Find force.\nPart A.2: Find period.",
				diagrams: [
					{ id: "fig-1", src: PNG_1X1_DATA_URI, mimeType: "image/png", caption: "Trap schematic" },
				],
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				requestId: "req-ipho-1",
				expectedRevision: initial.revisions.drafts,
			});

			assert.equal(started.draft.status, "queued");
			assert.equal(started.draft.hasReferenceSolution, true);
			assert.equal(started.draft.hasMarkingScheme, true);
			assert.equal(started.draft.provenancePreview, "official");
			assert.ok(started.draft.workerTaskId);

			assert.equal(workerHub.startCalls.length, 1);
			const callSpec = workerHub.startCalls[0]!;
			assert.equal(callSpec.definitionId, PARSER_WORKER_ID);
			assert.deepEqual(callSpec.options.model, { provider: "openai", id: "gpt-4.1-mini" });
			assert.equal(callSpec.options.purpose, "user");
			assert.equal(JSON.stringify(callSpec.options.input).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(callSpec.options.input).includes(SECRET_SCHEME), false);
			assert.equal(callSpec.options.prompt.includes(SECRET_SOLUTION), false);
			assert.equal(callSpec.options.prompt.includes(SECRET_SCHEME), false);
			assert.equal(JSON.stringify(started).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(started).includes(SECRET_SCHEME), false);

			const idempotentRetry = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IPhO",
				sourceKind: "curated_external",
				originFormat: "pdf",
				importedFileName: "ipho-2024-q2.pdf",
				preferredTier: "T4",
				rawStatementMarkdown: "# Magnetic Trap\nPart A.1: Find force.\nPart A.2: Find period.",
				diagrams: [
					{ id: "fig-1", src: PNG_1X1_DATA_URI, mimeType: "image/png", caption: "Trap schematic" },
				],
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				requestId: "req-ipho-1",
				expectedRevision: initial.revisions.drafts,
			});
			assert.equal(idempotentRetry.draft.id, started.draft.id);
			assert.equal(workerHub.startCalls.length, 1);

			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IPhO",
						sourceKind: "curated_external",
						originFormat: "pdf",
						importedFileName: "ipho-2024-q2.pdf",
						preferredTier: "T4",
						rawStatementMarkdown: "# Magnetic Trap\nPart A.1: Find force.\nPart A.2: Find period.",
						diagrams: [
							{ id: "fig-1", src: PNG_1X1_DATA_URI, mimeType: "image/png", caption: "Trap schematic" },
						],
						requestId: "req-ipho-1",
						expectedRevision: started.state.revisions.drafts,
					}),
				/conflicting parser draft requestId/i,
			);

			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IPhO",
						sourceKind: "curated_external",
						originFormat: "pdf",
						rawStatementMarkdown: "Different statement body with reused requestId",
						requestId: "req-ipho-1",
						expectedRevision: started.state.revisions.drafts,
					}),
				/conflicting parser draft requestId/i,
			);

			workerHub.markRunning(started.draft.workerTaskId!);
			await flush();
			const runningView = await harness.call<GetParserDraftOutput>("get-parser-draft", {
				draftId: started.draft.id,
			});
			assert.equal(runningView.draft.status, "running");
			assert.equal(JSON.stringify(runningView).includes(SECRET_SOLUTION), false);

			await workerHub.succeed(started.draft.workerTaskId!, {
				title: "IPhO 2024 Magnetic Trap",
				statement: "A charged particle moves inside an axial magnetic trap.",
				suggestedTrackId: "IPhO",
				suggestedTier: "T4",
				syllabusNodeIds: ["ipho-em-mag"],
				subparts: [
					{ id: "part-a1", label: "A.1", prompt: "Find the radial Lorentz force.", maxPoints: 3 },
					{ id: "part-a2", label: "A.2", prompt: "Compute the cyclotron period.", maxPoints: 4 },
				],
				suggestedSourceCitation: "IPhO 2024 Q2",
				warnings: ["Verify equation (2) subscript from PDF."],
			});
			await flush();

			const readyView = await harness.call<GetParserDraftOutput>("get-parser-draft", {
				draftId: started.draft.id,
			});
			assert.equal(readyView.draft.status, "ready");
			assert.equal(readyView.draft.proposal?.subparts.length, 2);
			assert.deepEqual(readyView.draft.proposal?.syllabusNodeIds, ["ipho-em-mag"]);
			assert.equal(JSON.stringify(readyView).includes(SECRET_SOLUTION), false);

			const preCommitState = await harness.call<StudioState>("get-state");
			assert.equal(JSON.stringify(preCommitState).includes(SECRET_SOLUTION), false);

			const committed = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: started.draft.id,
				trackId: "IPhO",
				tier: "T4",
				title: readyView.draft.proposal!.title,
				statement: readyView.draft.proposal!.statement,
				subparts: [...readyView.draft.proposal!.subparts],
				syllabusNodeIds: [...readyView.draft.proposal!.syllabusNodeIds],
				expectedDraftsRevision: preCommitState.revisions.drafts,
				expectedTasksRevision: preCommitState.revisions.tasks,
			});
			assert.equal(committed.draft.status, "committed");
			assert.equal(committed.draft.committedTaskId, committed.task.id);
			assert.equal(committed.draft.hasReferenceSolution, false);
			assert.equal(committed.draft.hasMarkingScheme, false);
			assert.deepEqual(committed.draft.diagrams, []);
			assert.equal(
				committed.state.drafts.some((d) => d.id === started.draft.id),
				false,
			);
			assert.equal(committed.task.provenance, "official");
			assert.deepEqual(committed.task.spoilerLock, {
				state: "locked",
				hasReferenceSolution: true,
				hasMarkingScheme: true,
			});
			assert.equal(committed.task.solutionViewedAt, null);
			assert.equal(committed.task.diagrams.length, 1);
			assert.equal(committed.task.sourceCitation, "IPhO 2024 Q2");
			assert.equal(JSON.stringify(committed).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(committed).includes(SECRET_SCHEME), false);

			const rawDraftsDisk = fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8");
			assert.equal(rawDraftsDisk.includes(SECRET_SOLUTION), false);
			assert.equal(rawDraftsDisk.includes(SECRET_SCHEME), false);
			assert.equal(rawDraftsDisk.includes(PNG_1X1_DATA_URI), false);

			const idempotentCommit = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: started.draft.id,
				trackId: "IPhO",
				tier: "T4",
				title: readyView.draft.proposal!.title,
				statement: readyView.draft.proposal!.statement,
				expectedDraftsRevision: preCommitState.revisions.drafts,
				expectedTasksRevision: preCommitState.revisions.tasks,
			});
			assert.equal(idempotentCommit.task.id, committed.task.id);

			const afterOverride = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: {
					parser: { provider: "google", id: "gemini-2.5-flash", thinkingLevel: "low" },
				},
				expectedRevision: committed.state.revisions.settings,
			});

			const secondDraft = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Prove every prime p > 3 satisfies p^2 = 1 mod 24.",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				expectedRevision: afterOverride.state.revisions.drafts,
			});
			assert.deepEqual(workerHub.startCalls.at(-1)!.options.model, {
				provider: "google",
				id: "gemini-2.5-flash",
				thinkingLevel: "low",
			});

			const cancelled = await harness.call<StateMutationOutput>("cancel-parser-draft", {
				draftId: secondDraft.draft.id,
				expectedRevision: secondDraft.state.revisions.drafts,
			});
			assert.equal(workerHub.cancelledIds.includes(secondDraft.draft.workerTaskId!), true);
			assert.equal(
				cancelled.state.drafts.find((d) => d.id === secondDraft.draft.id)?.status,
				"cancelled",
			);

			const manualFallbackCommit = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: secondDraft.draft.id,
				trackId: "IMO",
				tier: "T3",
				title: "Prime Square Mod 24",
				statement: "Prove every prime p > 3 satisfies p^2 = 1 mod 24.",
				syllabusNodeIds: ["imo-nt-mod"],
				expectedDraftsRevision: cancelled.state.revisions.drafts,
				expectedTasksRevision: cancelled.state.revisions.tasks,
			});
			assert.equal(manualFallbackCommit.task.spoilerLock.state, "locked");
			assert.equal(manualFallbackCommit.task.provenance, "official");

			const thirdDraft = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Draft to be discarded.",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				expectedRevision: manualFallbackCommit.state.revisions.drafts,
			});
			const discarded = await harness.call<StateMutationOutput>("discard-parser-draft", {
				draftId: thirdDraft.draft.id,
				expectedRevision: thirdDraft.state.revisions.drafts,
			});
			assert.equal(
				discarded.state.drafts.find((d) => d.id === thirdDraft.draft.id),
				undefined,
			);
			const draftsDiskAfterDiscard = fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8");
			assert.equal(draftsDiskAfterDiscard.includes(thirdDraft.draft.id), false);
			assert.equal(draftsDiskAfterDiscard.includes(SECRET_SOLUTION), false);
			await assert.rejects(
				() =>
					harness.call("commit-parser-draft", {
						draftId: thirdDraft.draft.id,
						trackId: "IMO",
						tier: "T3",
						title: "Should fail",
						statement: "Discarded draft cannot commit.",
						expectedDraftsRevision: discarded.state.revisions.drafts,
						expectedTasksRevision: discarded.state.revisions.tasks,
					}),
				/not found/i,
			);

			const clearedOverride = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: { parser: null },
				expectedRevision: discarded.state.revisions.settings,
			});

			harness.setCatalog(makeCatalog({ slots: { cheap: null } }));
			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IMO",
						sourceKind: "curated_external",
						originFormat: "markdown",
						rawStatementMarkdown: "Should refuse when cheap slot is unconfigured.",
						expectedRevision: clearedOverride.state.revisions.drafts,
					}),
				/slot "cheap".*not configured/i,
			);

			harness.setCatalog(
				makeCatalog({
					providers: [
						{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
						{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: false },
						{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
						{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: false },
					],
				}),
			);
			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IMO",
						sourceKind: "curated_external",
						originFormat: "markdown",
						rawStatementMarkdown: "Should refuse when openai key is missing.",
						expectedRevision: clearedOverride.state.revisions.drafts,
					}),
				/provider "openai".*active credential/i,
			);

			harness.setCatalog(makeCatalog());
			const draftsCountBeforeSyncFail = clearedOverride.state.drafts.length;
			workerHub.nextStartError = new Error("Worker queue saturated");
			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IMO",
						sourceKind: "curated_external",
						originFormat: "markdown",
						rawStatementMarkdown: "Will hit synchronous worker start failure.",
						spoilerVault: { referenceSolution: SECRET_SOLUTION },
						expectedRevision: clearedOverride.state.revisions.drafts,
					}),
				/Worker queue saturated/i,
			);
			const afterSyncFail = await harness.call<StudioState>("get-state");
			assert.equal(afterSyncFail.drafts.length, draftsCountBeforeSyncFail);
			const draftsDiskAfterSyncFail = fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8");
			assert.equal(draftsDiskAfterSyncFail.includes("Will hit synchronous worker start failure."), false);
			assert.equal(draftsDiskAfterSyncFail.includes(SECRET_SOLUTION), false);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("omits raw inference options for Antigravity parser models, rejects failed requestId reuse, and recovers idempotently when commit crashes after writing tasks.json", async () => {
		const dataDir = makeTempDir();
		const workerHub = new FakeWorkerHub();
		const antigravityCatalog = makeCatalog({
			models: [
				{
					id: "gemini-2.5-pro",
					name: "Antigravity Gemini 2.5 Pro",
					provider: "antigravity",
					reasoning: true,
					input: ["text", "image"],
					supportedLevels: ["off", "low", "medium", "high"],
					cost: null,
					contextWindow: null,
					maxTokens: null,
				},
			],
			providers: [{ id: "antigravity", envVar: "", keyPresent: true }],
			slots: {
				strong: { model: { provider: "antigravity", id: "gemini-2.5-pro" }, thinkingLevel: "high" },
				cheap: { model: { provider: "antigravity", id: "gemini-2.5-pro" }, thinkingLevel: "low" },
				vision: { model: { provider: "antigravity", id: "gemini-2.5-pro" } },
			},
		});

		const pluginValidationUrl = pathToFileURL(
			path.resolve(import.meta.dirname, "../../../src/core/plugin-validation.ts"),
		).href;
		const { validatePluginInferenceOptions } = (await import(pluginValidationUrl)) as {
			validatePluginInferenceOptions: (
				value: Record<string, unknown> | undefined,
			) => Record<string, unknown>;
		};

		const harness = createHarness({
			dataDirectory: dataDir,
			catalog: antigravityCatalog,
			workerHub,
		});
		try {
			const initial = await harness.call<StudioState>("get-state");
			const agyDraft = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Prove that there are infinitely many primes.",
				requestId: "req-agy-1",
				expectedRevision: initial.revisions.drafts,
			});
			const agyCall = workerHub.startCalls[0]!;
			assert.equal(agyCall.options.model.provider, "antigravity");
			assert.equal(agyCall.options.options, undefined);
			const validatedOptions = validatePluginInferenceOptions(
				agyCall.options.options as Record<string, unknown> | undefined,
			);
			assert.equal(
				Object.keys(validatedOptions).some((key) => key !== "reasoning"),
				false,
				"Antigravity parser calls must pass no raw inference options other than reasoning",
			);

			workerHub.fail(agyDraft.draft.workerTaskId!, "Transient model error");
			await flush();
			const failedState = await harness.call<StudioState>("get-state");
			assert.equal(
				failedState.drafts.find((d) => d.id === agyDraft.draft.id)?.status,
				"failed",
			);

			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IMO",
						sourceKind: "curated_external",
						originFormat: "markdown",
						rawStatementMarkdown: "Prove that there are infinitely many primes.",
						requestId: "req-agy-1",
						expectedRevision: failedState.revisions.drafts,
					}),
				/new requestId/i,
			);

			const crashDraft = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IPhO",
				sourceKind: "curated_external",
				originFormat: "pdf",
				rawStatementMarkdown: "Crash recovery test statement.",
				diagrams: [
					{ id: "d1", src: PNG_1X1_DATA_URI, mimeType: "image/png", caption: "Crash diagram" },
				],
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				requestId: "req-crash-1",
				expectedRevision: failedState.revisions.drafts,
			});
			await workerHub.succeed(crashDraft.draft.workerTaskId!, {
				title: "Crash Recovery Pendulum",
				statement: "A pendulum swings with small amplitude.",
				suggestedTrackId: "IPhO",
				suggestedTier: "T3",
				syllabusNodeIds: ["ipho-mech-cons"],
				subparts: [],
				warnings: [],
			});
			await flush();

			const preCrashState = await harness.call<StudioState>("get-state");
			const stores = createOlympiadStores(dataDir);
			const preCrashDisk = stores.loadAll();
			const preWrittenTask = createTaskRecord({
				id: crashDraft.draft.targetTaskId,
				trackId: "IPhO",
				tier: "T3",
				title: "Crash Recovery Pendulum",
				statement: "A pendulum swings with small amplitude.",
				syllabusNodeIds: ["ipho-mech-cons"],
				diagrams: [
					{ id: "d1", src: PNG_1X1_DATA_URI, mimeType: "image/png", caption: "Crash diagram" },
				],
				sourceKind: "curated_external",
				originFormat: "pdf",
				soloMinutes: 60,
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				createdAt: new Date().toISOString(),
				syllabi: preCrashDisk.syllabus.value,
			});
			stores.tasks.write(preCrashDisk.tasks.revision, [...preCrashDisk.tasks.value, preWrittenTask]);

			const recoveredCommit = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: crashDraft.draft.id,
				trackId: "IPhO",
				tier: "T3",
				title: "Crash Recovery Pendulum",
				statement: "A pendulum swings with small amplitude.",
				syllabusNodeIds: ["ipho-mech-cons"],
				expectedDraftsRevision: preCrashState.revisions.drafts,
				expectedTasksRevision: preCrashState.revisions.tasks,
			});
			assert.equal(recoveredCommit.task.id, crashDraft.draft.targetTaskId);
			assert.equal(recoveredCommit.draft.status, "committed");
			assert.deepEqual(recoveredCommit.draft.diagrams, []);
			assert.equal(
				recoveredCommit.state.tasks.filter((t) => t.id === crashDraft.draft.targetTaskId).length,
				1,
			);
			const rawDraftsAfterRecovery = fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8");
			assert.equal(rawDraftsAfterRecovery.includes(SECRET_SOLUTION), false);
			assert.equal(rawDraftsAfterRecovery.includes(PNG_1X1_DATA_URI), false);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("reconciles finished, still-running, and orphaned parser worker drafts cleanly on restart", async () => {
		const dataDir = makeTempDir();
		const workerHub = new FakeWorkerHub();
		const first = createHarness({ dataDirectory: dataDir, workerHub });
		let finishedDraftId = "";
		let runningDraftId = "";
		let orphanedDraftId = "";
		let finishedWorkerId = "";
		let runningWorkerId = "";

		try {
			const s0 = await first.call<StudioState>("get-state");
			const d1 = await first.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Draft 1 completes while offline.",
				expectedRevision: s0.revisions.drafts,
			});
			finishedDraftId = d1.draft.id;
			finishedWorkerId = d1.draft.workerTaskId!;

			const d2 = await first.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IOI",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Draft 2 keeps running across restart.",
				expectedRevision: d1.state.revisions.drafts,
			});
			runningDraftId = d2.draft.id;
			runningWorkerId = d2.draft.workerTaskId!;

			const d3 = await first.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IAIO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Draft 3 loses its worker task record.",
				expectedRevision: d2.state.revisions.drafts,
			});
			orphanedDraftId = d3.draft.id;
		} finally {
			await first.deactivate();
		}

		workerHub.succeedRaw(finishedWorkerId, {
			title: "Offline Completed IMO Task",
			statement: "Find all functions f: Z -> Z satisfying f(x + y) = f(x) + f(y).",
			suggestedTrackId: "IMO",
			suggestedTier: "T3",
			syllabusNodeIds: ["imo-alg-func"],
			subparts: [],
			warnings: [],
		});
		workerHub.markRunning(runningWorkerId);
		const orphanEntry = [...workerHub.tasks.values()].find(
			(t) => t.snapshot.id !== finishedWorkerId && t.snapshot.id !== runningWorkerId,
		);
		assert.ok(orphanEntry);
		workerHub.tasks.delete(orphanEntry.snapshot.id);

		const second = createHarness({ dataDirectory: dataDir, workerHub });
		try {
			const state = await second.call<StudioState>("get-state");
			const d1View = state.drafts.find((d) => d.id === finishedDraftId);
			const d2View = state.drafts.find((d) => d.id === runningDraftId);
			const d3View = state.drafts.find((d) => d.id === orphanedDraftId);

			assert.equal(d1View?.status, "ready");
			assert.equal(d1View?.proposal?.title, "Offline Completed IMO Task");
			assert.equal(d2View?.status, "running");
			assert.equal(d3View?.status, "interrupted");
			assert.match(d3View?.error ?? "", /not found after restart/i);

			await workerHub.succeed(runningWorkerId, {
				title: "Reattached IOI Task",
				statement: "Maintain dynamic connectivity on a forest.",
				suggestedTrackId: "IOI",
				suggestedTier: "T4",
				syllabusNodeIds: ["ioi-graph-trav"],
				subparts: [],
				warnings: [],
			});
			await flush();

			const d2Ready = await second.call<GetParserDraftOutput>("get-parser-draft", {
				draftId: runningDraftId,
			});
			assert.equal(d2Ready.draft.status, "ready");
			assert.equal(d2Ready.draft.proposal?.title, "Reattached IOI Task");
		} finally {
			await second.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("carries over disk spoilerVault atomically via sourceDraftId and preserves original draft if worker start throws", async () => {
		const dataDir = makeTempDir();
		const workerHub = new FakeWorkerHub();
		const harness = createHarness({ dataDirectory: dataDir, workerHub });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			const d1 = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Initial failed draft statement.",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: s0.revisions.drafts,
			});
			workerHub.fail(d1.draft.workerTaskId!, "Transient parse error");
			await flush();

			const afterFail = await harness.call<StudioState>("get-state");
			workerHub.nextStartError = new Error("Worker unavailable on retry");
			await assert.rejects(
				() =>
					harness.call("start-parser-draft", {
						preferredTrackId: "IMO",
						sourceKind: "curated_external",
						originFormat: "markdown",
						rawStatementMarkdown: "Initial failed draft statement.",
						sourceDraftId: d1.draft.id,
						expectedRevision: afterFail.revisions.drafts,
					}),
				/Worker unavailable on retry/,
			);

			const afterFailedRetry = await harness.call<StudioState>("get-state");
			assert.ok(
				afterFailedRetry.drafts.some((entry) => entry.id === d1.draft.id && entry.hasReferenceSolution),
				"original source draft and concealed spoiler must remain intact when replacement start throws",
			);

			const d2 = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Initial failed draft statement.",
				sourceDraftId: d1.draft.id,
				carrySpoiler: { referenceSolution: true, markingScheme: false },
				expectedRevision: afterFailedRetry.revisions.drafts,
			});
			assert.equal(d2.draft.hasReferenceSolution, true);
			assert.equal(d2.draft.hasMarkingScheme, false);
			assert.equal(
				d2.state.drafts.some((entry) => entry.id === d1.draft.id),
				false,
				"replaced source draft must be removed atomically once replacement worker starts",
			);

			await workerHub.succeed(d2.draft.workerTaskId!, {
				title: "Carried Spoiler Task",
				statement: "Initial failed draft statement.",
				suggestedTrackId: "IMO",
				suggestedTier: "T3",
				syllabusNodeIds: ["imo-alg-poly"],
				subparts: [],
				warnings: [],
			});
			await flush();

			const readyState = await harness.call<StudioState>("get-state");
			const committed = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: d2.draft.id,
				trackId: "IMO",
				tier: "T3",
				title: "Carried Spoiler Task",
				statement: "Initial failed draft statement.",
				syllabusNodeIds: ["imo-alg-poly"],
				expectedDraftsRevision: readyState.revisions.drafts,
				expectedTasksRevision: readyState.revisions.tasks,
			});
			assert.equal(committed.task.provenance, "official");
			assert.deepEqual(committed.task.spoilerLock, {
				state: "locked",
				hasReferenceSolution: true,
				hasMarkingScheme: false,
			});

			const req = await harness.call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", {
				taskId: committed.task.id,
				expectedRevision: committed.state.revisions.tasks,
			});
			await harness.call<ConfirmTaskSpoilerUnlockOutput>("confirm-task-spoiler-unlock", {
				taskId: committed.task.id,
				unlockToken: req.unlockToken,
				acknowledged: true,
				expectedRevision: committed.state.revisions.tasks,
			});
			const revealed = await harness.call<ReadTaskSpoilerOutput>("read-task-spoiler", {
				taskId: committed.task.id,
			});
			assert.equal(revealed.spoiler.referenceSolution, SECRET_SOLUTION);
			assert.equal(revealed.spoiler.markingScheme, undefined);

			const sAfter = await harness.call<StudioState>("get-state");
			const d3 = await harness.call<StartParserDraftOutput>("start-parser-draft", {
				preferredTrackId: "IMO",
				sourceKind: "curated_external",
				originFormat: "markdown",
				rawStatementMarkdown: "Selective commit carrySpoiler statement.",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: sAfter.revisions.drafts,
			});
			await workerHub.succeed(d3.draft.workerTaskId!, {
				title: "Selective Commit Spoiler Task",
				statement: "Selective commit carrySpoiler statement.",
				suggestedTrackId: "IMO",
				suggestedTier: "T3",
				syllabusNodeIds: ["imo-alg-poly"],
				subparts: [],
				warnings: [],
			});
			await flush();

			const sReady3 = await harness.call<StudioState>("get-state");
			const committed3 = await harness.call<CommitParserDraftOutput>("commit-parser-draft", {
				draftId: d3.draft.id,
				trackId: "IMO",
				tier: "T3",
				title: "Selective Commit Spoiler Task",
				statement: "Selective commit carrySpoiler statement.",
				syllabusNodeIds: ["imo-alg-poly"],
				carrySpoiler: { referenceSolution: false, markingScheme: true },
				expectedDraftsRevision: sReady3.revisions.drafts,
				expectedTasksRevision: sReady3.revisions.tasks,
			});
			assert.deepEqual(committed3.task.spoilerLock, {
				state: "locked",
				hasReferenceSolution: false,
				hasMarkingScheme: true,
			});
			const req3 = await harness.call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", {
				taskId: committed3.task.id,
				expectedRevision: committed3.state.revisions.tasks,
			});
			await harness.call<ConfirmTaskSpoilerUnlockOutput>("confirm-task-spoiler-unlock", {
				taskId: committed3.task.id,
				unlockToken: req3.unlockToken,
				acknowledged: true,
				expectedRevision: committed3.state.revisions.tasks,
			});
			const revealed3 = await harness.call<ReadTaskSpoilerOutput>("read-task-spoiler", {
				taskId: committed3.task.id,
			});
			assert.equal(revealed3.spoiler.referenceSolution, undefined);
			assert.equal(revealed3.spoiler.markingScheme, SECRET_SCHEME);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});
});

describe("Olympiad Studio two-step Spoiler Lock and Attempt provenance invariants", () => {
	test("enforces two-step unlock handshake, permanent solutionViewedAt across restart, and attempt provenance including mid-attempt downgrade", async () => {
		const dataDir = makeTempDir();
		const first = createHarness({ dataDirectory: dataDir });
		let taskId = "";
		let unlockedAt = "";

		try {
			const initial = await first.call<StudioState>("get-state");
			const created = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "IMO 2023 Number Theory",
				statement: "Find all composite integers n > 1 whose divisors satisfy the divisibility chain.",
				syllabusNodeIds: ["imo-nt-mod"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: initial.revisions.tasks,
			});
			taskId = created.task.id;

			await assert.rejects(
				() => first.call("read-task-spoiler", { taskId }),
				/locked/i,
			);

			const preBlindStart = await first.call<StartAttemptOutput>("start-attempt", {
				taskId,
				notes: "First blind solo try",
				expectedRevision: created.state.revisions.attempts,
			});
			assert.equal(preBlindStart.attempt.provenance, "blind_solo");
			assert.equal(preBlindStart.task.status, "in_progress");

			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						provenance: "blind_solo",
						expectedRevision: preBlindStart.state.revisions.attempts,
					}),
				/unexpected field "provenance"/i,
			);

			const preBlindDone = await first.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: preBlindStart.attempt.id,
				outcome: "partial",
				hintsUsed: 0,
				expectedRevision: preBlindStart.state.revisions.attempts,
			});
			assert.equal(preBlindDone.attempt.provenance, "blind_solo");
			assert.equal(preBlindDone.task.status, "needs_re_attempt");

			const tasksFileBeforeStep1 = fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8");
			const emittedBeforeStep1 = first.emitted.length;

			const step1 = await first.call<RequestTaskSpoilerUnlockOutput>("request-task-spoiler-unlock", {
				taskId,
				expectedRevision: preBlindDone.state.revisions.tasks,
			});
			assert.ok(step1.unlockToken.length >= 20);
			assert.equal(step1.hasReferenceSolution, true);
			assert.equal(step1.hasMarkingScheme, true);
			assert.equal(JSON.stringify(step1).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(step1).includes(SECRET_SCHEME), false);
			assert.equal(fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8"), tasksFileBeforeStep1);
			assert.equal(first.emitted.length, emittedBeforeStep1);

			await assert.rejects(
				() => first.call("read-task-spoiler", { taskId }),
				/locked/i,
			);

			await first.deactivate();

			const second = createHarness({ dataDirectory: dataDir });
			try {
				const reloaded = await second.call<GetTaskOutput>("get-task", { taskId });
				assert.equal(reloaded.task.solutionViewedAt, null);
				assert.equal(reloaded.task.spoilerLock.state, "locked");

				await assert.rejects(
					() =>
						second.call("confirm-task-spoiler-unlock", {
							taskId,
							unlockToken: step1.unlockToken,
							acknowledged: true,
							expectedRevision: reloaded.tasksRevision,
						}),
					/invalid, expired, or already-used/i,
				);

				const midAttempt = await second.call<StartAttemptOutput>("start-attempt", {
					taskId,
					notes: "Second blind attempt started before unlock",
					expectedRevision: reloaded.attemptsRevision,
				});
				assert.equal(midAttempt.attempt.provenance, "blind_solo");

				const step1Again = await second.call<RequestTaskSpoilerUnlockOutput>(
					"request-task-spoiler-unlock",
					{
						taskId,
						expectedRevision: midAttempt.state.revisions.tasks,
					},
				);

				await assert.rejects(
					() =>
						second.call("confirm-task-spoiler-unlock", {
							taskId,
							unlockToken: step1Again.unlockToken,
							acknowledged: false,
							expectedRevision: midAttempt.state.revisions.tasks,
						}),
					/acknowledged must be strictly true/i,
				);
				await assert.rejects(
					() =>
						second.call("confirm-task-spoiler-unlock", {
							taskId,
							unlockToken: "wrong-token",
							acknowledged: true,
							expectedRevision: midAttempt.state.revisions.tasks,
						}),
					/invalid, expired, or already-used/i,
				);
				await assert.rejects(
					() =>
						second.call("confirm-task-spoiler-unlock", {
							taskId,
							unlockToken: step1Again.unlockToken,
							acknowledged: true,
							expectedRevision: midAttempt.state.revisions.tasks + 9,
						}),
					/conflict/i,
				);

				const confirmed = await second.call<ConfirmTaskSpoilerUnlockOutput>(
					"confirm-task-spoiler-unlock",
					{
						taskId,
						unlockToken: step1Again.unlockToken,
						acknowledged: true,
						expectedRevision: midAttempt.state.revisions.tasks,
					},
				);
				unlockedAt = confirmed.solutionViewedAt;
				assert.ok(unlockedAt);
				assert.equal(confirmed.task.solutionViewedAt, unlockedAt);
				assert.equal(confirmed.task.spoilerLock.state, "unlocked");
				assert.equal(confirmed.task.nextAttemptProvenance, "re_attempt_after_solution");
				assert.equal(JSON.stringify(confirmed).includes(SECRET_SOLUTION), false);
				assert.equal(JSON.stringify(confirmed).includes(SECRET_SCHEME), false);

				await assert.rejects(
					() =>
						second.call("confirm-task-spoiler-unlock", {
							taskId,
							unlockToken: step1Again.unlockToken,
							acknowledged: true,
							expectedRevision: confirmed.state.revisions.tasks,
						}),
					/invalid, expired, or already-used/i,
				);

				const revealed = await second.call<ReadTaskSpoilerOutput>("read-task-spoiler", { taskId });
				assert.equal(revealed.spoiler.taskId, taskId);
				assert.equal(revealed.spoiler.solutionViewedAt, unlockedAt);
				assert.equal(revealed.spoiler.referenceSolution, SECRET_SOLUTION);
				assert.equal(revealed.spoiler.markingScheme, SECRET_SCHEME);

				const downgraded = await second.call<CompleteAttemptOutput>("complete-attempt", {
					attemptId: midAttempt.attempt.id,
					outcome: "solved",
					hintsUsed: 0,
					expectedRevision: confirmed.state.revisions.attempts,
				});
				assert.equal(downgraded.attempt.provenance, "re_attempt_after_solution");
				assert.equal(downgraded.task.status, "needs_re_attempt");

				const editedAfterUnlock = await second.call<UpdateTaskOutput>("update-task", {
					taskId,
					title: "IMO 2023 Number Theory (Edited)",
					expectedRevision: downgraded.state.revisions.tasks,
				});
				assert.equal(editedAfterUnlock.task.solutionViewedAt, unlockedAt);
			} finally {
				await second.deactivate();
			}

			const third = createHarness({ dataDirectory: dataDir });
			try {
				const state = await third.call<StudioState>("get-state");
				const afterRestartAttempt = await third.call<StartAttemptOutput>("start-attempt", {
					taskId,
					expectedRevision: state.revisions.attempts,
				});
				assert.equal(afterRestartAttempt.attempt.provenance, "re_attempt_after_solution");
				assert.equal(afterRestartAttempt.task.solutionViewedAt, unlockedAt);
				assert.equal(afterRestartAttempt.task.reAttemptCount, 2);
				assert.equal(afterRestartAttempt.task.blindSoloAttemptCount, 1);

				const revealedAfterRestart = await third.call<ReadTaskSpoilerOutput>("read-task-spoiler", {
					taskId,
				});
				assert.equal(revealedAfterRestart.spoiler.referenceSolution, SECRET_SOLUTION);
			} finally {
				await third.deactivate();
			}
		} finally {
			await first.deactivate();
			cleanupDir(dataDir);
		}
	});
});

describe("Olympiad Studio task bank filtering across track, tier, subtree, provenance, status, and spoiler-safe query", () => {
	test("filters across all criteria and never leaks hidden spoiler text via search query", async () => {
		const dataDir = makeTempDir();
		const harness = createHarness({ dataDirectory: dataDir });
		try {
			const s0 = await harness.call<StudioState>("get-state");

			const tUntried = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Polynomial Roots Olympiad",
				statement: "Let P be a monic polynomial with integer coefficients.",
				syllabusNodeIds: ["imo-alg-poly"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				sourceCitation: "USAMO 2021 P1",
				spoilerVault: { referenceSolution: SECRET_SOLUTION, markingScheme: SECRET_SCHEME },
				expectedRevision: s0.revisions.tasks,
			});

			const tInProgress = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "Functional Equation Search",
				statement: "Find all functions f: R -> R.",
				syllabusNodeIds: ["imo-alg-func"],
				sourceKind: "curated_external",
				originFormat: "pdf",
				expectedRevision: tUntried.state.revisions.tasks,
			});

			const tBlindSolved = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T3",
				title: "Gauss Flux Cylinder",
				statement: "Find the electric field inside an infinite charged cylinder.",
				syllabusNodeIds: ["ipho-em-stat"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { referenceSolution: "Gauss law symmetry proof" },
				expectedRevision: tInProgress.state.revisions.tasks,
			});

			const tHintSolved = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IOI",
				tier: "T2",
				title: "Segment Tree Range Sum",
				statement: "Support lazy range updates.",
				syllabusNodeIds: ["ioi-ds-seg"],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
				expectedRevision: tBlindSolved.state.revisions.tasks,
			});

			const tNeedsReattempt = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IAIO",
				tier: "T1",
				title: "Cross-Entropy Gradient",
				statement: "Differentiate softmax cross-entropy loss.",
				syllabusNodeIds: ["iaio-dl-attn"],
				sourceKind: "general_textbook",
				originFormat: "manual",
				expectedRevision: tHintSolved.state.revisions.tasks,
			});

			let attemptsRev = tNeedsReattempt.state.revisions.attempts;

			const aInProgress = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: tInProgress.task.id,
				expectedRevision: attemptsRev,
			});
			attemptsRev = aInProgress.state.revisions.attempts;

			const aBlind = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: tBlindSolved.task.id,
				expectedRevision: attemptsRev,
			});
			const aBlindDone = await harness.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: aBlind.attempt.id,
				outcome: "solved",
				hintsUsed: 0,
				expectedRevision: aBlind.state.revisions.attempts,
			});
			attemptsRev = aBlindDone.state.revisions.attempts;

			const aHints = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: tHintSolved.task.id,
				expectedRevision: attemptsRev,
			});
			const aHintsDone = await harness.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: aHints.attempt.id,
				outcome: "solved",
				hintsUsed: 2,
				expectedRevision: aHints.state.revisions.attempts,
			});
			attemptsRev = aHintsDone.state.revisions.attempts;

			const aAbandoned = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: tNeedsReattempt.task.id,
				expectedRevision: attemptsRev,
			});
			await harness.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: aAbandoned.attempt.id,
				outcome: "abandoned",
				expectedRevision: aAbandoned.state.revisions.attempts,
			});

			const all = await harness.call<ListTasksOutput>("list-tasks");
			assert.equal(all.tasks.length, 5);
			assert.equal(JSON.stringify(all).includes(SECRET_SOLUTION), false);

			const imoSubtree = await harness.call<ListTasksOutput>("list-tasks", {
				filter: { trackId: "IMO", syllabusNodeId: "imo-alg" },
			});
			assert.deepEqual(
				imoSubtree.tasks.map((t) => t.id).sort(),
				[tUntried.task.id, tInProgress.task.id].sort(),
			);

			const byTier = await harness.call<ListTasksOutput>("list-tasks", { filter: { tier: "T3" } });
			assert.equal(byTier.tasks.length, 2);

			assert.equal(
				(await harness.call<ListTasksOutput>("list-tasks", { filter: { provenance: "official" } })).tasks
					.length,
				2,
			);
			assert.equal(
				(await harness.call<ListTasksOutput>("list-tasks", { filter: { provenance: "ungrounded" } }))
					.tasks.length,
				2,
			);
			assert.equal(
				(await harness.call<ListTasksOutput>("list-tasks", { filter: { provenance: "ai_generated" } }))
					.tasks.length,
				1,
			);

			assert.deepEqual(
				(await harness.call<ListTasksOutput>("list-tasks", { filter: { status: "untried" } })).tasks.map(
					(t) => t.id,
				),
				[tUntried.task.id],
			);
			assert.deepEqual(
				(await harness.call<ListTasksOutput>("list-tasks", { filter: { status: "in_progress" } })).tasks.map(
					(t) => t.id,
				),
				[tInProgress.task.id],
			);
			assert.deepEqual(
				(
					await harness.call<ListTasksOutput>("list-tasks", { filter: { status: "blind_solo_solved" } })
				).tasks.map((t) => t.id),
				[tBlindSolved.task.id],
			);
			assert.deepEqual(
				(
					await harness.call<ListTasksOutput>("list-tasks", { filter: { status: "solved_with_hints" } })
				).tasks.map((t) => t.id),
				[tHintSolved.task.id],
			);
			assert.deepEqual(
				(
					await harness.call<ListTasksOutput>("list-tasks", { filter: { status: "needs_re_attempt" } })
				).tasks.map((t) => t.id),
				[tNeedsReattempt.task.id],
			);

			const citationMatch = await harness.call<ListTasksOutput>("list-tasks", {
				filter: { query: "USAMO 2021" },
			});
			assert.deepEqual(
				citationMatch.tasks.map((t) => t.id),
				[tUntried.task.id],
			);

			const spoilerQueryLocked = await harness.call<ListTasksOutput>("list-tasks", {
				filter: { query: SECRET_SOLUTION },
			});
			assert.equal(spoilerQueryLocked.tasks.length, 0);

			const schemeQueryLocked = await harness.call<ListTasksOutput>("list-tasks", {
				filter: { query: SECRET_SCHEME },
			});
			assert.equal(schemeQueryLocked.tasks.length, 0);

			await assert.rejects(
				() => harness.call("list-tasks", { filter: { unknownKey: "x" } }),
				/unexpected field "unknownKey"/i,
			);
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});
});

describe("Olympiad Studio model-slot routing and Settings overrides", () => {
	test("defaults to strong/cheap/vision host slots, persists overrides without mutating catalog, clears with null without catalog access, and rejects invalid pins", async () => {
		const dataDir = makeTempDir();
		const harness = createHarness({ dataDirectory: dataDir });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			assert.equal(harness.catalogCalls, 0);

			const nonOverrideSave = await harness.call<StateMutationOutput>("save-settings", {
				defaultTrack: "IPhO",
				expectedRevision: s0.revisions.settings,
			});
			assert.equal(harness.catalogCalls, 0);

			const routing = await harness.call<ModelRoutingStateOutput>("get-model-routing");
			assert.equal(harness.catalogCalls, 1);
			assert.equal(routing.resolved.coach.ok, true);
			assert.equal(routing.resolved.coach.source, "host_slot");
			assert.equal(routing.resolved.coach.hostSlot, "strong");
			if (routing.resolved.coach.ok) {
				assert.deepEqual(routing.resolved.coach.spec, {
					provider: "anthropic",
					id: "claude-opus-4-6",
					thinkingLevel: "high",
				});
			}
			assert.equal(routing.resolved.parser.ok, true);
			assert.equal(routing.resolved.parser.hostSlot, "cheap");
			assert.equal(routing.resolved.vision.ok, true);
			assert.equal(routing.resolved.vision.hostSlot, "vision");
			assert.equal(routing.models.length, 4);
			assert.equal(routing.providers.length, 4);

			const savedOverrides = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: {
					coach: { provider: "google", id: "gemini-2.5-flash", thinkingLevel: "high" },
					parser: { provider: "google", id: "gemini-2.5-flash", thinkingLevel: "minimal" },
					vision: { provider: "anthropic", id: "claude-opus-4-6", thinkingLevel: "medium" },
				},
				expectedRevision: nonOverrideSave.state.revisions.settings,
			});
			assert.equal(harness.catalogCalls, 2);

			const routingAfterOverride = await harness.call<ModelRoutingStateOutput>("get-model-routing");
			assert.equal(routingAfterOverride.resolved.coach.source, "override");
			assert.equal(routingAfterOverride.resolved.parser.source, "override");
			assert.equal(routingAfterOverride.resolved.vision.source, "override");

			const rev = savedOverrides.state.revisions.settings;
			await assert.rejects(
				() =>
					harness.call("save-settings", {
						modelOverrides: {
							coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
						},
						expectedRevision: rev,
					}),
				/provider "deepseek".*active credential/i,
			);
			await assert.rejects(
				() =>
					harness.call("save-settings", {
						modelOverrides: {
							parser: { provider: "openai", id: "nonexistent-model" },
						},
						expectedRevision: rev,
					}),
				/not present in the host model catalog/i,
			);
			await assert.rejects(
				() =>
					harness.call("save-settings", {
						modelOverrides: {
							parser: { provider: "openai", id: "gpt-4.1-mini", thinkingLevel: "high" },
						},
						expectedRevision: rev,
					}),
				/thinking level "high" is not supported/i,
			);
			await assert.rejects(
				() =>
					harness.call("save-settings", {
						modelOverrides: {
							vision: { provider: "openai", id: "gpt-4.1-mini" },
						},
						expectedRevision: rev,
					}),
				/does not support image input/i,
			);
			await assert.rejects(
				() =>
					harness.call("save-settings", {
						expectedRevision: rev,
					}),
				/provide defaultTrack, tierSoloMinutes, modelOverrides, or localVerifier/i,
			);

			const callsBeforeClear = harness.catalogCalls;
			const cleared = await harness.call<StateMutationOutput>("save-settings", {
				modelOverrides: { parser: null },
				expectedRevision: rev,
			});
			assert.equal(harness.catalogCalls, callsBeforeClear);
			assert.equal(cleared.state.settings.modelOverrides?.parser, null);
			assert.deepEqual(cleared.state.settings.modelOverrides?.coach, {
				provider: "google",
				id: "gemini-2.5-flash",
				thinkingLevel: "high",
			});

			await harness.deactivate();

			const restarted = createHarness({ dataDirectory: dataDir });
			try {
				const routingReloaded = await restarted.call<ModelRoutingStateOutput>("get-model-routing");
				assert.equal(routingReloaded.overrides.parser, null);
				assert.equal(routingReloaded.resolved.parser.source, "host_slot");
				assert.equal(routingReloaded.resolved.coach.source, "override");
				assert.equal(routingReloaded.resolved.vision.source, "override");
			} finally {
				await restarted.deactivate();
			}
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});
});
