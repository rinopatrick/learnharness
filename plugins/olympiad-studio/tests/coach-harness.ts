import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
	GraphSnapshot,
	ModelCatalogResponse,
	PluginAgentDefinition,
	PluginAgentInputOptions,
	PluginAgentService,
	PluginAgentSnapshot,
	PluginBackendContext,
	PluginCleanup,
	PluginInferenceRequest,
	PluginWorkerService,
} from "learnharness-plugin-api";
import { activate, type BackendClock } from "../src/backend.ts";

export const T0_ISO = "2026-12-22T10:00:00.000Z";
export const MINUTE_MS = 60_000;
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const PNG_RAW =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
export const PNG_URI = `data:image/png;base64,${PNG_RAW}`;
export const JPEG_RAW = "/9j/4AAQSkZJ";
export const JPEG_URI = `data:image/jpeg;base64,${JPEG_RAW}`;

export const SECRET_REF_SOLUTION = "CONFIDENTIAL_OFFICIAL_SOLUTION_TOKEN_774411";
export const SECRET_MARKING_SCHEME = "CONFIDENTIAL_MARKING_RUBRIC_TOKEN_885522";
export const SECRET_PRESOLVE_BODY = "CONFIDENTIAL_AI_PRESOLVE_PROOF_TOKEN_663399";

export class FakeClock implements BackendClock {
	private currentMs: number;

	constructor(initialIso = T0_ISO) {
		this.currentMs = Date.parse(initialIso);
	}

	nowMs(): number {
		return this.currentMs;
	}

	nowIso(): string {
		return new Date(this.currentMs).toISOString();
	}

	advanceMinutes(minutes: number): void {
		this.currentMs += minutes * MINUTE_MS;
	}
}

export function makeTempDir(prefix = "olympiad-studio-hints-backend-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function cleanupDir(dir: string): void {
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

export function makeCatalog(overrides?: Partial<ModelCatalogResponse>): ModelCatalogResponse {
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
			id: "claude-sonnet-4-6",
			name: "Claude Sonnet 4.6",
			provider: "anthropic",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["off", "low", "medium", "high"],
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
			contextWindow: 200_000,
			maxTokens: 16_384,
		},
		{
			id: "deepseek-r1",
			name: "DeepSeek R1",
			provider: "deepseek",
			reasoning: true,
			input: ["text"],
			supportedLevels: ["off", "low", "high"],
			cost: { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
			contextWindow: 64_000,
			maxTokens: 8_192,
		},
		{
			id: "gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
			provider: "google",
			reasoning: true,
			input: ["text", "image"],
			supportedLevels: ["off", "low", "medium", "high"],
			cost: { input: 1.25, output: 5, cacheRead: 0.3, cacheWrite: 1.25 },
			contextWindow: 1_000_000,
			maxTokens: 16_384,
		},
		{
			id: "gpt-4.1-vision",
			name: "GPT-4.1 Vision",
			provider: "openai",
			reasoning: false,
			input: ["text", "image"],
			supportedLevels: ["off"],
			cost: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2 },
			contextWindow: 128_000,
			maxTokens: 16_384,
		},
	];
	const providers: ModelCatalogResponse["providers"] = overrides?.providers ?? [
		{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
		{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true },
		{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
		{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
	];
	const slots: ModelCatalogResponse["slots"] = {
		strong: { model: { provider: "anthropic", id: "claude-opus-4-6" }, thinkingLevel: "high" },
		cheap: { model: { provider: "deepseek", id: "deepseek-r1" }, thinkingLevel: "low" },
		vision: { model: { provider: "google", id: "gemini-2.5-pro" } },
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

function assertValidAgentId(value: string, label: string): void {
	if (typeof value !== "string" || !AGENT_ID_PATTERN.test(value)) {
		throw new Error(`Invalid ${label}: "${String(value)}"`);
	}
}

export interface FakeAgentTurnContext {
	readonly definition: PluginAgentDefinition;
	readonly sessionId: string;
	readonly prompt: string;
	readonly requestId: string;
	readonly signal: AbortSignal;
	callTool(
		name: string,
		args: Record<string, unknown>,
		narrationText?: string,
	): Promise<{
		readonly content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
		readonly details: unknown;
	}>;
}

type FakeAgentTurnOutcome =
	| string
	| {
			readonly text: string;
			readonly stopReason?: "stop" | "toolUse" | "error" | "aborted";
			readonly skipFinalAssistantMessage?: boolean;
	  };

type FakeAgentTurnHandler = (ctx: FakeAgentTurnContext) => Promise<FakeAgentTurnOutcome>;

interface FakeAgentSessionState {
	record: PluginAgentSnapshot;
	listeners: Set<(snapshot: PluginAgentSnapshot) => void>;
	activeController?: AbortController;
}

export class FakePluginAgentService implements PluginAgentService {
	readonly definitions = new Map<string, PluginAgentDefinition>();
	readonly registeredHistory: PluginAgentDefinition[] = [];
	readonly unregisteredIds: string[] = [];
	readonly createdSessions: Array<{ sessionId: string; definitionId: string }> = [];
	readonly sendCalls: Array<{ sessionId: string; definitionId: string; text: string; requestId: string }> = [];
	readonly abortedSessionIds: string[] = [];
	readonly toolCalls: Array<{
		sessionId: string;
		definitionId: string;
		toolName: string;
		args: Record<string, unknown>;
		resultContent: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
		details: unknown;
	}> = [];

	private readonly sessions = new Map<string, FakeAgentSessionState>();
	private turnHandler: FakeAgentTurnHandler;
	private disposed = false;

	constructor(turnHandler: FakeAgentTurnHandler) {
		this.turnHandler = turnHandler;
	}

	setTurnHandler(handler: FakeAgentTurnHandler): void {
		this.turnHandler = handler;
	}

	private cloneSnap(record: PluginAgentSnapshot): PluginAgentSnapshot {
		return structuredClone(record);
	}

	private notify(session: FakeAgentSessionState): void {
		const snap = this.cloneSnap(session.record);
		for (const listener of [...session.listeners]) {
			listener(snap);
		}
	}

	register(definition: PluginAgentDefinition): () => void {
		if (this.disposed) throw new Error("Agent service disposed");
		assertValidAgentId(definition.id, "definition id");
		if (this.definitions.has(definition.id)) {
			throw new Error(`Duplicate agent definition: ${definition.id}`);
		}
		const seenTools = new Set<string>();
		for (const tool of definition.tools ?? []) {
			assertValidAgentId(tool.name, "tool name");
			if (seenTools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
			seenTools.add(tool.name);
		}
		this.definitions.set(definition.id, definition);
		this.registeredHistory.push(definition);
		return () => {
			if (this.definitions.get(definition.id) !== definition) return;
			this.definitions.delete(definition.id);
			this.unregisteredIds.push(definition.id);
			for (const session of this.sessions.values()) {
				if (session.record.definitionId === definition.id && session.activeController) {
					this.abort(session.record.id);
				}
			}
		};
	}

	create(definitionId: string): PluginAgentSnapshot {
		if (this.disposed) throw new Error("Agent service disposed");
		assertValidAgentId(definitionId, "definition id");
		if (!this.definitions.has(definitionId)) {
			throw new Error(`Unknown definition: ${definitionId}`);
		}
		const id = `sess_${randomUUID().replace(/-/g, "")}`;
		assertValidAgentId(id, "session id");
		const now = new Date().toISOString();
		const record: PluginAgentSnapshot = {
			version: 1,
			id,
			definitionId,
			createdAt: now,
			updatedAt: now,
			messages: [],
			pending: [],
			status: "idle",
			acceptedInputs: [],
		};
		this.sessions.set(id, { record, listeners: new Set() });
		this.createdSessions.push({ sessionId: id, definitionId });
		return this.cloneSnap(record);
	}

	list(): PluginAgentSnapshot[] {
		return [...this.sessions.values()].map((s) => this.cloneSnap(s.record));
	}

	get(id: string): PluginAgentSnapshot {
		assertValidAgentId(id, "session id");
		const session = this.sessions.get(id);
		if (!session) throw new Error(`Session not found: ${id}`);
		return this.cloneSnap(session.record);
	}

	async send(
		id: string,
		text: string,
		options: PluginAgentInputOptions,
	): Promise<PluginAgentSnapshot> {
		if (this.disposed) throw new Error("Agent service disposed");
		assertValidAgentId(id, "session id");
		assertValidAgentId(options.requestId, "request id");
		const session = this.sessions.get(id);
		if (!session) throw new Error(`Session not found: ${id}`);
		const definition = this.definitions.get(session.record.definitionId);
		if (!definition) throw new Error(`Definition unavailable: ${session.record.definitionId}`);
		if (session.record.acceptedInputs.includes(options.requestId)) {
			return this.cloneSnap(session.record);
		}
		if (session.record.status === "running") {
			throw new Error("Plugin agent session is busy");
		}
		if (!text.trim()) {
			throw new Error("Explicit nonempty prompt required");
		}

		this.sendCalls.push({
			sessionId: id,
			definitionId: definition.id,
			text,
			requestId: options.requestId,
		});

		session.record = {
			...session.record,
			status: "running",
			error: undefined,
			updatedAt: new Date().toISOString(),
			acceptedInputs: [...session.record.acceptedInputs, options.requestId],
			messages: [
				...session.record.messages,
				{ role: "user", content: text, timestamp: Date.now() },
			],
		};

		const controller = new AbortController();
		session.activeController = controller;
		const acceptedSnap = this.cloneSnap(session.record);
		this.notify(session);

		void (async () => {
			try {
				const outcome = await this.turnHandler({
					definition,
					sessionId: id,
					prompt: text,
					requestId: options.requestId,
					signal: controller.signal,
					callTool: async (toolName, args, narrationText) => {
						if (controller.signal.aborted) {
							throw new DOMException("Aborted", "AbortError");
						}
						const tool = definition.tools?.find((t) => t.name === toolName);
						if (!tool || tool.kind === "input") {
							throw new Error(`Unknown server tool: ${toolName}`);
						}
						const toolCallId = `tc_${randomUUID().replace(/-/g, "")}`;
						if (narrationText !== undefined) {
							session.record = {
								...session.record,
								updatedAt: new Date().toISOString(),
								messages: [
									...session.record.messages,
									{
										role: "assistant",
										api: "anthropic-messages",
										provider: definition.model.provider,
										model: definition.model.id,
										content: [
											...(narrationText.length > 0
												? [{ type: "text" as const, text: narrationText }]
												: []),
											{
												type: "toolCall" as const,
												id: toolCallId,
												name: toolName,
												arguments: args as Record<string, never>,
											},
										],
										usage: {
											input: 20,
											output: 10,
											cacheRead: 0,
											cacheWrite: 0,
											totalTokens: 30,
											cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
										},
										stopReason: "toolUse",
										timestamp: Date.now(),
									},
								],
							};
						}
						const result = await tool.execute(toolCallId, args, controller.signal);
						const content = (result.content ?? []) as Array<
							{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
						>;
						this.toolCalls.push({
							sessionId: id,
							definitionId: definition.id,
							toolName,
							args: structuredClone(args),
							resultContent: structuredClone(content),
							details: structuredClone(result.details),
						});
						session.record = {
							...session.record,
							updatedAt: new Date().toISOString(),
							messages: [
								...session.record.messages,
								{
									role: "toolResult",
									toolCallId,
									toolName,
									content,
									details: result.details as never,
									isError: false,
									timestamp: Date.now(),
								},
							],
						};
						return { content, details: result.details };
					},
				});

				if (controller.signal.aborted || session.activeController !== controller) {
					return;
				}
				session.activeController = undefined;
				const normalizedOutcome =
					typeof outcome === "string"
						? { text: outcome, stopReason: "stop" as const, skipFinalAssistantMessage: false }
						: {
								text: outcome.text,
								stopReason: outcome.stopReason ?? ("stop" as const),
								skipFinalAssistantMessage: outcome.skipFinalAssistantMessage ?? false,
							};
				session.record = {
					...session.record,
					status: "idle",
					updatedAt: new Date().toISOString(),
					messages: normalizedOutcome.skipFinalAssistantMessage
						? session.record.messages
						: [
								...session.record.messages,
								{
									role: "assistant",
									api: "anthropic-messages",
									provider: definition.model.provider,
									model: definition.model.id,
									content:
										normalizedOutcome.text.length > 0
											? [{ type: "text", text: normalizedOutcome.text }]
											: [],
									usage: {
										input: 50,
										output: 30,
										cacheRead: 0,
										cacheWrite: 0,
										totalTokens: 80,
										cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
									},
									stopReason: normalizedOutcome.stopReason,
									timestamp: Date.now(),
								},
							],
				};
				this.notify(session);
			} catch (error) {
				if (controller.signal.aborted || session.activeController !== controller) {
					return;
				}
				session.activeController = undefined;
				session.record = {
					...session.record,
					status: "error",
					error: error instanceof Error ? error.message : String(error),
					updatedAt: new Date().toISOString(),
				};
				this.notify(session);
			}
		})();

		return acceptedSnap;
	}

	async answer(): Promise<PluginAgentSnapshot> {
		throw new Error("answer() is not used by Olympiad Studio search coach");
	}

	async run(): Promise<PluginAgentSnapshot> {
		throw new Error("run() is not used by Olympiad Studio search coach");
	}

	abort(id: string): void {
		assertValidAgentId(id, "session id");
		const session = this.sessions.get(id);
		if (!session) throw new Error(`Session not found: ${id}`);
		this.abortedSessionIds.push(id);
		if (!session.activeController) return;
		const controller = session.activeController;
		session.activeController = undefined;
		controller.abort(new DOMException("Run cancelled", "AbortError"));
		session.record = {
			...session.record,
			status: "interrupted",
			error: "Run cancelled",
			updatedAt: new Date().toISOString(),
		};
		this.notify(session);
	}

	subscribe(id: string, listener: (snapshot: PluginAgentSnapshot) => void): () => void {
		assertValidAgentId(id, "session id");
		const session = this.sessions.get(id);
		if (!session) throw new Error(`Session not found: ${id}`);
		session.listeners.add(listener);
		listener(this.cloneSnap(session.record));
		return () => {
			session.listeners.delete(listener);
		};
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		for (const session of this.sessions.values()) {
			if (session.activeController) {
				this.abort(session.record.id);
			}
			session.listeners.clear();
		}
		this.definitions.clear();
	}
}

function createNoopWorkerService(): PluginWorkerService {
	return {
		register: () => () => {},
		list: () => [],
		start() {
			throw new Error("workers.start not expected in hint tests");
		},
		get() {
			throw new Error("workers.get not expected in hint tests");
		},
		subscribe() {
			throw new Error("workers.subscribe not expected in hint tests");
		},
		wait() {
			throw new Error("workers.wait not expected in hint tests");
		},
		cancel() {
			throw new Error("workers.cancel not expected in hint tests");
		},
		dispose: async () => {},
	};
}

export function createHarness(options: {
	dataDirectory: string;
	clock: FakeClock;
	catalog?: ModelCatalogResponse;
	catalogResponder?: () => Promise<ModelCatalogResponse>;
	agentService?: FakePluginAgentService;
	visionResponder?: (request: PluginInferenceRequest) => Promise<string> | string;
	completeResponder?: (request: PluginInferenceRequest) => Promise<string> | string;
	graph?: GraphSnapshot | (() => GraphSnapshot);
	coachTimeoutMs?: number;
}) {
	const controller = new AbortController();
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const cleanups: PluginCleanup[] = [];
	const catalogCalls: number[] = [];
	const visionRequests: PluginInferenceRequest[] = [];
	const learningCalls = {
		listSessions: 0,
		getSession: 0,
		graph: 0,
		readGraphFile: 0,
	};
	const catalog = options.catalog ?? makeCatalog();

	const agents =
		options.agentService ??
		new FakePluginAgentService(async () => "Default hint text.");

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
			listSessions: () => {
				learningCalls.listSessions += 1;
				return [];
			},
			getSession: () => {
				learningCalls.getSession += 1;
				return null;
			},
			graph: () => {
				learningCalls.graph += 1;
				if (typeof options.graph === "function") return options.graph();
				return options.graph ?? makeEmptyGraph();
			},
			readGraphFile() {
				learningCalls.readGraphFile += 1;
				throw new Error("Forbidden readGraphFile call");
			},
		},
		inference: {
			async catalog() {
				catalogCalls.push(Date.now());
				if (options.catalogResponder) {
					return structuredClone(await options.catalogResponder());
				}
				return structuredClone(catalog);
			},
			stream() {
				throw new Error("Unexpected inference.stream call");
			},
			async complete(request) {
				visionRequests.push(structuredClone(request));
				const text = options.completeResponder
					? await options.completeResponder(request)
					: options.visionResponder
						? await options.visionResponder(request)
						: `Transcribed by ${request.model.provider}/${request.model.id}: handwritten sketch shows $a^3 + b^3 \\ge ab(a+b)$.`;
				return {
					role: "assistant",
					api: "google-generative-ai",
					provider: request.model.provider,
					model: request.model.id,
					content: [{ type: "text", text }],
					usage: {
						input: 80,
						output: 25,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 105,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
					stopReason: "stop",
					timestamp: Date.now(),
				};
			},
		},
		agents,
		workers: createNoopWorkerService(),
		createBackgroundTool() {
			throw new Error("Forbidden createBackgroundTool call");
		},
		registerInstructions() {
			throw new Error("Forbidden registerInstructions call (core Practice must stay untouched)");
		},
		registerTools() {
			throw new Error("Forbidden registerTools call (core Practice must stay untouched)");
		},
		registerQuestionType() {
			throw new Error("Forbidden registerQuestionType call (core Practice must stay untouched)");
		},
		registerProblemType() {
			throw new Error("Forbidden registerProblemType call (core Practice must stay untouched)");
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

	const dispose = activate(ctx, {
		clock: options.clock,
		...(options.coachTimeoutMs !== undefined ? { coachTimeoutMs: options.coachTimeoutMs } : {}),
	});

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
		agents,
		catalogCalls,
		visionRequests,
		learningCalls,
	};
}

export function assertNoSecretLeak(payload: unknown): void {
	const text = typeof payload === "string" ? payload : JSON.stringify(payload);
	assert.equal(text.includes(SECRET_REF_SOLUTION), false, "Leaked official reference solution");
	assert.equal(text.includes(SECRET_MARKING_SCHEME), false, "Leaked official marking scheme");
	assert.equal(text.includes(SECRET_PRESOLVE_BODY), false, "Leaked confidential AI pre-solve");
}

export function extractAttemptIdFromPrompt(prompt: string): string {
	const match = /"attemptId":\s*"([^"]+)"/.exec(prompt) ?? /attempt "([^"]+)"/.exec(prompt);
	assert.ok(match?.[1], `Could not find attemptId in prompt: ${prompt}`);
	return match[1];
}

export function extractTaskIdFromPrompt(prompt: string): string {
	const match = /"taskId":\s*"([^"]+)"/.exec(prompt) ?? /task "([^"]+)"/.exec(prompt);
	assert.ok(match?.[1], `Could not find taskId in prompt: ${prompt}`);
	return match[1];
}
