import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type {
	GraphSnapshot,
	ModelCatalogResponse,
	PluginAction,
	PluginActionPlacement,
	PluginAgentDefinition,
	PluginAgentInputOptions,
	PluginAgentService,
	PluginAgentSnapshot,
	PluginBackendContext,
	PluginBadgeProps,
	PluginButtonProps,
	PluginCleanup,
	PluginDialogProps,
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginInferenceRequest,
	PluginMarkdownProps,
	PluginMenuProps,
	PluginNotification,
	PluginSelectProps,
	PluginSettingsSchema,
	PluginTreeProps,
	PluginView,
	PluginWidgetHandle,
	PluginWidgetOptions,
	PluginWorkerService,
} from "learnharness-plugin-api";
import { activate as activateBackend, type BackendClock } from "../src/backend.ts";
type AppEvent = Parameters<Parameters<PluginFrontendContext["onAppEvent"]>[0]>[0];

// Load linkedom via createRequire so strict tsconfig (skipLibCheck: false) skips linkedom's DOM .d.ts files.
const require = createRequire(import.meta.url);
const { parseHTML } = require("linkedom") as {
	parseHTML(html: string): { document: Document };
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const T0_ISO = "2026-12-22T10:00:00.000Z";
const MINUTE_MS = 60_000;
const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const PNG_RAW =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_DATA_URI = `data:image/png;base64,${PNG_RAW}`;
const JPEG_RAW = "/9j/4AAQSkZJ";
const JPEG_DATA_URI = `data:image/jpeg;base64,${JPEG_RAW}`;

const SECRET_REF_SOLUTION = "CONFIDENTIAL_UI_OFFICIAL_SOLUTION_993311";
const SECRET_MARKING_SCHEME = "CONFIDENTIAL_UI_MARKING_SCHEME_882200";
const SECRET_PRESOLVE_PROOF = "CONFIDENTIAL_UI_AI_PRESOLVE_771144";

let cachedBundleCode: string | null = null;
let cachedFrontendModuleUrl: string | null = null;

function buildFrontendBundle(): string {
	if (!cachedBundleCode) {
		const built = buildSync({
			absWorkingDir: rootDir,
			entryPoints: ["src/main.ts"],
			bundle: true,
			platform: "browser",
			format: "esm",
			target: "es2022",
			write: false,
		});
		const code = built.outputFiles[0]?.text;
		assert.ok(code, "esbuild must emit browser bundle for src/main.ts");
		cachedBundleCode = code;
	}
	return cachedBundleCode;
}

function loadFrontendModule(): Promise<{ activate: (ctx: PluginFrontendContext) => () => void }> {
	if (!cachedFrontendModuleUrl) {
		const code = buildFrontendBundle();
		cachedFrontendModuleUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
	}
	return import(cachedFrontendModuleUrl) as Promise<{
		activate: (ctx: PluginFrontendContext) => () => void;
	}>;
}

class FakeClock implements BackendClock {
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

function makeTempDir(prefix = "olympiad-studio-hints-ui-"): string {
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

function makeCatalog(overrides?: Partial<ModelCatalogResponse>): ModelCatalogResponse {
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

interface FakeAgentTurnContext {
	readonly definition: PluginAgentDefinition;
	readonly sessionId: string;
	readonly prompt: string;
	readonly requestId: string;
	readonly signal: AbortSignal;
	callTool(name: string, args: Record<string, unknown>): Promise<{
		readonly content: Array<
			{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
		>;
		readonly details: unknown;
	}>;
}

type FakeAgentTurnHandler = (ctx: FakeAgentTurnContext) => Promise<string>;

interface FakeAgentSessionState {
	record: PluginAgentSnapshot;
	listeners: Set<(snapshot: PluginAgentSnapshot) => void>;
	activeController?: AbortController;
}

class FakePluginAgentService implements PluginAgentService {
	readonly definitions = new Map<string, PluginAgentDefinition>();
	readonly registeredHistory: PluginAgentDefinition[] = [];
	readonly unregisteredIds: string[] = [];
	readonly sendCalls: Array<{ sessionId: string; definitionId: string; text: string; requestId: string }> = [];
	readonly abortedSessionIds: string[] = [];
	readonly toolCalls: Array<{
		sessionId: string;
		definitionId: string;
		toolName: string;
		args: Record<string, unknown>;
		resultContent: Array<
			{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
		>;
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
		return this.cloneSnap(record);
	}

	list(): PluginAgentSnapshot[] {
		return [...this.sessions.values()].map((s) => this.cloneSnap(s.record));
	}

	get(id: string): PluginAgentSnapshot {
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
				const replyText = await this.turnHandler({
					definition,
					sessionId: id,
					prompt: text,
					requestId: options.requestId,
					signal: controller.signal,
					callTool: async (toolName, args) => {
						if (controller.signal.aborted) {
							throw new DOMException("Aborted", "AbortError");
						}
						const tool = definition.tools?.find((t) => t.name === toolName);
						if (!tool || tool.kind === "input") {
							throw new Error(`Unknown server tool: ${toolName}`);
						}
						const toolCallId = `tc_${randomUUID().replace(/-/g, "")}`;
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

				if (controller.signal.aborted || session.activeController !== controller) return;
				session.activeController = undefined;
				session.record = {
					...session.record,
					status: "idle",
					updatedAt: new Date().toISOString(),
					messages: [
						...session.record.messages,
						{
							role: "assistant",
							api: "anthropic-messages",
							provider: definition.model.provider,
							model: definition.model.id,
							content: replyText.length > 0 ? [{ type: "text", text: replyText }] : [],
							usage: {
								input: 50,
								output: 30,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 80,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: "stop",
							timestamp: Date.now(),
						},
					],
				};
				this.notify(session);
			} catch (error) {
				if (controller.signal.aborted || session.activeController !== controller) return;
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
			throw new Error("Unexpected workers.start in hint UI tests");
		},
		get() {
			throw new Error("Unexpected workers.get in hint UI tests");
		},
		subscribe() {
			throw new Error("Unexpected workers.subscribe in hint UI tests");
		},
		wait() {
			throw new Error("Unexpected workers.wait in hint UI tests");
		},
		cancel() {
			throw new Error("Unexpected workers.cancel in hint UI tests");
		},
		dispose: async () => {},
	};
}

function flush(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

async function settleUi(): Promise<void> {
	await flush();
	await flush();
	await flush();
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`Timed out waiting for: ${description}`);
		}
		await flush();
	}
}

interface TrackedHandle {
	kind: string;
	container: HTMLElement;
	props: unknown;
	disposed: boolean;
	dispose(): void;
}

async function createHintsUiHarness(options: {
	dataDirectory: string;
	clock: FakeClock;
	agentService?: FakePluginAgentService;
	catalog?: ModelCatalogResponse;
	visionResponder?: (request: PluginInferenceRequest) => Promise<string> | string;
	completeResponder?: (request: PluginInferenceRequest) => Promise<string> | string;
	graph?: GraphSnapshot | (() => GraphSnapshot);
	onBeforeCall?: (operation: string, input: unknown) => Promise<void> | void;
	onAfterCall?: (operation: string) => Promise<void> | void;
}) {
	const { document } = parseHTML("<html><body></body></html>");
	(globalThis as unknown as { document: Document }).document = document;
	const win = document.defaultView!;
	Object.assign(globalThis, {
		window: win,
		MutationObserver: win.MutationObserver,
		requestAnimationFrame: () => 1,
		cancelAnimationFrame: () => {},
	});
	Object.assign(document, { getSelection: () => null, hasFocus: () => false });

	const prevCreateObjectUrl = URL.createObjectURL;
	let createObjectUrlCalls = 0;
	URL.createObjectURL = (() => {
		createObjectUrlCalls += 1;
		throw new Error("URL.createObjectURL is forbidden by CSP img-src 'self' data:");
	}) as typeof URL.createObjectURL;

	const app = document.createElement("main");
	document.body.append(app);

	const backendController = new AbortController();
	const frontendController = new AbortController();
	const backendHandlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const backendCleanups: PluginCleanup[] = [];
	const frontendCleanups: PluginCleanup[] = [];

	const notificationListeners = new Set<(event: PluginNotification) => void>();
	const resyncListeners = new Set<() => void>();
	const appEventListeners = new Set<(event: AppEvent) => void>();

	const registeredViews = new Map<string, PluginView>();
	const registeredActions = new Map<string, PluginAction>();
	const placedActions = new Map<string, PluginActionPlacement>();

	const drafts: Array<Parameters<PluginFrontendContext["app"]["openDraft"]>[0]> = [];
	const openedSessions: string[] = [];
	const calls: Array<{ operation: string; input: unknown; result?: unknown }> = [];
	const handles: TrackedHandle[] = [];
	const catalogCalls: number[] = [];
	const visionRequests: PluginInferenceRequest[] = [];
	const learningCalls = {
		listSessions: 0,
		getSession: 0,
		graph: 0,
		readGraphFile: 0,
	};
	let markdownMountCalls = 0;
	let markdownUpdateCalls = 0;

	const catalog = options.catalog ?? makeCatalog();
	const agents =
		options.agentService ??
		new FakePluginAgentService(async () => "Default guided hint.");

	const manifest = {
		apiVersion: 1 as const,
		id: "olympiad-studio",
		name: "Olympiad Studio",
		version: "0.1.0",
		minAppVersion: "0.9.0",
		main: "main.js",
		backend: "backend.cjs",
		styles: "styles.css",
	};

	const backendCtx: PluginBackendContext = {
		manifest,
		directory: rootDir,
		dataDirectory: options.dataDirectory,
		signal: backendController.signal,
		cleanup(fn) {
			backendCleanups.push(fn);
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
				throw new Error("readGraphFile not expected");
			},
		},
		inference: {
			async catalog() {
				catalogCalls.push(Date.now());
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
						input: 60,
						output: 20,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 80,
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
			throw new Error("createBackgroundTool not expected");
		},
		registerInstructions() {
			throw new Error("registerInstructions not expected");
		},
		registerTools() {
			throw new Error("registerTools not expected");
		},
		registerQuestionType() {
			throw new Error("registerQuestionType not expected");
		},
		registerProblemType() {
			throw new Error("registerProblemType not expected");
		},
		handle(name, handler) {
			backendHandlers.set(name, handler);
			return () => {
				backendHandlers.delete(name);
			};
		},
		events: {
			on() {
				return () => {};
			},
			emit(topic, data) {
				if (backendController.signal.aborted) return;
				for (const listener of [...notificationListeners]) {
					listener({ pluginId: manifest.id, topic, data });
				}
			},
		},
	};

	const backendDispose = activateBackend(backendCtx, { clock: options.clock });

	function makeHandle<P>(
		kind: string,
		container: HTMLElement,
		initialProps: P,
		signal: AbortSignal,
		render: (props: P) => void,
		cleanup?: () => void,
	): PluginWidgetHandle<P> & { readonly props: P; readonly disposed: boolean } {
		let current = initialProps;
		let disposed = false;
		const record: TrackedHandle = {
			kind,
			container,
			get props() {
				return current;
			},
			get disposed() {
				return disposed;
			},
			dispose() {
				mount.dispose();
			},
		};
		const mount = {
			get props() {
				return current;
			},
			get disposed() {
				return disposed;
			},
			update(next: Partial<P>) {
				if (disposed) return;
				current = { ...current, ...next };
				render(current);
			},
			dispose() {
				if (disposed) return;
				disposed = true;
				cleanup?.();
				container.replaceChildren();
			},
		};
		handles.push(record);
		if (signal.aborted) {
			mount.dispose();
		} else {
			signal.addEventListener("abort", () => mount.dispose(), { once: true });
			render(current);
		}
		return mount;
	}

	function makeFocusableHandle<P>(
		kind: string,
		container: HTMLElement,
		initialProps: P,
		signal: AbortSignal,
		render: (props: P) => void,
		cleanup?: () => void,
	): PluginFocusableWidgetHandle<P> {
		const base = makeHandle(kind, container, initialProps, signal, render, cleanup);
		return {
			update: base.update,
			dispose: base.dispose,
			focus() {},
		};
	}

	const ui = {
		mountButton(container: HTMLElement, props: PluginButtonProps, { signal }: PluginWidgetOptions) {
			const btn = document.createElement("button");
			btn.type = "button";
			container.append(btn);
			let mountRef: { readonly props: PluginButtonProps };
			btn.addEventListener("click", () => {
				if (!btn.disabled) {
					Promise.resolve(mountRef.props.onClick()).catch(() => {});
				}
			});
			mountRef = makeHandle("button", container, props, signal, (p) => {
				btn.replaceChildren();
				btn.disabled = Boolean(p.disabled);
				if (p.title) btn.title = p.title;
				else btn.removeAttribute("title");
				if (p.icon) {
					const iconWrap = document.createElement("span");
					iconWrap.setAttribute("aria-hidden", "true");
					iconWrap.innerHTML = p.icon;
					btn.append(iconWrap);
				}
				if (p.iconOnly) {
					btn.setAttribute("aria-label", p.label);
				} else {
					btn.removeAttribute("aria-label");
					btn.append(document.createTextNode(p.label));
				}
			});
			return mountRef;
		},

		mountBadge(container: HTMLElement, props: PluginBadgeProps, { signal }: PluginWidgetOptions) {
			const span = document.createElement("span");
			span.className = "host-badge";
			container.append(span);
			return makeHandle("badge", container, props, signal, (p) => {
				if (!p.text?.trim()) throw new Error("Badge text must be nonblank");
				span.textContent = p.text;
			});
		},

		mountMarkdown(container: HTMLElement, props: PluginMarkdownProps, { signal }: PluginWidgetOptions) {
			markdownMountCalls += 1;
			const md = document.createElement("div");
			md.className = "host-markdown";
			md.dataset.hostMarkdown = "true";
			container.append(md);
			const base = makeHandle("markdown", container, props, signal, (p) => {
				md.textContent = p.text;
			});
			return {
				...base,
				update(next: Partial<PluginMarkdownProps>) {
					markdownUpdateCalls += 1;
					base.update(next);
				},
			};
		},

		mountSegmentedControl(
			container: HTMLElement,
			props: PluginSelectProps,
			{ signal }: PluginWidgetOptions,
		) {
			const group = document.createElement("div");
			group.setAttribute("role", "radiogroup");
			container.append(group);
			return makeFocusableHandle("segmented", container, props, signal, (p) => {
				group.setAttribute("aria-label", p.label);
				group.replaceChildren();
				for (const option of p.options) {
					const btn = document.createElement("button");
					btn.type = "button";
					btn.setAttribute("role", "radio");
					btn.setAttribute("aria-checked", String(option.value === p.value));
					btn.dataset.segmentValue = option.value;
					btn.disabled = Boolean(p.disabled || option.disabled);
					btn.textContent = option.label;
					btn.addEventListener("click", () => {
						if (!btn.disabled) {
							Promise.resolve(p.onChange(option.value)).catch(() => {});
						}
					});
					group.append(btn);
				}
			});
		},

		mountTree(container: HTMLElement, props: PluginTreeProps, { signal }: PluginWidgetOptions) {
			const treeRoot = document.createElement("div");
			treeRoot.setAttribute("role", "tree");
			container.append(treeRoot);
			return makeHandle("tree", container, props, signal, () => {});
		},

		mountSettingsRows(
			container: HTMLElement,
			props: PluginSettingsSchema,
			{ signal }: PluginWidgetOptions,
		) {
			return makeHandle("settings-rows", container, props, signal, () => {});
		},

		openDialog(props: PluginDialogProps, { signal }: PluginWidgetOptions) {
			const container = document.createElement("section");
			container.setAttribute("role", "dialog");
			container.setAttribute("aria-label", props.title);
			document.body.append(container);

			const scope = new AbortController();
			let disposed = false;
			let contentCleanup: void | (() => void) | Promise<void | (() => void)>;

			const mount = {
				kind: "dialog",
				container,
				props,
				get disposed() {
					return disposed;
				},
				update() {},
				dispose() {
					if (disposed) return;
					disposed = true;
					scope.abort();
					if (typeof contentCleanup === "function") contentCleanup();
					container.remove();
				},
			};
			handles.push(mount);

			if (signal.aborted) {
				mount.dispose();
			} else {
				contentCleanup =
					typeof props.content === "function"
						? props.content(container, scope.signal)
						: (container.append(props.content), undefined);
				signal.addEventListener("abort", () => mount.dispose(), { once: true });
			}
			return mount;
		},

		openMenu(_anchor: HTMLElement, props: PluginMenuProps, { signal }: PluginWidgetOptions) {
			const container = document.createElement("div");
			container.setAttribute("role", "menu");
			document.body.append(container);
			return makeHandle("menu", container, props, signal, () => {}, () => container.remove());
		},
	};

	const frontendCtx = {
		manifest,
		signal: frontendController.signal,
		cleanup(fn: PluginCleanup) {
			frontendCleanups.push(fn);
		},
		registerView(view: PluginView) {
			registeredViews.set(view.id, view);
			return () => {
				registeredViews.delete(view.id);
			};
		},
		registerAction(action: PluginAction) {
			registeredActions.set(action.id, action);
			return () => {
				registeredActions.delete(action.id);
			};
		},
		placeAction(placement: PluginActionPlacement) {
			placedActions.set(placement.id, placement);
			return () => {
				placedActions.delete(placement.id);
			};
		},
		registerSettings() {
			return () => {};
		},
		ui,
		async call<T = unknown>(operation: string, input?: unknown): Promise<T> {
			if (frontendController.signal.aborted) {
				throw new Error("Frontend activation has ended.");
			}
			const record: { operation: string; input: unknown; result?: unknown } = { operation, input };
			calls.push(record);
			if (options.onBeforeCall) {
				await options.onBeforeCall(operation, input);
			}
			const handler = backendHandlers.get(operation);
			if (!handler) {
				throw new Error(`Unknown backend operation: ${operation}`);
			}
			const result = (await handler(input)) as T;
			record.result = result;
			if (options.onAfterCall) await options.onAfterCall(operation);
			return result;
		},
		onNotification(listener: (event: PluginNotification) => void) {
			notificationListeners.add(listener);
			return () => {
				notificationListeners.delete(listener);
			};
		},
		onAppEvent(listener: (event: AppEvent) => void) {
			appEventListeners.add(listener);
			return () => {
				appEventListeners.delete(listener);
			};
		},
		onResync(listener: () => void) {
			resyncListeners.add(listener);
			return () => {
				resyncListeners.delete(listener);
			};
		},
		app: {
			pathname: () => "/plugins/olympiad-studio/studio",
			openSession(id: string) { openedSessions.push(id); },
			openHome() {},
			openView() {},
			openDraft(draft: (typeof drafts)[number]) { drafts.push(draft); },
			openSettings() {},
		},
	} as unknown as PluginFrontendContext;

	const { activate: activateFrontend } = await loadFrontendModule();
	const frontendDispose = activateFrontend(frontendCtx);

	let viewController: AbortController | null = null;
	let viewCleanup: void | PluginCleanup | Promise<void | PluginCleanup>;

	async function mountStudio(): Promise<void> {
		await unmountStudio();
		const view = registeredViews.get("studio");
		assert.ok(view);
		viewController = new AbortController();
		viewCleanup = view.mount(app, viewController.signal);
		await settleUi();
	}

	async function unmountStudio(): Promise<void> {
		if (!viewController) return;
		viewController.abort();
		viewController = null;
		const cleanup = await viewCleanup;
		if (typeof cleanup === "function") await cleanup();
		viewCleanup = undefined;
	}

	async function disposeAll(): Promise<void> {
		await unmountStudio();
		frontendController.abort();
		frontendDispose();
		for (const fn of frontendCleanups.splice(0).reverse()) {
			await fn();
		}
		backendController.abort();
		backendDispose();
		for (const fn of backendCleanups.splice(0).reverse()) {
			await fn();
		}
		app.remove();
		URL.createObjectURL = prevCreateObjectUrl;
	}

	return {
		document,
		app,
		calls,
		drafts,
		openedSessions,
		handles,
		agents,
		catalogCalls,
		visionRequests,
		learningCalls,
		registeredViews,
		registeredActions,
		placedActions,
		notificationListeners,
		resyncListeners,
		appEventListeners,
		get createObjectUrlCalls() {
			return createObjectUrlCalls;
		},
		get markdownMountCalls() {
			return markdownMountCalls;
		},
		get markdownUpdateCalls() {
			return markdownUpdateCalls;
		},
		callBackend<T = unknown>(operation: string, input?: unknown): Promise<T> {
			return frontendCtx.call<T>(operation, input);
		},
		triggerResync() {
			for (const listener of [...resyncListeners]) listener();
		},
		mountStudio,
		unmountStudio,
		disposeAll,
	};
}

function findButton(root: ParentNode, label: string): HTMLButtonElement {
	const button = [...root.querySelectorAll("button")].find(
		(btn) => (btn.getAttribute("aria-label") || btn.textContent?.trim()) === label,
	);
	assert.ok(button, `Expected button labeled "${label}"`);
	return button;
}

function clickButton(root: ParentNode, label: string): void {
	const button = findButton(root, label);
	assert.equal(button.disabled, false, `Button "${label}" should be enabled`);
	button.click();
}

function setFieldValue(
	element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
	value: string,
): void {
	if (element.tagName === "SELECT") {
		const match = [...element.querySelectorAll("option")].find((option) => option.value === value);
		assert.ok(match, `Expected <option value="${value}"> in select "${element.getAttribute("name")}"`);
		match.selected = true;
	} else {
		element.value = value;
	}
	const ctor = element.ownerDocument.defaultView?.Event ?? Event;
	element.dispatchEvent(new ctor(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

function switchSection(app: HTMLElement, section: "syllabus" | "tasks" | "attempt"): void {
	const btn = app.querySelector(`[data-segment-value="${section}"]`) as HTMLButtonElement | null;
	assert.ok(btn, `Expected section switcher button "${section}"`);
	btn.click();
}

function extractAttemptIdFromPrompt(prompt: string): string {
	const match = /"attemptId":\s*"([^"]+)"/.exec(prompt) ?? /attempt "([^"]+)"/.exec(prompt);
	assert.ok(match?.[1], `Could not find attemptId in prompt: ${prompt}`);
	return match[1];
}

function extractTaskIdFromPrompt(prompt: string): string {
	const match = /task "([^"]+)"/.exec(prompt);
	assert.ok(match?.[1], `Could not find taskId in prompt: ${prompt}`);
	return match[1];
}

function assertNoSecretsInDomOrRpc(
	document: Document,
	calls: ReadonlyArray<{ operation: string; input: unknown; result?: unknown }>,
): void {
	const domHtml = document.documentElement.outerHTML;
	const rpcResponsesDump = JSON.stringify(calls.map((entry) => entry.result));
	const nonCreateInputsDump = JSON.stringify(
		calls
			.filter((entry) => entry.operation !== "create-task" && entry.operation !== "update-task")
			.map((entry) => entry.input),
	);
	for (const secret of [SECRET_REF_SOLUTION, SECRET_MARKING_SCHEME, SECRET_PRESOLVE_PROOF]) {
		assert.equal(domHtml.includes(secret), false, `DOM leaked secret ${secret}`);
		assert.equal(rpcResponsesDump.includes(secret), false, `RPC response leaked secret ${secret}`);
		assert.equal(nonCreateInputsDump.includes(secret), false, `RPC input leaked secret ${secret}`);
	}
}

export {
	T0_ISO,
	PNG_RAW,
	PNG_DATA_URI,
	JPEG_RAW,
	JPEG_DATA_URI,
	SECRET_REF_SOLUTION,
	SECRET_MARKING_SCHEME,
	SECRET_PRESOLVE_PROOF,
	buildFrontendBundle,
	FakeClock,
	makeTempDir,
	cleanupDir,
	FakePluginAgentService,
	flush,
	settleUi,
	waitFor,
	createHintsUiHarness,
	clickButton,
	setFieldValue,
	switchSection,
	extractAttemptIdFromPrompt,
	extractTaskIdFromPrompt,
	assertNoSecretsInDomOrRpc,
	findButton,
};
