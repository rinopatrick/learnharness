import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type {
	GraphSnapshot,
	ModelCatalogResponse,
	PluginAction,
	PluginActionPlacement,
	PluginBackendContext,
	PluginBadgeProps,
	PluginButtonProps,
	PluginCleanup,
	PluginDialogProps,
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginMarkdownProps,
	PluginMenuProps,
	PluginModelPickerProps,
	PluginNotification,
	PluginSelectProps,
	PluginSettingsRow,
	PluginSettingsSchema,
	PluginTaskError,
	PluginTaskOutcome,
	PluginTaskSnapshot,
	PluginThinkingPickerProps,
	PluginTreeProps,
	PluginView,
	PluginWidgetHandle,
	PluginWidgetOptions,
	PluginWorkerDefinition,
	PluginWorkerService,
	PluginWorkerStartOptions,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import type { CreateTaskOutput, StartAttemptOutput, StudioState } from "../src/protocol.ts";

type AppEvent = Parameters<Parameters<PluginFrontendContext["onAppEvent"]>[0]>[0];

// Load linkedom via createRequire so strict tsconfig (skipLibCheck: false) skips linkedom's DOM .d.ts files.
const require = createRequire(import.meta.url);
const { parseHTML } = require("linkedom") as {
	parseHTML(html: string): { document: Document };
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const PNG_1X1_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_1X1_DATA_URI = `data:image/png;base64,${PNG_1X1_BASE64}`;
const SECRET_SOLUTION = "SECRET_REFERENCE_SOLUTION_99118822";
const SECRET_SCHEME = "SECRET_MARKING_SCHEME_77336644";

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

function makeTempDir(prefix = "olympiad-studio-taskbank-ui-"): string {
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
}): ModelCatalogResponse {
	const models: ModelCatalogResponse["models"] = [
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
	];
	const providers: ModelCatalogResponse["providers"] = overrides?.providers ?? [
		{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
		{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
		{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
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
	private seq = 0;

	createService(): PluginWorkerService {
		return {
			register: (definition) => {
				this.definitions.set(definition.id, definition);
				return () => {
					this.definitions.delete(definition.id);
				};
			},
			start: (definitionId, options) => {
				if (!this.definitions.has(definitionId)) {
					throw new Error(`Unknown worker definition: ${definitionId}`);
				}
				this.startCalls.push({ definitionId, options: structuredClone(options) });
				for (const existing of this.tasks.values()) {
					if (
						existing.snapshot.definitionId === definitionId &&
						existing.snapshot.requestId === options.requestId
					) {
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
				const settled = this.toOutcome(entry.snapshot);
				if (settled) return Promise.resolve(settled);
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
						message: "Cancelled by user.",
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

	fail(id: string, message: string): void {
		this.settle(id, "failed", undefined, { code: "run_error", message });
	}

	private toOutcome(snapshot: PluginTaskSnapshot): PluginTaskOutcome | null {
		if (snapshot.status === "queued" || snapshot.status === "running") return null;
		if (snapshot.status === "succeeded") {
			return { id: snapshot.id, status: "succeeded", result: snapshot.result };
		}
		return {
			id: snapshot.id,
			status: snapshot.status,
			error: snapshot.error ?? { code: "run_error", message: "Worker failed." },
		};
	}

	private settle(
		id: string,
		status: "succeeded" | "failed" | "cancelled" | "interrupted",
		result?: unknown,
		error?: PluginTaskError,
	): void {
		const entry = this.tasks.get(id);
		if (!entry) return;
		entry.snapshot = {
			...entry.snapshot,
			status,
			updatedAt: new Date().toISOString(),
			...(status === "succeeded" ? { result: structuredClone(result) } : {}),
			...(error ? { error: structuredClone(error) } : {}),
		};
		const outcome = this.toOutcome(entry.snapshot)!;
		for (const listener of [...entry.listeners]) {
			listener(structuredClone(entry.snapshot));
		}
		for (const waiter of entry.waiters.splice(0)) {
			waiter.resolve(outcome);
		}
	}
}

interface FakeFileInput {
	name: string;
	type: string;
	size: number;
	dataUrl?: string;
}

class FakeFileReader {
	result: string | ArrayBuffer | null = null;
	error: Error | null = null;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onabort: (() => void) | null = null;
	private aborted = false;

	abort(): void {
		this.aborted = true;
		this.onabort?.();
	}

	readAsDataURL(file: FakeFileInput): void {
		queueMicrotask(() => {
			if (this.aborted) return;
			if (!file.dataUrl) {
				this.error = new Error("Missing fake dataUrl");
				this.onerror?.();
				return;
			}
			this.result = file.dataUrl;
			this.onload?.();
		});
	}
}

function flush(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

async function settleUi(): Promise<void> {
	await flush();
	await flush();
	await flush();
}

interface TrackedHandle {
	kind: string;
	container: HTMLElement;
	props: unknown;
	disposed: boolean;
	dispose(): void;
}

async function createTaskBankHarness(options: {
	dataDirectory: string;
	catalog?: ModelCatalogResponse | (() => Promise<ModelCatalogResponse>);
	toMarkdown?: (
		file: File,
		opts?: { signal?: AbortSignal },
	) => Promise<{ name: string; markdown: string; notices: string[] }>;
	complete?: (request: { model: { provider: string; id: string }; signal?: AbortSignal }) => Promise<string> | string;
}) {
	const { document } = parseHTML("<html><body></body></html>");
	(globalThis as unknown as { document: Document }).document = document;
	const prevFileReader = (globalThis as unknown as { FileReader?: unknown }).FileReader;
	(globalThis as unknown as { FileReader: unknown }).FileReader = FakeFileReader;

	const prevCreateObjectUrl = URL.createObjectURL;
	let createObjectUrlCalls = 0;
	URL.createObjectURL = (() => {
		createObjectUrlCalls += 1;
		throw new Error("URL.createObjectURL is forbidden by CSP img-src 'self' data:");
	}) as typeof URL.createObjectURL;

	const app = document.createElement("main");
	const settingsRoot = document.createElement("aside");
	document.body.append(app, settingsRoot);

	const workerHub = new FakeWorkerHub();
	const defaultCatalog = makeCatalog();
	const rawCatalog = options.catalog;
	const catalogProvider: () => Promise<ModelCatalogResponse> =
		typeof rawCatalog === "function"
			? rawCatalog
			: async () => rawCatalog ?? defaultCatalog;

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
	let registeredSettingsMount: PluginView["mount"] | null = null;

	const calls: Array<{ operation: string; input: unknown }> = [];
	const handles: TrackedHandle[] = [];
	const toMarkdownCalls: Array<{ name: string; type: string }> = [];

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
			listSessions: () => [],
			getSession: () => null,
			graph: () => makeEmptyGraph(),
			readGraphFile() {
				throw new Error("readGraphFile not expected");
			},
		},
		inference: {
			catalog: catalogProvider,
			stream() {
				throw new Error("Direct inference.stream not expected");
			},
			async complete(request) {
				if (!options.complete) {
					throw new Error("Direct inference.complete not expected");
				}
				const text = await options.complete(request);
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
		agents: {
			register() {
				throw new Error("agents not expected");
			},
			create() {
				throw new Error("agents not expected");
			},
			list: () => [],
			get() {
				throw new Error("agents not expected");
			},
			send() {
				throw new Error("agents not expected");
			},
			answer() {
				throw new Error("agents not expected");
			},
			run() {
				throw new Error("agents not expected");
			},
			abort() {
				throw new Error("agents not expected");
			},
			subscribe() {
				throw new Error("agents not expected");
			},
			dispose: async () => {},
		},
		workers: workerHub.createService(),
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

	const backendDispose = activateBackend(backendCtx);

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
				span.textContent = p.text;
			});
		},

		mountMarkdown(container: HTMLElement, props: PluginMarkdownProps, { signal }: PluginWidgetOptions) {
			const md = document.createElement("div");
			md.className = "host-markdown";
			md.dataset.hostMarkdown = "true";
			container.append(md);
			return makeHandle("markdown", container, props, signal, (p) => {
				md.textContent = p.text;
			});
		},

		mountModelPicker(
			container: HTMLElement,
			props: PluginModelPickerProps,
			{ signal }: PluginWidgetOptions,
		) {
			const div = document.createElement("div");
			div.dataset.hostModelPicker = "true";
			container.append(div);
			return makeHandle("model-picker", container, props, signal, (p) => {
				div.textContent = p.value ? `${p.value.provider}/${p.value.id}` : "(none)";
			});
		},

		mountThinkingPicker(
			container: HTMLElement,
			props: PluginThinkingPickerProps,
			{ signal }: PluginWidgetOptions,
		) {
			const div = document.createElement("div");
			div.dataset.hostThinkingPicker = "true";
			container.append(div);
			return makeHandle("thinking-picker", container, props, signal, (p) => {
				div.textContent = p.value ?? "(default)";
			});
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
			return makeHandle("settings-rows", container, props, signal, (p) => {
				container.replaceChildren();
				for (const row of p.rows) {
					const rowEl = document.createElement("div");
					rowEl.dataset.settingsRow = row.key;
					rowEl.textContent = `${row.label}: ${String(row.value)}`;
					container.append(rowEl);
				}
			});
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
		registerSettings(mount: PluginView["mount"]) {
			registeredSettingsMount = mount;
			return () => {
				if (registeredSettingsMount === mount) registeredSettingsMount = null;
			};
		},
		ui,
		documents: {
			async toMarkdown(file: File, opts?: { signal?: AbortSignal }) {
				toMarkdownCalls.push({ name: file.name, type: file.type });
				if (options.toMarkdown) {
					return options.toMarkdown(file, opts);
				}
				return {
					name: file.name,
					markdown: `# Converted ${file.name}\n\nProblem text from ${file.name}.`,
					notices: [`Converted ${file.name} via documents.toMarkdown`],
				};
			},
		},
		async call<T = unknown>(operation: string, input?: unknown): Promise<T> {
			if (frontendController.signal.aborted) {
				throw new Error("Frontend activation has ended.");
			}
			calls.push({ operation, input });
			const handler = backendHandlers.get(operation);
			if (!handler) {
				throw new Error(`Unknown backend operation: ${operation}`);
			}
			return (await handler(input)) as T;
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
			openSession() {},
			openHome() {},
			openView() {},
			openDraft() {},
			openSettings() {},
		},
	} as unknown as PluginFrontendContext;

	const { activate: activateFrontend } = await loadFrontendModule();
	const frontendDispose = activateFrontend(frontendCtx);

	let viewController: AbortController | null = null;
	let viewCleanup: void | PluginCleanup | Promise<void | PluginCleanup>;
	let settingsController: AbortController | null = null;
	let settingsCleanup: void | PluginCleanup | Promise<void | PluginCleanup>;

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

	async function mountSettings(): Promise<void> {
		await unmountSettings();
		assert.ok(registeredSettingsMount);
		settingsController = new AbortController();
		settingsCleanup = registeredSettingsMount(settingsRoot, settingsController.signal);
		await settleUi();
	}

	async function unmountSettings(): Promise<void> {
		if (!settingsController) return;
		settingsController.abort();
		settingsController = null;
		const cleanup = await settingsCleanup;
		if (typeof cleanup === "function") await cleanup();
		settingsCleanup = undefined;
	}

	async function disposeAll(): Promise<void> {
		await unmountStudio();
		await unmountSettings();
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
		settingsRoot.remove();
		URL.createObjectURL = prevCreateObjectUrl;
		(globalThis as unknown as { FileReader?: unknown }).FileReader = prevFileReader;
	}

	return {
		document,
		app,
		settingsRoot,
		workerHub,
		calls,
		handles,
		toMarkdownCalls,
		get createObjectUrlCalls() {
			return createObjectUrlCalls;
		},
		callBackend<T = unknown>(operation: string, input?: unknown): Promise<T> {
			return frontendCtx.call<T>(operation, input);
		},
		emitAppEvent(event: { type: AppEvent["type"] }) {
			for (const listener of [...appEventListeners]) listener(event as AppEvent);
		},
		triggerResync() {
			for (const listener of [...resyncListeners]) listener();
		},
		mountStudio,
		unmountStudio,
		mountSettings,
		unmountSettings,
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

function attachFakeFile(input: HTMLInputElement, file: FakeFileInput): void {
	Object.defineProperty(input, "files", {
		value: [file],
		configurable: true,
	});
	const ctor = input.ownerDocument.defaultView?.Event ?? Event;
	input.dispatchEvent(new ctor("change", { bubbles: true }));
}

async function waitForWarmupDialog(document: Document, timeoutMs = 5_000): Promise<HTMLElement> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const dialog = [...document.querySelectorAll("[role=dialog]")].find((entry) =>
			entry.querySelector('select[name="warmupTier"]'),
		) as HTMLElement | undefined;
		if (dialog) return dialog;
		await settleUi();
	}
	throw new Error("Timed out waiting for Generate Warm-up Task dialog");
}

function switchToTaskBank(app: HTMLElement): void {
	const btn = app.querySelector('[data-segment-value="tasks"]') as HTMLButtonElement | null;
	assert.ok(btn, "Expected Task Bank section switcher button");
	btn.click();
}

function findRoleToggleRow(
	handles: TrackedHandle[],
	key: string,
): Extract<PluginSettingsRow, { type: "toggle" }> {
	for (const h of handles) {
		if (h.kind !== "settings-rows" || h.disposed) continue;
		const rows = (h.props as PluginSettingsSchema).rows;
		const match = rows.find((row) => row.key === key);
		if (match) {
			assert.equal(match.type, "toggle", `Expected toggle row for "${key}"`);
			return match;
		}
	}
	assert.fail(`Expected active settings row "${key}"`);
}

function findPickerHandle<P>(
	handles: TrackedHandle[],
	kind: "model-picker" | "thinking-picker",
	role: "coach" | "parser" | "vision",
): { props: P } {
	const match = handles.find((h) => {
		if (h.kind !== kind || h.disposed) return false;
		const roleCard = h.container.closest(`[data-os-role="${role}"]`);
		return roleCard !== null;
	});
	assert.ok(match, `Expected active ${kind} handle for role "${role}"`);
	return match as unknown as { props: P };
}

describe("Olympiad Studio Task Bank, Import, AI Parser Draft, Spoiler Lock & Model Routing UI", () => {
	test("emitted browser bundle contains zero createObjectURL or blob: references", () => {
		const bundle = buildFrontendBundle();
		assert.equal(bundle.includes("createObjectURL"), false, "bundle must never call createObjectURL");
		assert.equal(bundle.includes("blob:"), false, "bundle must never emit blob: URLs");
	});

	test("imports PDF via documents.toMarkdown, rejects SVG diagrams, previews CSP-safe PNG data URLs, and saves IOI/IAIO workspace paths", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({
			dataDirectory: dataDir,
			toMarkdown: async (file) => ({
				name: file.name,
				markdown: "# Nile Bridges\n\nGiven $N$ artifacts, minimize total ferry cost.",
				notices: ["Extracted 2 pages from PDF <script>alert(1)</script> (no OCR)."],
			}),
		});
		try {
			await h.mountStudio();

			clickButton(h.app, "Import task");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]")!;
			assert.ok(dialog);

			setFieldValue(dialog.querySelector('select[name="preferredTrackId"]') as HTMLSelectElement, "IOI");
			const ioiInput = dialog.querySelector('input[name="ioiTestdataPath"]') as HTMLInputElement | null;
			assert.ok(ioiInput, "IOI track must expose local testdata path input");
			assert.equal(dialog.querySelector('input[name="iaioWorkspacePath"]'), null);
			setFieldValue(ioiInput, "/work/ioi-2024/nile/testdata");

			const statementFile = dialog.querySelector('input[name="statementFile"]') as HTMLInputElement;
			attachFakeFile(statementFile, {
				name: "ioi-2024-nile.pdf",
				type: "application/pdf",
				size: 4096,
			});
			await settleUi();

			assert.equal(h.toMarkdownCalls.length, 1);
			assert.equal(statementFile.value, "", "file input must reset after upload");
			const rawStatement = dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement;
			assert.ok(rawStatement.value.includes("Nile Bridges"));
			assert.equal(dialog.querySelector("script"), null, "notices must render as plain text");
			assert.ok(dialog.textContent?.includes("Extracted 2 pages from PDF <script>alert(1)</script>"));

			const diagramInput = dialog.querySelector('input[name="diagramFile"]') as HTMLInputElement;
			attachFakeFile(diagramInput, {
				name: "bad.svg",
				type: "image/svg+xml",
				size: 120,
				dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			});
			await settleUi();
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /Unsupported diagram type/i);
			assert.equal(dialog.querySelectorAll("img").length, 0);

			attachFakeFile(diagramInput, {
				name: "bridge-diagram.png",
				type: "image/png",
				size: 96,
				dataUrl: PNG_1X1_DATA_URI,
			});
			await settleUi();
			assert.equal(h.createObjectUrlCalls, 0);
			const previewImg = dialog.querySelector("img.os-diagram-thumb") as HTMLImageElement | null;
			assert.ok(previewImg);
			assert.equal(previewImg.src, PNG_1X1_DATA_URI);
			assert.equal(h.document.documentElement.outerHTML.includes("blob:"), false);

			const captionInput = dialog.querySelector('input[name="diagramCaption"]') as HTMLInputElement;
			setFieldValue(captionInput, "Ferry pairing diagram");

			clickButton(dialog, "Review manually");
			await settleUi();

			assert.equal((dialog.querySelector('input[name="title"]') as HTMLInputElement).value, "Nile Bridges");
			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T4");
			setFieldValue(dialog.querySelector('input[name="sourceCitation"]') as HTMLInputElement, "IOI 2024 Day 1");

			const previewMarkdown = dialog.querySelector(".os-markdown-preview [data-host-markdown]");
			assert.ok(previewMarkdown?.textContent?.includes("Nile Bridges"));

			clickButton(dialog, "Add sub-part");
			await settleUi();
			setFieldValue(dialog.querySelector('input[name="subpartLabel"]') as HTMLInputElement, "Subtask 1");
			setFieldValue(dialog.querySelector('input[name="subpartMaxPoints"]') as HTMLInputElement, "17");
			setFieldValue(
				dialog.querySelector('textarea[name="subpartPrompt"]') as HTMLTextAreaElement,
				"Solve when all weights are equal.",
			);

			const ioiCheckbox = dialog.querySelector('input[name="syllabusNodeId"]') as HTMLInputElement;
			assert.ok(ioiCheckbox);
			ioiCheckbox.checked = true;
			const CheckboxEvent = ioiCheckbox.ownerDocument.defaultView?.Event ?? Event;
			ioiCheckbox.dispatchEvent(new CheckboxEvent("change", { bubbles: true }));

			clickButton(dialog, "Save to Task Bank");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);

			const detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Nile Bridges"));
			assert.ok(detail.textContent?.includes("IOI 2024 Day 1"));
			assert.ok(detail.textContent?.includes("Subtask 1"));
			assert.ok(detail.textContent?.includes("/work/ioi-2024/nile/testdata"));
			const detailImg = detail.querySelector("img.os-diagram-img") as HTMLImageElement | null;
			assert.ok(detailImg);
			assert.equal(detailImg.src, PNG_1X1_DATA_URI);
			assert.equal(h.document.documentElement.outerHTML.includes("blob:"), false);
			assert.equal(h.createObjectUrlCalls, 0);

			clickButton(h.app, "Import task");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(dialog.querySelector('select[name="preferredTrackId"]') as HTMLSelectElement, "IAIO");
			const iaioInput = dialog.querySelector('input[name="iaioWorkspacePath"]') as HTMLInputElement | null;
			assert.ok(iaioInput, "IAIO track must expose local workspace path input");
			setFieldValue(iaioInput, "/work/iaio-2025/sparse-attn");
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"# Sparse Attention Lab\n\nDerive the gradient and validate on local benchmark.",
			);
			clickButton(dialog, "Review manually");
			await settleUi();
			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T3");
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			assert.ok(h.app.querySelector(".os-task-detail")?.textContent?.includes("/work/iaio-2025/sparse-attn"));
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("runs async AI Parser Draft with concealed solution/scheme files, cancel & retry, spoiler-free confirmation, and parser model override", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({
			dataDirectory: dataDir,
			toMarkdown: async (file) => {
				if (file.name.includes("solution")) {
					return { name: file.name, markdown: SECRET_SOLUTION, notices: [] };
				}
				return { name: file.name, markdown: SECRET_SCHEME, notices: [] };
			},
		});
		try {
			await h.mountStudio();

			clickButton(h.app, "Import task");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]")!;

			setFieldValue(dialog.querySelector('select[name="preferredTrackId"]') as HTMLSelectElement, "IPhO");
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"A cylinder rolls without slipping down an inclined plane. Part A.1: find acceleration. Part A.2: find friction.",
			);

			attachFakeFile(dialog.querySelector('input[name="referenceSolutionFile"]') as HTMLInputElement, {
				name: "ipho-solution.pdf",
				type: "application/pdf",
				size: 1024,
			});
			await settleUi();

			assert.ok(
				dialog.textContent?.includes("Attached: ipho-solution.pdf (concealed behind Spoiler Lock)"),
			);
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);

			setFieldValue(
				dialog.querySelector('textarea[name="markingScheme"]') as HTMLTextAreaElement,
				SECRET_SCHEME,
			);

			clickButton(dialog, "Parse with AI Draft");
			await settleUi();

			assert.equal(h.workerHub.startCalls.length, 1);
			const firstCall = h.workerHub.startCalls[0]!;
			assert.deepEqual(firstCall.options.model, { provider: "openai", id: "gpt-4.1-mini" });
			assert.equal(JSON.stringify(firstCall.options).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(firstCall.options).includes(SECRET_SCHEME), false);

			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);
			assert.match(dialog.querySelector("[role=status]")?.textContent ?? "", /queued/i);

			const firstWorkerId = [...h.workerHub.tasks.keys()][0]!;
			h.workerHub.markRunning(firstWorkerId);
			await settleUi();
			assert.match(dialog.querySelector("[role=status]")?.textContent ?? "", /running/i);

			clickButton(dialog, "Cancel parsing");
			await settleUi();
			assert.deepEqual(h.workerHub.cancelledIds, [firstWorkerId]);
			assert.ok(dialog.querySelector("[role=alert]")?.textContent?.trim());

			clickButton(dialog, "Retry parsing");
			await settleUi();
			assert.equal(h.workerHub.startCalls.length, 2);
			assert.notEqual(
				h.workerHub.startCalls[0]!.options.requestId,
				h.workerHub.startCalls[1]!.options.requestId,
			);

			const secondWorkerId = [...h.workerHub.tasks.keys()][1]!;
			await h.workerHub.succeed(secondWorkerId, {
				title: "Rolling Cylinder on Incline",
				statement: "A uniform solid cylinder of mass $m$ and radius $R$ rolls without slipping.",
				suggestedTrackId: "IPhO",
				suggestedTier: "T3",
				syllabusNodeIds: ["ipho-mech-rot"],
				subparts: [
					{ id: "part-a1", label: "A.1", prompt: "Find linear acceleration $a$.", maxPoints: 4 },
					{ id: "part-a2", label: "A.2", prompt: "Find minimum static friction coefficient.", maxPoints: 6 },
				],
				suggestedSourceCitation: "IPhO 2021 Mechanics",
				warnings: ["Verify symbol R matches figure caption."],
			});
			await settleUi();

			assert.equal((dialog.querySelector('input[name="title"]') as HTMLInputElement).value, "Rolling Cylinder on Incline");
			assert.ok(dialog.textContent?.includes("Official"));
			assert.ok(dialog.textContent?.includes("hidden during confirmation"));
			assert.ok(dialog.textContent?.includes("Verify symbol R matches figure caption."));
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);

			const rigidCheckbox = dialog.querySelector(
				'input[name="syllabusNodeId"][value="ipho-mech-rot"]',
			) as HTMLInputElement | null;
			assert.equal(rigidCheckbox?.checked, true);

			clickButton(dialog, "Save to Task Bank");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);

			const detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Rolling Cylinder on Incline"));
			assert.ok(detail.textContent?.includes("Official"));
			assert.ok(detail.textContent?.includes("Spoiler locked"));
			assert.ok(detail.textContent?.includes("A.1"));
			assert.ok(detail.textContent?.includes("A.2"));
			assert.equal(h.document.documentElement.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(h.document.documentElement.outerHTML.includes(SECRET_SCHEME), false);

			const state = await h.callBackend<StudioState>("get-state");
			assert.equal(JSON.stringify(state).includes(SECRET_SOLUTION), false);
			assert.equal(JSON.stringify(state).includes(SECRET_SCHEME), false);

			await h.mountSettings();
			const parserFollow = findRoleToggleRow(h.handles, "modelOverrides.parser.follow");
			await parserFollow.onChange(false);
			await settleUi();
			const parserPicker = findPickerHandle<PluginModelPickerProps>(h.handles, "model-picker", "parser");
			await parserPicker.props.onChange({ provider: "anthropic", id: "claude-opus-4-6" });
			await settleUi();

			clickButton(h.app, "Import task");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"Prove that $a^2+b^2+c^2 \\ge ab+bc+ca$.",
			);
			attachFakeFile(dialog.querySelector('input[name="markingSchemeFile"]') as HTMLInputElement, {
				name: "scheme.md",
				type: "text/markdown",
				size: 64,
			});
			await settleUi();
			clickButton(dialog, "Parse with AI Draft");
			await settleUi();

			assert.equal(h.workerHub.startCalls.length, 3);
			assert.deepEqual(h.workerHub.startCalls[2]!.options.model, {
				provider: "anthropic",
				id: "claude-opus-4-6",
			});

			const thirdWorkerId = [...h.workerHub.tasks.keys()][2]!;
			h.workerHub.fail(thirdWorkerId, "Upstream parser timeout");
			await settleUi();

			clickButton(dialog, "Edit manually instead");
			await settleUi();
			assert.ok(dialog.textContent?.includes("hidden during confirmation"));
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);
			setFieldValue(dialog.querySelector('input[name="title"]') as HTMLInputElement, "Manual Fallback After Parser Error");
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			const fallbackDetail = h.app.querySelector(".os-task-detail")!;
			assert.ok(fallbackDetail.textContent?.includes("Manual Fallback After Parser Error"));
			assert.ok(fallbackDetail.textContent?.includes("Official"));
			assert.ok(fallbackDetail.textContent?.includes("Spoiler locked"));
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("marks tasks imported without official solutions as Ungrounded (AI-derived) and enforces T1-T2 vs T3-T5 split provenance without losing edits", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();

			clickButton(h.app, "Import task");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"# No Official Solution Task\n\nFind all primes $p$ such that $p^2 + 2$ is prime.",
			);
			clickButton(dialog, "Review manually");
			await settleUi();

			assert.ok(dialog.textContent?.includes("Ungrounded (AI-derived)"));
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			const detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("No Official Solution Task"));
			assert.ok(detail.textContent?.includes("Ungrounded (AI-derived)"));

			clickButton(h.app, "Import task");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(dialog.querySelector('select[name="sourceKind"]') as HTMLSelectElement, "general_textbook");
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"# Textbook Cauchy Exercise\n\nShow $\\sum x_i^2 \\ge \\frac{1}{n}(\\sum x_i)^2$.",
			);
			clickButton(dialog, "Review manually");
			await settleUi();

			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T3");
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			assert.ok(h.document.querySelector("[role=dialog]"), "rejected save must keep dialog open");
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /T3.*curated_external/i);
			assert.equal(
				(dialog.querySelector('input[name="title"]') as HTMLInputElement).value,
				"Textbook Cauchy Exercise",
				"form state must be preserved on provenance error",
			);

			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T2");
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			assert.equal(h.document.querySelector("[role=dialog]"), null);
			assert.ok(h.app.querySelector(".os-task-detail")?.textContent?.includes("Textbook Cauchy Exercise"));
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("browses, searches without leaking spoilers, filters across all 5 axes including syllabus subtrees, and resets filters", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			let state = await h.callBackend<StudioState>("get-state");

			const createTask = async (payload: Record<string, unknown>): Promise<CreateTaskOutput> => {
				const out = await h.callBackend<CreateTaskOutput>("create-task", {
					...payload,
					expectedRevision: state.revisions.tasks,
				});
				state = out.state;
				return out;
			};

			const tUntried = await createTask({
				trackId: "IMO",
				tier: "T3",
				title: "Polynomial Vieta Root Sum",
				statement: "Find all cubic polynomials with integer roots.",
				syllabusNodeIds: ["imo-alg-poly"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				sourceCitation: "IMO Shortlist A1",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
			});
			const tInProgress = await createTask({
				trackId: "IPhO",
				tier: "T4",
				title: "Capacitor Dielectric Slab",
				statement: "Calculate electrostatic energy change.",
				syllabusNodeIds: ["ipho-em-stat"],
				sourceKind: "curated_external",
				originFormat: "pdf",
			});
			const tBlindSolo = await createTask({
				trackId: "IOI",
				tier: "T5",
				title: "Dynamic Tree Queries",
				statement: "Answer heavy-light path queries online.",
				syllabusNodeIds: ["ioi-ds-tree"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { markingScheme: "Subtasks 1-5" },
			});
			const tHints = await createTask({
				trackId: "IAIO",
				tier: "T1",
				title: "Gradient Descent Step Bound",
				statement: "Show quadratic convergence for L-smooth functions.",
				syllabusNodeIds: ["iaio-math-opt"],
				sourceKind: "general_textbook",
				originFormat: "manual",
			});
			const tReAttempt = await createTask({
				trackId: "IMO",
				tier: "T2",
				title: "AI Warmup Inequality",
				statement: "Prove an elementary symmetric inequality.",
				syllabusNodeIds: ["imo-alg-ineq"],
				sourceKind: "ai_generated",
				originFormat: "ai_generated",
			});

			const startAndMaybeComplete = async (
				taskId: string,
				completion?: { outcome: "solved" | "partial" | "abandoned"; hintsUsed?: number },
			): Promise<void> => {
				const started = await h.callBackend<StartAttemptOutput>("start-attempt", {
					taskId,
					expectedRevision: state.revisions.attempts,
				});
				state = started.state;
				if (completion) {
					const done = await h.callBackend<{ state: StudioState }>("complete-attempt", {
						attemptId: started.attempt.id,
						outcome: completion.outcome,
						...(completion.hintsUsed !== undefined ? { hintsUsed: completion.hintsUsed } : {}),
						expectedRevision: state.revisions.attempts,
					});
					state = done.state;
				}
			};

			await startAndMaybeComplete(tInProgress.task.id);
			await startAndMaybeComplete(tBlindSolo.task.id, { outcome: "solved", hintsUsed: 0 });
			await startAndMaybeComplete(tHints.task.id, { outcome: "solved", hintsUsed: 2 });
			await startAndMaybeComplete(tReAttempt.task.id, { outcome: "partial", hintsUsed: 0 });

			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();

			const visibleIds = (): string[] =>
				[...h.app.querySelectorAll<HTMLButtonElement>(".os-task-row")].map(
					(btn) => btn.dataset.osTaskId ?? "",
				);

			assert.equal(visibleIds().length, 5);

			const searchInput = h.app.querySelector('input[name="searchTasks"]') as HTMLInputElement;
			const trackSelect = h.app.querySelector('select[name="filterTrack"]') as HTMLSelectElement;
			const tierSelect = h.app.querySelector('select[name="filterTier"]') as HTMLSelectElement;
			const syllabusSelect = h.app.querySelector('select[name="filterSyllabusNode"]') as HTMLSelectElement;
			const provenanceSelect = h.app.querySelector('select[name="filterProvenance"]') as HTMLSelectElement;
			const statusSelect = h.app.querySelector('select[name="filterStatus"]') as HTMLSelectElement;

			setFieldValue(searchInput, SECRET_SOLUTION);
			await settleUi();
			assert.deepEqual(visibleIds(), [], "search must never match concealed spoiler text");

			setFieldValue(searchInput, "Shortlist A1");
			await settleUi();
			assert.deepEqual(visibleIds(), [tUntried.task.id]);

			clickButton(h.app, "Reset filters");
			await settleUi();
			assert.equal(visibleIds().length, 5);

			setFieldValue(trackSelect, "IMO");
			await settleUi();
			assert.deepEqual(visibleIds(), [tUntried.task.id, tReAttempt.task.id]);

			setFieldValue(syllabusSelect, "imo-alg");
			await settleUi();
			assert.deepEqual(visibleIds(), [tUntried.task.id, tReAttempt.task.id]);

			setFieldValue(tierSelect, "T3");
			await settleUi();
			assert.deepEqual(visibleIds(), [tUntried.task.id]);

			clickButton(h.app, "Reset filters");
			await settleUi();

			setFieldValue(provenanceSelect, "official");
			await settleUi();
			assert.deepEqual(visibleIds(), [tUntried.task.id, tBlindSolo.task.id]);

			setFieldValue(provenanceSelect, "ungrounded");
			await settleUi();
			assert.deepEqual(visibleIds(), [tInProgress.task.id, tHints.task.id]);

			setFieldValue(provenanceSelect, "ai_generated");
			await settleUi();
			assert.deepEqual(visibleIds(), [tReAttempt.task.id]);

			clickButton(h.app, "Reset filters");
			await settleUi();

			const statusExpectations: Array<[string, string]> = [
				["untried", tUntried.task.id],
				["in_progress", tInProgress.task.id],
				["blind_solo_solved", tBlindSolo.task.id],
				["solved_with_hints", tHints.task.id],
				["needs_re_attempt", tReAttempt.task.id],
			];
			for (const [status, expectedId] of statusExpectations) {
				setFieldValue(statusSelect, status);
				await settleUi();
				assert.deepEqual(visibleIds(), [expectedId], `status filter "${status}"`);
			}

			clickButton(h.app, "Reset filters");
			await settleUi();
			assert.equal(visibleIds().length, 5);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("enforces strict two-step Spoiler Lock UI, persists permanent solution-viewed across restart, and forces re_attempt_after_solution", async () => {
		const dataDir = makeTempDir();
		let taskId = "";

		const first = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			const created = await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "Functional Equation Spoiler Test",
				statement: "Find all functions $f: \\mathbb{R} \\to \\mathbb{R}$ satisfying $f(x+f(y))=y+f(x)$.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: initial.revisions.tasks,
			});
			taskId = created.task.id;

			await first.mountStudio();
			switchToTaskBank(first.app);
			await settleUi();

			assert.equal(first.document.documentElement.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(first.document.documentElement.outerHTML.includes(SECRET_SCHEME), false);

			const tasksDiskBefore = fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8");
			const callsBeforeStep1 = first.calls.length;

			clickButton(first.app, "Unlock solution & marking scheme...");
			await settleUi();
			let dialog = first.document.querySelector("[role=dialog]")!;
			assert.ok(dialog.textContent?.includes("Step 1 of 2"));
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			clickButton(dialog, "Cancel");
			await settleUi();

			assert.equal(first.document.querySelector("[role=dialog]"), null);
			assert.equal(first.calls.length, callsBeforeStep1, "Step 1 cancel must make zero backend calls");
			assert.equal(fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8"), tasksDiskBefore);

			clickButton(first.app, "Unlock solution & marking scheme...");
			await settleUi();
			dialog = first.document.querySelector("[role=dialog]")!;
			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			assert.ok(dialog.textContent?.includes("Step 2 of 2"));
			assert.ok(dialog.textContent?.includes("re-attempt (after solution)"));
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);

			clickButton(dialog, "Back");
			await settleUi();
			assert.ok(dialog.textContent?.includes("Step 1 of 2"));

			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			clickButton(dialog, "Cancel");
			await settleUi();

			assert.equal(first.document.querySelector("[role=dialog]"), null);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "tasks.json"), "utf8"),
				tasksDiskBefore,
				"Step 2 cancel must not modify tasks.json",
			);
			assert.equal(first.document.documentElement.outerHTML.includes(SECRET_SOLUTION), false);

			clickButton(first.app, "Unlock solution & marking scheme...");
			await settleUi();
			dialog = first.document.querySelector("[role=dialog]")!;
			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			clickButton(dialog, "Reveal solution permanently");
			await settleUi();

			assert.equal(first.document.querySelector("[role=dialog]"), null);
			const detail = first.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Solution viewed"));
			assert.ok(detail.textContent?.includes("re-attempt (after solution)"));
			const markdownNodes = [...detail.querySelectorAll("[data-host-markdown]")];
			assert.ok(markdownNodes.some((node) => node.textContent?.includes(SECRET_SOLUTION)));
			assert.ok(markdownNodes.some((node) => node.textContent?.includes(SECRET_SCHEME)));
		} finally {
			await first.disposeAll();
		}

		const second = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await second.mountStudio();
			switchToTaskBank(second.app);
			await settleUi();

			const detail = second.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Solution viewed"));
			assert.ok(detail.textContent?.includes("re-attempt (after solution)"));
			assert.ok(detail.textContent?.includes(SECRET_SOLUTION));
			assert.ok(detail.textContent?.includes(SECRET_SCHEME));

			const state = await second.callBackend<StudioState>("get-state");
			const attemptOut = await second.callBackend<StartAttemptOutput>("start-attempt", {
				taskId,
				expectedRevision: state.revisions.attempts,
			});
			assert.equal(attemptOut.attempt.provenance, "re_attempt_after_solution");
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("manages per-role model overrides in Settings, persists across restart, rejects non-vision overrides, and degrades cleanly without catalog", async () => {
		const dataDir = makeTempDir();
		const hostCatalog = makeCatalog();
		const catalogSnapshotBefore = JSON.stringify(hostCatalog);

		const first = await createTaskBankHarness({ dataDirectory: dataDir, catalog: hostCatalog });
		try {
			await first.mountSettings();

			const coachFollow = findRoleToggleRow(first.handles, "modelOverrides.coach.follow");
			const parserFollow = findRoleToggleRow(first.handles, "modelOverrides.parser.follow");
			const visionFollow = findRoleToggleRow(first.handles, "modelOverrides.vision.follow");
			assert.equal(coachFollow.value, true);
			assert.equal(parserFollow.value, true);
			assert.equal(visionFollow.value, true);

			assert.ok(first.settingsRoot.textContent?.includes("anthropic/claude-opus-4-6"));
			assert.ok(first.settingsRoot.textContent?.includes("openai/gpt-4.1-mini"));
			assert.ok(first.settingsRoot.textContent?.includes("google/gemini-2.5-flash"));

			await parserFollow.onChange(false);
			await settleUi();

			const parserModelPicker = findPickerHandle<PluginModelPickerProps>(
				first.handles,
				"model-picker",
				"parser",
			);
			await parserModelPicker.props.onChange({ provider: "anthropic", id: "claude-opus-4-6" });
			await settleUi();

			const parserThinkingPicker = findPickerHandle<PluginThinkingPickerProps>(
				first.handles,
				"thinking-picker",
				"parser",
			);
			await parserThinkingPicker.props.onChange("medium");
			await settleUi();

			const visionCardToggle = findRoleToggleRow(first.handles, "modelOverrides.vision.follow");
			await visionCardToggle.onChange(false);
			await settleUi();

			const settingsBeforeBadVision = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
			const visionPicker = findPickerHandle<PluginModelPickerProps>(
				first.handles,
				"model-picker",
				"vision",
			);
			await assert.rejects(async () => {
				await visionPicker.props.onChange({ provider: "openai", id: "gpt-4.1-mini" });
			});
			await settleUi();

			assert.match(first.settingsRoot.querySelector("[role=alert]")?.textContent ?? "", /image input/i);
			assert.equal(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"), settingsBeforeBadVision);
			assert.equal(JSON.stringify(hostCatalog), catalogSnapshotBefore);

			const visionResetToggle = findRoleToggleRow(first.handles, "modelOverrides.vision.follow");
			await visionResetToggle.onChange(true);
			await settleUi();
		} finally {
			await first.disposeAll();
		}

		const second = await createTaskBankHarness({ dataDirectory: dataDir, catalog: hostCatalog });
		try {
			await second.mountSettings();
			const parserFollow = findRoleToggleRow(second.handles, "modelOverrides.parser.follow");
			assert.equal(parserFollow.value, false, "parser override must persist across restart");
			const parserPicker = findPickerHandle<PluginModelPickerProps>(
				second.handles,
				"model-picker",
				"parser",
			);
			assert.deepEqual(parserPicker.props.value, { provider: "anthropic", id: "claude-opus-4-6" });
			const parserThinking = findPickerHandle<PluginThinkingPickerProps>(
				second.handles,
				"thinking-picker",
				"parser",
			);
			assert.equal(parserThinking.props.value, "medium");

			await parserFollow.onChange(true);
			await settleUi();

			assert.equal(findRoleToggleRow(second.handles, "modelOverrides.parser.follow").value, true);
			assert.equal(
				second.handles.some((h) => h.kind === "model-picker" && !h.disposed),
				false,
				"reverting to host slot must dispose override pickers",
			);
		} finally {
			await second.disposeAll();
		}

		const offline = await createTaskBankHarness({
			dataDirectory: dataDir,
			catalog: async () => {
				throw new Error("Catalog unavailable");
			},
		});
		try {
			await offline.mountSettings();
			assert.equal(
				offline.settingsRoot.querySelector("[role=alert]")?.textContent?.trim(),
				"",
				"catalog failure must not populate Settings role=alert",
			);
			assert.ok(
				offline.settingsRoot.querySelector(".os-model-routing-note")?.textContent?.includes("unavailable"),
			);
		} finally {
			await offline.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("disposes all widgets including markdown blocks, dialogs, and model/thinking pickers cleanly on disable", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Disposal Check Task",
				statement: "Let $n \\ge 1$ be an integer.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();

			clickButton(h.app, "Import task");
			await settleUi();

			await h.mountSettings();
			const coachFollow = findRoleToggleRow(h.handles, "modelOverrides.coach.follow");
			await coachFollow.onChange(false);
			await settleUi();

			assert.ok(h.handles.some((item) => item.kind === "markdown" && !item.disposed));
			assert.ok(h.handles.some((item) => item.kind === "dialog" && !item.disposed));
			assert.ok(h.handles.some((item) => item.kind === "model-picker" && !item.disposed));
			assert.ok(h.handles.some((item) => item.kind === "thinking-picker" && !item.disposed));

			await h.disposeAll();

			assert.equal(
				h.handles.every((item) => item.disposed),
				true,
				"every mounted handle must be disposed on disable",
			);
			assert.equal(fs.existsSync(path.join(dataDir, "tasks.json")), true);
			assert.equal(fs.existsSync(path.join(dataDir, "settings.json")), true);
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("resumes or discards pending AI Parser Drafts from Task Bank banner, scrubs spoilerVault from drafts.json, and hides Track switcher in Task Bank", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();

			const trackSwitcherSlot = h.app.querySelector(".os-track-switcher") as HTMLElement;
			assert.equal(trackSwitcherSlot.hidden, false);
			switchToTaskBank(h.app);
			await settleUi();
			assert.equal(trackSwitcherSlot.hidden, true);

			clickButton(h.app, "Import task");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"Find all real solutions to $x^3 + y^3 = 1$.",
			);
			setFieldValue(
				dialog.querySelector('textarea[name="referenceSolution"]') as HTMLTextAreaElement,
				SECRET_SOLUTION,
			);
			clickButton(dialog, "Parse with AI Draft");
			await settleUi();

			const worker1Id = [...h.workerHub.tasks.keys()][0]!;
			clickButton(dialog, "Cancel");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);

			const banner = h.app.querySelector(".os-pending-drafts") as HTMLElement;
			assert.equal(banner.hidden, false);
			assert.ok(banner.textContent?.includes("Pending AI Parser Drafts"));
			assert.ok(banner.textContent?.includes("Spoiler concealed"));
			assert.equal(banner.outerHTML.includes(SECRET_SOLUTION), false);
			findButton(banner, "View status");

			await h.workerHub.succeed(worker1Id, {
				title: "Cubic Sum Solutions",
				statement: "Find all real solutions to $x^3 + y^3 = 1$.",
				suggestedTrackId: "IMO",
				suggestedTier: "T3",
				syllabusNodeIds: ["imo-alg-poly"],
				subparts: [
					{ id: "part-1", label: "Part 1", prompt: "Prove boundedness.", maxPoints: 3 },
				],
				warnings: [],
			});
			await settleUi();

			clickButton(banner, "Review & Confirm");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			assert.equal((dialog.querySelector('input[name="title"]') as HTMLInputElement).value, "Cubic Sum Solutions");
			assert.ok(dialog.textContent?.includes("hidden during confirmation"));
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);

			clickButton(dialog, "Add sub-part");
			await settleUi();
			const subpartIdInputs = [...dialog.querySelectorAll<HTMLInputElement>('input[name="subpartId"]')];
			assert.deepEqual(
				subpartIdInputs.map((input) => input.value),
				["part-1", "part-2"],
			);
			const subpartPromptInputs = [...dialog.querySelectorAll<HTMLTextAreaElement>('textarea[name="subpartPrompt"]')];
			setFieldValue(subpartPromptInputs[1]!, "Classify all equality cases.");

			clickButton(dialog, "Save to Task Bank");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);
			assert.equal(banner.hidden, true);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8").includes(SECRET_SOLUTION),
				false,
			);
			assert.ok(h.app.querySelector(".os-task-detail")?.textContent?.includes("Classify all equality cases."));

			clickButton(h.app, "Import task");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"Draft to cancel, retry, and discard from banner.",
			);
			setFieldValue(
				dialog.querySelector('textarea[name="referenceSolution"]') as HTMLTextAreaElement,
				SECRET_SOLUTION,
			);
			clickButton(dialog, "Parse with AI Draft");
			await settleUi();
			clickButton(dialog, "Cancel parsing");
			await settleUi();
			clickButton(dialog, "Retry parsing");
			await settleUi();
			clickButton(dialog, "Cancel");
			await settleUi();

			assert.equal(banner.hidden, false);
			assert.equal(banner.querySelectorAll(".os-pending-draft-row").length, 1);
			clickButton(banner, "Discard");
			await settleUi();
			assert.equal(banner.hidden, true);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8").includes(SECRET_SOLUTION),
				false,
			);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("renders blind solo count, re-attempt count, and solutionViewedAt timestamp in Task Bank detail", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			let state = await h.callBackend<StudioState>("get-state");
			const created = await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Attempt Stats Display Task",
				statement: "Prove the modular divisibility claim.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				expectedRevision: state.revisions.tasks,
			});
			state = created.state;

			const blindAttempt = await h.callBackend<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				expectedRevision: state.revisions.attempts,
			});
			const blindDone = await h.callBackend<{ state: StudioState }>("complete-attempt", {
				attemptId: blindAttempt.attempt.id,
				outcome: "partial",
				expectedRevision: blindAttempt.state.revisions.attempts,
			});
			state = blindDone.state;

			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();

			let detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Blind solo attempts: 1"));
			assert.ok(detail.textContent?.includes("Re-attempts (after solution): 0"));
			assert.equal(detail.textContent?.includes("Solution viewed:"), false);

			clickButton(h.app, "Unlock reference solution...");
			await settleUi();
			const dialog = h.document.querySelector("[role=dialog]")!;
			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			clickButton(dialog, "Reveal solution permanently");
			await settleUi();

			state = await h.callBackend<StudioState>("get-state");
			const unlockedTask = state.tasks.find((t) => t.id === created.task.id)!;
			assert.ok(unlockedTask.solutionViewedAt);

			const reAttempt = await h.callBackend<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				expectedRevision: state.revisions.attempts,
			});
			await h.callBackend<{ state: StudioState }>("complete-attempt", {
				attemptId: reAttempt.attempt.id,
				outcome: "solved",
				expectedRevision: reAttempt.state.revisions.attempts,
			});
			await settleUi();

			detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes("Blind solo attempts: 1"));
			assert.ok(detail.textContent?.includes("Re-attempts (after solution): 1"));
			assert.ok(detail.textContent?.includes(`Solution viewed: ${unlockedTask.solutionViewedAt}`));
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("preserves active Settings validation alerts across unrelated background app events and applies lower-revision .bak recovery", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			await h.mountSettings();

			const visionFollow = findRoleToggleRow(h.handles, "modelOverrides.vision.follow");
			await visionFollow.onChange(false);
			await settleUi();

			const visionPicker = findPickerHandle<PluginModelPickerProps>(
				h.handles,
				"model-picker",
				"vision",
			);
			await assert.rejects(async () => {
				await visionPicker.props.onChange({ provider: "openai", id: "gpt-4.1-mini" });
			});
			await settleUi();

			const alertBefore = h.settingsRoot.querySelector("[role=alert]")?.textContent ?? "";
			assert.match(alertBefore, /image input/i);

			h.emitAppEvent({ type: "chats-changed" });
			await settleUi();
			assert.equal(
				h.settingsRoot.querySelector("[role=alert]")?.textContent,
				alertBefore,
				"background app events must not clear an active Settings validation alert",
			);

			const beforeRev = (await h.callBackend<StudioState>("get-state")).revisions.settings;
			await h.callBackend("save-settings", {
				defaultTrack: "IPhO",
				expectedRevision: beforeRev,
			});
			await settleUi();
			const higherRev = (await h.callBackend<StudioState>("get-state")).revisions.settings;
			assert.ok(higherRev > beforeRev);

			fs.writeFileSync(path.join(dataDir, "settings.json"), "{ corrupt mid-session", "utf8");
			h.triggerResync();
			await settleUi();

			const noticeBanner = h.app.querySelector("[role=status]") as HTMLElement;
			assert.equal(noticeBanner.hidden, false);
			assert.match(noticeBanner.textContent ?? "", /settings\.json.*settings\.json\.bak/);
			const restoredState = await h.callBackend<StudioState>("get-state");
			assert.equal(restoredState.revisions.settings, beforeRev);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("preserves concealed spoilerVault across resumed failed-draft Retry parsing and Back to input without leaking spoilers", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();

			clickButton(h.app, "Import task");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]")!;

			setFieldValue(
				dialog.querySelector('textarea[name="rawStatement"]') as HTMLTextAreaElement,
				"Prove that every prime p > 3 satisfies p^2 ≡ 1 (mod 24).",
			);
			setFieldValue(
				dialog.querySelector('textarea[name="referenceSolution"]') as HTMLTextAreaElement,
				SECRET_SOLUTION,
			);
			setFieldValue(
				dialog.querySelector('textarea[name="markingScheme"]') as HTMLTextAreaElement,
				SECRET_SCHEME,
			);
			clickButton(dialog, "Parse with AI Draft");
			await settleUi();

			clickButton(dialog, "Cancel");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);

			const firstTask = [...h.workerHub.tasks.values()].at(-1);
			assert.ok(firstTask);
			h.workerHub.fail(firstTask.snapshot.id, "Temporary parser outage");
			await settleUi();

			const banner = h.app.querySelector(".os-pending-drafts")!;
			assert.ok(banner && !banner.hasAttribute("hidden"));
			clickButton(banner, "View status");
			await settleUi();

			dialog = h.document.querySelector("[role=dialog]")!;
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);

			clickButton(dialog, "Back to input");
			await settleUi();
			assert.ok(dialog.textContent?.includes("Saved reference solution"));
			assert.ok(dialog.textContent?.includes("Saved marking scheme"));
			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);

			clickButton(dialog, "Parse with AI Draft");
			await settleUi();

			const secondTask = [...h.workerHub.tasks.values()].at(-1);
			assert.ok(secondTask);
			assert.notEqual(secondTask.snapshot.id, firstTask.snapshot.id);
			h.workerHub.fail(secondTask.snapshot.id, "Second temporary outage");
			await settleUi();

			clickButton(dialog, "Retry parsing");
			await settleUi();

			const thirdTask = [...h.workerHub.tasks.values()].at(-1);
			assert.ok(thirdTask);
			assert.notEqual(thirdTask.snapshot.id, secondTask.snapshot.id);
			assert.equal(thirdTask.snapshot.prompt.includes(SECRET_SOLUTION), false);
			assert.equal(thirdTask.snapshot.prompt.includes(SECRET_SCHEME), false);

			await h.workerHub.succeed(thirdTask.snapshot.id, {
				title: "Prime Square Mod 24",
				statement: "Prove that every prime $p > 3$ satisfies $p^2 \\equiv 1 \\pmod{24}$.",
				suggestedTrackId: "IMO",
				suggestedTier: "T3",
				syllabusNodeIds: ["imo-nt-mod"],
				subparts: [],
				warnings: [],
			});
			await settleUi();

			assert.equal(dialog.outerHTML.includes(SECRET_SOLUTION), false);
			assert.equal(dialog.outerHTML.includes(SECRET_SCHEME), false);
			assert.ok(dialog.textContent?.includes("Official"));
			assert.ok(dialog.textContent?.includes("concealed behind Spoiler Lock"));

			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			const state = await h.callBackend<StudioState>("get-state");
			assert.equal(state.drafts.length, 0);
			const saved = state.tasks.find((t) => t.title === "Prime Square Mod 24");
			assert.ok(saved);
			assert.equal(saved.provenance, "official");
			assert.deepEqual(saved.spoilerLock, {
				state: "locked",
				hasReferenceSolution: true,
				hasMarkingScheme: true,
			});

			const rawDraftsDisk = fs.readFileSync(path.join(dataDir, "drafts.json"), "utf8");
			assert.equal(rawDraftsDisk.includes(SECRET_SOLUTION), false);
			assert.equal(rawDraftsDisk.includes(SECRET_SCHEME), false);

			clickButton(h.app, "Unlock solution & marking scheme...");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]")!;
			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			clickButton(dialog, "Reveal solution permanently");
			await settleUi();

			const detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes(SECRET_SOLUTION));
			assert.ok(detail.textContent?.includes(SECRET_SCHEME));
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("keeps a selectively cleared disk-carried spoiler cleared across Review manually and Back to input", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();

			const initialState = await h.callBackend<StudioState>("get-state");
			const started = await h.callBackend<{ state: StudioState; draft: { id: string; workerTaskId?: string } }>(
				"start-parser-draft",
				{
					preferredTrackId: "IMO",
					sourceKind: "curated_external",
					originFormat: "markdown",
					rawStatementMarkdown: "# Selective Clear Task\n\nProve that $n^2 + 1$ has no prime divisor $3 \\pmod 4$.",
					spoilerVault: {
						referenceSolution: SECRET_SOLUTION,
						markingScheme: SECRET_SCHEME,
					},
					expectedRevision: initialState.revisions.drafts,
				},
			);
			h.workerHub.fail(started.draft.workerTaskId!, "Parser timeout");
			await settleUi();

			const banner = h.app.querySelector(".os-pending-drafts")!;
			assert.ok(banner && !banner.hasAttribute("hidden"));
			clickButton(banner, "View status");
			await settleUi();

			const dialog = h.document.querySelector("[role=dialog]")!;
			clickButton(dialog, "Back to input");
			await settleUi();

			const spoilerFields = [...dialog.querySelectorAll(".os-import-spoiler-field")];
			assert.equal(spoilerFields.length, 2);
			assert.ok(spoilerFields[0]!.textContent?.includes("Saved reference solution"));
			assert.ok(spoilerFields[1]!.textContent?.includes("Saved marking scheme"));

			clickButton(spoilerFields[1]!, "Clear");
			await settleUi();
			assert.equal(spoilerFields[1]!.textContent?.includes("Saved marking scheme"), false);

			clickButton(dialog, "Review manually");
			await settleUi();
			const stage3Notice = dialog.querySelector(".os-spoiler-concealed-notice")?.textContent ?? "";
			assert.ok(stage3Notice.includes("Reference solution"));
			assert.equal(stage3Notice.includes("Marking scheme"), false);

			clickButton(dialog, "Back to input");
			await settleUi();
			const fieldsAfterReturn = [...dialog.querySelectorAll(".os-import-spoiler-field")];
			assert.ok(fieldsAfterReturn[0]!.textContent?.includes("Saved reference solution"));
			assert.equal(
				fieldsAfterReturn[1]!.textContent?.includes("Saved marking scheme"),
				false,
				"cleared marking scheme must not resurrect after returning from Stage 3",
			);

			clickButton(dialog, "Review manually");
			await settleUi();
			clickButton(dialog, "Save to Task Bank");
			await settleUi();

			const savedState = await h.callBackend<StudioState>("get-state");
			const saved = savedState.tasks.find((t) => t.title === "Selective Clear Task");
			assert.ok(saved);
			assert.equal(saved.provenance, "official");
			assert.deepEqual(saved.spoilerLock, {
				state: "locked",
				hasReferenceSolution: true,
				hasMarkingScheme: false,
			});

			clickButton(h.app, "Unlock reference solution...");
			await settleUi();
			const unlockDialog = h.document.querySelector("[role=dialog]")!;
			clickButton(unlockDialog, "Continue to final confirmation");
			await settleUi();
			clickButton(unlockDialog, "Reveal solution permanently");
			await settleUi();

			const detail = h.app.querySelector(".os-task-detail")!;
			assert.ok(detail.textContent?.includes(SECRET_SOLUTION));
			assert.equal(detail.textContent?.includes(SECRET_SCHEME), false);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("shows Generate Warm-up Task independently of Diagnostic Placement and offers only T1 and T2", async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();
			clickButton(h.app, "Generate Warm-up Task");
			await settleUi();
			const dialog = await waitForWarmupDialog(h.document);
			assert.match(dialog.textContent ?? "", /T1 and T2/);
			const tierSelect = dialog.querySelector('select[name="warmupTier"]') as HTMLSelectElement | null;
			assert.ok(tierSelect);
			assert.deepEqual(
				[...tierSelect.querySelectorAll("option")].map((option) => option.value),
				["T1", "T2"],
			);
			assert.equal(tierSelect.querySelector('option[value="T3"]'), null);
			assert.equal(tierSelect.querySelector('option[value="T5"]'), null);
			const nodeSelect = dialog.querySelector('select[name="warmupSyllabusNode"]') as HTMLSelectElement | null;
			assert.ok(nodeSelect);
			assert.ok(nodeSelect.querySelectorAll("option").length > 0);
			clickButton(dialog, "Cancel");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);
			const afterCancel = await h.callBackend<StudioState>("get-state");
			assert.equal(afterCancel.tasks.length, 0);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("Generate Warm-up Task mints a spoiler-locked AI-generated T1 task from the dialog", { timeout: 15_000 }, async () => {
		const dataDir = makeTempDir();
		const h = await createTaskBankHarness({
			dataDirectory: dataDir,
			complete: () =>
				JSON.stringify({
					title: "Parity warm-up",
					statement: "Show that the square of an even integer is even.",
					referenceSolution: "Write n=2k and expand.",
				}),
		});
		try {
			await h.mountStudio();
			switchToTaskBank(h.app);
			await settleUi();
			clickButton(h.app, "Generate Warm-up Task");
			await settleUi();
			const dialog = await waitForWarmupDialog(h.document);
			const tierSelect = dialog.querySelector('select[name="warmupTier"]') as HTMLSelectElement | null;
			const nodeSelect = dialog.querySelector('select[name="warmupSyllabusNode"]') as HTMLSelectElement | null;
			assert.ok(tierSelect);
			assert.ok(nodeSelect);
			setFieldValue(tierSelect, "T1");
			const firstNode = nodeSelect.querySelector("option")?.value;
			assert.ok(firstNode);
			setFieldValue(nodeSelect, firstNode);
			clickButton(dialog, "Generate");
			const deadline = Date.now() + 5_000;
			while (Date.now() < deadline && h.document.querySelector("[role=dialog]")) {
				await settleUi();
			}
			assert.equal(h.document.querySelector("[role=dialog]"), null);
			assert.match(h.app.textContent ?? "", /Parity warm-up/);
			assert.match(h.app.textContent ?? "", /AI-generated/);
			assert.match(h.app.textContent ?? "", /Spoiler locked/);
			const state = await h.callBackend<StudioState>("get-state");
			assert.equal(state.tasks.length, 1);
			assert.equal(state.tasks[0]?.provenance, "ai_generated");
			assert.equal(state.tasks[0]?.tier, "T1");
			assert.equal(state.tasks[0]?.spoilerLock.state, "locked");
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});
});
