import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import type {
	GraphChain,
	GraphNode,
	GraphSnapshot,
	PluginAction,
	PluginActionPlacement,
	PluginBackendContext,
	PluginBadgeProps,
	PluginButtonProps,
	PluginCleanup,
	PluginDialogProps,
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginMenuProps,
	PluginNotification,
	PluginSelectProps,
	PluginSettingsRow,
	PluginSettingsSchema,
	PluginTreeContent,
	PluginTreeProps,
	PluginTreeRow,
	PluginView,
	PluginWidgetHandle,
	PluginWidgetOptions,
} from "learnharness-plugin-api";
import { activate as activateBackend } from "../src/backend.ts";
import { TIER_DEFINITIONS, TIER_IDS, TRACK_IDS, TRACK_PROFILES } from "../src/domain.ts";

type AppEvent = Parameters<Parameters<PluginFrontendContext["onAppEvent"]>[0]>[0];

// Load linkedom via createRequire so strict tsconfig (skipLibCheck: false) does not typecheck linkedom's incompatible DOM .d.ts files.
const require = createRequire(import.meta.url);
const { parseHTML } = require("linkedom") as {
	parseHTML(html: string): { document: Document };
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

let cachedFrontendModuleUrl: string | null = null;

function loadFrontendModule(): Promise<{ activate: (ctx: PluginFrontendContext) => () => void }> {
	if (!cachedFrontendModuleUrl) {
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
		cachedFrontendModuleUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
	}
	return import(cachedFrontendModuleUrl) as Promise<{ activate: (ctx: PluginFrontendContext) => () => void }>;
}

function makeTempDir(prefix = "olympiad-studio-frontend-test-"): string {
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
			throw new Error(`Forbidden service access: ${label}.${String(prop)}`);
		},
	});
}

function makeGraphSnapshot(extraPropositions: GraphNode[] = []): GraphSnapshot {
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
			statement: "The arithmetic mean of non-negative reals is at least their geometric mean.",
			aliases: ["Cauchy-Schwarz companion"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-1", messageId: "msg-2" }],
		},
		{
			id: "n_gauss",
			name: "Gauss's Law",
			statement: "Closed electric flux equals enclosed charge over permittivity.",
			aliases: ["Gauss law"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-2", messageId: "msg-3" }],
		},
		{
			id: "n_dinic",
			name: "Dinic Blocking Flows",
			statement: "Layered level graphs compute max-flow min-cut via Dinic algorithm.",
			aliases: ["dinic algorithm"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-3", messageId: "msg-4" }],
		},
		{
			id: "n_attn",
			name: "Self-Attention Weights <script>alert(1)</script>",
			statement: "Self-attention scales query-key inner products inside a transformer architecture.",
			aliases: ["self-attention"],
			createdAt: "2026-12-22T00:00:00.000Z",
			provenance: [{ chatId: "chat-4", messageId: "msg-5" }],
		},
		...extraPropositions,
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
		sessions: { "chat-1": "Algebra session" },
		fileSources: {},
		nodeSessions: { n_vieta: ["chat-1"], n_amgm: ["chat-1"] },
		clusters: [],
	});
}

function flush(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

interface TrackedHandle {
	kind: string;
	container: HTMLElement;
	props: unknown;
	disposed: boolean;
	dispose(): void;
}

async function createEndToEndHarness(options: {
	dataDirectory: string;
	graphRef?: { current: GraphSnapshot };
}) {
	const { document } = parseHTML("<html><body></body></html>");
	(globalThis as unknown as { document: Document }).document = document;
	const app = document.createElement("main");
	const settingsRoot = document.createElement("aside");
	document.body.append(app, settingsRoot);

	const graphRef = options.graphRef ?? { current: makeGraphSnapshot() };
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

	const openedViews: Array<{ id: string; query?: Record<string, string> }> = [];
	const calls: Array<{ operation: string; input: unknown }> = [];
	const handles: TrackedHandle[] = [];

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
			graph: () => graphRef.current,
			readGraphFile() {
				throw new Error("readGraphFile should not be used");
			},
		},
		inference: poisonService("ctx.inference"),
		agents: poisonService("ctx.agents"),
		workers: {
			register() {
				return () => {};
			},
			list() {
				return [];
			},
			start() {
				throw new Error("Forbidden service access: ctx.workers.start");
			},
			get() {
				throw new Error("Forbidden service access: ctx.workers.get");
			},
			subscribe() {
				throw new Error("Forbidden service access: ctx.workers.subscribe");
			},
			wait() {
				throw new Error("Forbidden service access: ctx.workers.wait");
			},
			cancel() {
				throw new Error("Forbidden service access: ctx.workers.cancel");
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
				if (p.iconOnly && (!p.label?.trim() || !p.icon?.trim())) {
					throw new Error("Icon-only buttons require a nonblank label and icon");
				}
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

		mountSegmentedControl(container: HTMLElement, props: PluginSelectProps, { signal }: PluginWidgetOptions) {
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
			interface SlotState {
				node: HTMLElement;
				value?: PluginTreeContent;
				scope?: AbortController;
				cleanup?: void | (() => void) | Promise<void | (() => void)>;
			}
			interface RowEntry {
				node: HTMLElement;
				slots: Map<string, SlotState>;
				toggle: HTMLButtonElement | null;
				disclosure?: PluginTreeRow["disclosure"];
			}
			const entries = new Map<string, RowEntry>();
			const treeRoot = document.createElement("div");
			treeRoot.setAttribute("role", "tree");
			container.append(treeRoot);

			function dropEntry(entry: RowEntry): void {
				for (const slot of entry.slots.values()) {
					slot.scope?.abort();
					if (typeof slot.cleanup === "function") slot.cleanup();
				}
				entry.node.remove();
			}

			function setSlot(entry: RowEntry, slotKey: string, value: PluginTreeContent | undefined): void {
				let slot = entry.slots.get(slotKey);
				if (!slot) {
					slot = { node: document.createElement("span") };
					slot.node.dataset.fixtureCell = slotKey;
					entry.slots.set(slotKey, slot);
					entry.node.append(slot.node);
				}
				if (slot.value === value) return;
				slot.scope?.abort();
				if (typeof slot.cleanup === "function") slot.cleanup();
				slot.node.replaceChildren();
				slot.value = value;
				if (typeof value === "function") {
					slot.scope = new AbortController();
					slot.cleanup = value(slot.node, slot.scope.signal);
				} else if (value && typeof value === "object" && "nodeType" in value) {
					slot.node.append(value);
				} else {
					slot.node.textContent = String(value ?? "");
				}
			}

			function renderTree(p: PluginTreeProps): void {
				treeRoot.setAttribute("aria-label", p.label);
				const visible = new Set<string>();
				function walk(list: readonly PluginTreeRow[]): void {
					for (const row of list) {
						visible.add(row.key);
						let entry = entries.get(row.key);
						if (!entry) {
							const rowEl = document.createElement("div");
							rowEl.setAttribute("role", "treeitem");
							rowEl.dataset.fixtureRow = row.key;
							entry = { node: rowEl, slots: new Map(), toggle: null };
							entries.set(row.key, entry);
						}
						treeRoot.append(entry.node);
						if (row.disclosure) {
							if (!entry.toggle) {
								const toggle = document.createElement("button");
								toggle.type = "button";
								toggle.addEventListener("click", () => {
									if (entry?.disclosure) {
										Promise.resolve(entry.disclosure.onChange(!entry.disclosure.expanded)).catch(() => {});
									}
								});
								entry.toggle = toggle;
								entry.node.prepend(toggle);
							}
							entry.disclosure = row.disclosure;
							entry.toggle.setAttribute("aria-label", row.disclosure.label);
							entry.toggle.setAttribute("aria-expanded", String(row.disclosure.expanded));
							entry.toggle.textContent = row.disclosure.expanded ? "▾" : "▸";
						} else {
							entry.toggle?.remove();
							entry.toggle = null;
							entry.disclosure = undefined;
						}
						setSlot(entry, "content", row.content);
						for (const column of p.columns ?? []) {
							setSlot(entry, column.key, row.cells?.[column.key]);
						}
						if (row.disclosure?.expanded && row.children) {
							walk(row.children);
						}
					}
				}
				walk(p.rows);
				for (const [key, entry] of entries) {
					if (!visible.has(key)) {
						dropEntry(entry);
						entries.delete(key);
					}
				}
			}

			return makeHandle("tree", container, props, signal, renderTree, () => {
				for (const entry of entries.values()) dropEntry(entry);
				entries.clear();
				treeRoot.remove();
			});
		},

		mountSettingsRows(container: HTMLElement, props: PluginSettingsSchema, { signal }: PluginWidgetOptions) {
			return makeHandle("settings-rows", container, props, signal, (p) => {
				container.replaceChildren();
				for (const row of p.rows) {
					const rowEl = document.createElement("div");
					rowEl.dataset.settingsRow = row.key;
					const labelEl = document.createElement("span");
					labelEl.textContent = `${row.label}: ${String(row.value)}`;
					rowEl.append(labelEl);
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

		openMenu(anchor: HTMLElement, props: PluginMenuProps, { signal }: PluginWidgetOptions) {
			if (!anchor?.nodeType) {
				throw new Error("openMenu requires a live DOM anchor");
			}
			for (const existing of [...document.querySelectorAll("[role=menu]")]) {
				existing.remove();
			}
			const container = document.createElement("div");
			container.setAttribute("role", "menu");
			container.setAttribute("aria-label", props.label ?? "Actions");
			document.body.append(container);

			let mountRef: PluginWidgetHandle<PluginMenuProps>;
			mountRef = makeHandle(
				"menu",
				container,
				props,
				signal,
				(p) => {
					container.replaceChildren();
					for (const item of p.items) {
						const btn = document.createElement("button");
						btn.type = "button";
						btn.setAttribute("role", "menuitem");
						btn.textContent = item.label;
						btn.disabled = Boolean(item.disabled);
						btn.addEventListener("click", () => {
							if (btn.disabled) return;
							mountRef.dispose();
							Promise.resolve(item.onSelect()).catch(() => {});
						});
						container.append(btn);
					}
				},
				() => container.remove(),
			);
			return mountRef;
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
				if (registeredSettingsMount === mount) {
					registeredSettingsMount = null;
				}
			};
		},
		ui,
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
			openView(id: string, query?: Record<string, string>) {
				openedViews.push({ id, query });
			},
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
		assert.ok(view, 'View "studio" must be registered');
		viewController = new AbortController();
		viewCleanup = view.mount(app, viewController.signal);
		await flush();
		await flush();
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
		assert.ok(registeredSettingsMount, "Settings mount must be registered");
		settingsController = new AbortController();
		settingsCleanup = registeredSettingsMount(settingsRoot, settingsController.signal);
		await flush();
		await flush();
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
	}

	return {
		document,
		app,
		settingsRoot,
		registeredViews,
		registeredActions,
		placedActions,
		get registeredSettingsMount() {
			return registeredSettingsMount;
		},
		notificationListeners,
		resyncListeners,
		appEventListeners,
		openedViews,
		calls,
		handles,
		graphRef,
		mountStudio,
		unmountStudio,
		mountSettings,
		unmountSettings,
		emitAppEvent(event: { type: AppEvent["type"] }) {
			for (const listener of [...appEventListeners]) listener(event as AppEvent);
		},
		triggerResync() {
			for (const listener of [...resyncListeners]) listener();
		},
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

function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
	if (element.tagName === "SELECT") {
		const match = [...element.querySelectorAll("option")].find((option) => option.value === value);
		assert.ok(match, `Expected <option value="${value}">`);
		match.selected = true;
	} else {
		element.value = value;
	}
	const ctor = element.ownerDocument.defaultView?.Event ?? Event;
	element.dispatchEvent(new ctor(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

function getTreeRows(handles: TrackedHandle[]): PluginTreeRow[] {
	const treeHandle = handles.find((h) => h.kind === "tree" && !h.disposed);
	assert.ok(treeHandle, "Expected an active mounted tree handle");
	const flatten = (rows: readonly PluginTreeRow[]): PluginTreeRow[] =>
		rows.flatMap((row) => [row, ...flatten(row.children ?? [])]);
	return flatten((treeHandle.props as PluginTreeProps).rows);
}

function getSettingsRows(handles: TrackedHandle[]): PluginSettingsRow[] {
	const active = handles.filter((h) => h.kind === "settings-rows" && !h.disposed);
	assert.ok(active.length > 0, "Expected at least one active mounted settings-rows handle");
	return active.flatMap((h) => (h.props as PluginSettingsSchema).rows);
}

describe("Olympiad Studio frontend DOM fixture", () => {
	test("registers sidebar action, studio view, and dedicated settings page with safe SVG icons", async () => {
		const dataDir = makeTempDir();
		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			const placement = h.placedActions.get("open-sidebar");
			assert.ok(placement);
			assert.equal(placement.location, "sidebar");
			assert.equal(placement.actionId, "open");

			const action = h.registeredActions.get("open");
			assert.ok(action);
			assert.equal(action.name, "Olympiad Studio");
			assert.ok(action.icon?.includes("<svg"));
			assert.equal(/<script|onerror|onload|style=/i.test(action.icon ?? ""), false);

			await action.run({ placement: "sidebar", surface: "sidebar" });
			assert.deepEqual(h.openedViews, [{ id: "studio", query: undefined }]);

			assert.ok(h.registeredViews.has("studio"));
			assert.ok(h.registeredSettingsMount);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("switches among all 4 Tracks showing T1-T5 seed trees, tier solo budgets, and read-only Knowledge graph coverage", async () => {
		const dataDir = makeTempDir();
		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();

			const treeHandle = h.handles.find((handle) => handle.kind === "tree" && !handle.disposed);
			assert.ok(treeHandle);
			const treeProps = treeHandle.props as PluginTreeProps;
			assert.equal(treeProps.label, "Olympiad Studio syllabus tree");
			assert.equal(treeProps.header, "Topic");
			assert.deepEqual(
				treeProps.columns?.map((col) => col.key),
				["tier", "placement", "budget", "coverage"],
			);

			for (const trackId of TRACK_IDS) {
				const segmentBtn = h.app.querySelector(`[data-segment-value="${trackId}"]`) as HTMLButtonElement | null;
				assert.ok(segmentBtn, `Track switcher must include ${trackId}`);
				segmentBtn.click();
				await flush();

				assert.ok(h.app.textContent?.includes(TRACK_PROFILES[trackId].name));
				assert.ok(h.app.textContent?.includes(TRACK_PROFILES[trackId].discipline));
				assert.ok(h.app.textContent?.includes(TRACK_PROFILES[trackId].rubricProfile));
				for (const medium of TRACK_PROFILES[trackId].workspaceMedia) {
					assert.ok(h.app.textContent?.includes(medium), `${trackId} media badge "${medium}" should render`);
				}

				const rows = getTreeRows(h.handles);
				const tiersSeen = new Set(rows.map((r) => String(r.cells?.tier ?? "")));
				assert.deepEqual([...tiersSeen].sort(), [...TIER_IDS], `${trackId} must expose T1-T5 rungs`);

				for (const tier of TIER_IDS) {
					assert.ok(h.app.textContent?.includes(tier));
				}
				assert.ok(h.app.textContent?.includes("20 min"), "T1 default budget");
				assert.ok(h.app.textContent?.includes("35 min"), "T2 default budget");
				assert.ok(h.app.textContent?.includes("1 hr"), "T3 default budget");
				assert.ok(h.app.textContent?.includes("2.5 hr"), "T4 default budget");
				assert.ok(h.app.textContent?.includes("4 hr"), "T5 default budget");
			}

			(h.app.querySelector('[data-segment-value="IMO"]') as HTMLButtonElement).click();
			await flush();

			const algRow = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg");
			assert.ok(algRow);
			assert.equal(algRow.cells?.tier, "T2");
			assert.equal(algRow.cells?.placement, "—");
			assert.equal(algRow.cells?.coverage, "Covered (2 props · 1 chain)");

			const combPeakRow = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-comb-peak");
			assert.ok(combPeakRow);
			assert.equal(combPeakRow.cells?.coverage, "No graph coverage");

			const inspector = h.app.querySelector(".os-inspector");
			assert.ok(inspector);
			assert.ok(inspector.textContent?.includes("Knowledge graph coverage (read-only)"));
			assert.ok(inspector.textContent?.includes("Match keywords:"));
			assert.ok(inspector.textContent?.includes("Vieta's Formulas"));
			assert.ok(inspector.textContent?.includes("AM-GM Inequality"));
			assert.ok(
				inspector.textContent?.includes(
					"Read-only match against your Knowledge graph. No model calls or core graph writes.",
				),
			);

			(h.app.querySelector('[data-segment-value="IAIO"]') as HTMLButtonElement).click();
			await flush();
			const attnRowEl = h.app.querySelector('[data-fixture-row="IAIO:iaio-dl-attn"]');
			assert.ok(attnRowEl);
			const attnTitleBtn = attnRowEl.querySelector(".os-tree-title") as HTMLButtonElement;
			attnTitleBtn.click();
			await flush();
			assert.equal(h.app.querySelector("script"), null, "graph proposition names must never inject HTML");
			assert.ok(
				h.app.querySelector(".os-inspector")?.textContent?.includes("Self-Attention Weights <script>alert(1)</script>"),
			);

			const dlBranchToggle = h.app
				.querySelector('[data-fixture-row="IAIO:iaio-dl"] > button') as HTMLButtonElement;
			assert.equal(dlBranchToggle.getAttribute("aria-expanded"), "true");
			dlBranchToggle.click();
			await flush();
			assert.equal(dlBranchToggle.getAttribute("aria-expanded"), "false");
			assert.equal(h.app.querySelector('[data-fixture-row="IAIO:iaio-dl-attn"]'), null);
			dlBranchToggle.click();
			await flush();
			assert.ok(h.app.querySelector('[data-fixture-row="IAIO:iaio-dl-attn"]'));

			h.graphRef.current = makeGraphSnapshot([
				{
					id: "n_ramsey",
					name: "Ramsey Threshold Bounds",
					statement: "Ramsey theorem guarantees monochromatic cliques in large colorings.",
					aliases: ["ramsey theorem"],
					createdAt: "2026-12-22T00:00:00.000Z",
					provenance: [{ chatId: "chat-5", messageId: "msg-6" }],
				},
			]);
			(h.app.querySelector('[data-segment-value="IMO"]') as HTMLButtonElement).click();
			h.emitAppEvent({ type: "activity-changed" });
			await flush();
			await flush();
			const updatedCombPeak = getTreeRows(h.handles).find((row) => row.key === "IMO:imo-comb-peak");
			assert.equal(updatedCombPeak?.cells?.coverage, "Partial (1 prop · 0 chains)");

			assert.equal(h.document.documentElement.outerHTML.includes("blob:"), false);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("adds root and subtopics, renames, annotates, and reorders syllabus nodes via UI and persists across restart", async () => {
		const dataDir = makeTempDir();
		const first = await createEndToEndHarness({ dataDirectory: dataDir });
		let addedRootId = "";
		let addedSubtopicId = "";
		try {
			await first.mountStudio();

			clickButton(first.app, "Add root topic");
			await flush();
			let dialog = first.document.querySelector("[role=dialog]");
			assert.ok(dialog);

			const tierSelect = dialog.querySelector('select[name="tier"]') as HTMLSelectElement;
			const budgetInput = dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement;
			const titleInput = dialog.querySelector('input[name="title"]') as HTMLInputElement;
			const notesInput = dialog.querySelector('textarea[name="notes"]') as HTMLTextAreaElement;

			assert.equal(budgetInput.value, "20");
			setFieldValue(tierSelect, "T3");
			assert.equal(budgetInput.value, "60", "changing Tier should sync default Solo budget when untouched");

			setFieldValue(titleInput, "   ");
			clickButton(dialog, "Save");
			await flush();
			assert.ok(dialog.querySelector("[role=alert]")?.textContent?.trim(), "blank title must show inline alert");

			setFieldValue(titleInput, "Generating Functions & Power Series");
			setFieldValue(notesInput, "Practice bijective proofs alongside EGFs.");
			clickButton(dialog, "Save");
			await flush();
			await flush();
			assert.equal(first.document.querySelector("[role=dialog]"), null);

			const rootRow = getTreeRows(first.handles).find((row) =>
				row.key.startsWith("IMO:node_"),
			);
			assert.ok(rootRow);
			addedRootId = rootRow.key.slice("IMO:".length);
			assert.equal(rootRow.cells?.tier, "T3");
			assert.equal(rootRow.cells?.budget, "1 hr");

			const rootRowEl = first.app.querySelector(`[data-fixture-row="IMO:${addedRootId}"]`);
			assert.ok(rootRowEl);
			const moreButtons = [...rootRowEl.querySelectorAll(".os-tree-more button")];
			assert.deepEqual(
				moreButtons.map((btn) => btn.getAttribute("aria-label")),
				["Add subtopic", "Topic actions"],
			);

			clickButton(rootRowEl, "Add subtopic");
			await flush();
			dialog = first.document.querySelector("[role=dialog]");
			assert.ok(dialog);
			setFieldValue(dialog.querySelector('input[name="title"]') as HTMLInputElement, "Catalan Recurrences");
			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T2");
			setFieldValue(dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement, "40");
			setFieldValue(dialog.querySelector('textarea[name="notes"]') as HTMLTextAreaElement, "Initial child note.");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			const childRow = getTreeRows(first.handles).find(
				(row) => row.key.startsWith("IMO:node_") && row.key !== `IMO:${addedRootId}`,
			);
			assert.ok(childRow);
			addedSubtopicId = childRow.key.slice("IMO:".length);

			const childRowEl = first.app.querySelector(`[data-fixture-row="IMO:${addedSubtopicId}"]`);
			assert.ok(childRowEl, "newly added subtopic must be revealed under expanded parent");
			clickButton(childRowEl, "Topic actions");
			await flush();
			let menu = first.document.querySelector("[role=menu]");
			assert.ok(menu);
			assert.equal(findButton(menu, "Move up").disabled, true, "sole child cannot move up");
			assert.equal(findButton(menu, "Move down").disabled, true, "sole child cannot move down");
			clickButton(menu, "Rename");
			await flush();

			dialog = first.document.querySelector("[role=dialog]");
			assert.ok(dialog);
			setFieldValue(dialog.querySelector('input[name="title"]') as HTMLInputElement, "Catalan & Ballot Paths");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			const renamedChildRowEl = first.app.querySelector(`[data-fixture-row="IMO:${addedSubtopicId}"]`);
			assert.ok(renamedChildRowEl?.textContent?.includes("Catalan & Ballot Paths"));

			clickButton(renamedChildRowEl!, "Topic actions");
			await flush();
			menu = first.document.querySelector("[role=menu]");
			assert.ok(menu);
			clickButton(menu, "Annotate");
			await flush();

			dialog = first.document.querySelector("[role=dialog]");
			assert.ok(dialog);
			setFieldValue(
				dialog.querySelector('textarea[name="notes"]') as HTMLTextAreaElement,
				"Derive reflection principle without peeking.",
			);
			setFieldValue(dialog.querySelector('select[name="tier"]') as HTMLSelectElement, "T4");
			setFieldValue(dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement, "150");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			const annotatedChild = getTreeRows(first.handles).find((row) => row.key === `IMO:${addedSubtopicId}`);
			assert.equal(annotatedChild?.cells?.tier, "T4");
			assert.equal(annotatedChild?.cells?.budget, "2.5 hr");

			const rootRowBeforeMove = first.app.querySelector(`[data-fixture-row="IMO:${addedRootId}"]`);
			assert.ok(rootRowBeforeMove);
			clickButton(rootRowBeforeMove, "Topic actions");
			await flush();
			menu = first.document.querySelector("[role=menu]");
			assert.ok(menu);
			assert.equal(findButton(menu, "Move down").disabled, true, "last root sibling cannot move down");
			assert.equal(findButton(menu, "Move up").disabled, false);
			clickButton(menu, "Move up");
			await flush();
			await flush();

			const firstBranchRow = first.app.querySelector('[data-fixture-row="IMO:imo-alg"]');
			assert.ok(firstBranchRow);
			clickButton(firstBranchRow, "Topic actions");
			await flush();
			menu = first.document.querySelector("[role=menu]");
			assert.ok(menu);
			assert.equal(findButton(menu, "Move up").disabled, true, "first root sibling cannot move up");
			assert.equal(findButton(menu, "Move down").disabled, false);
		} finally {
			await first.disposeAll();
		}

		const second = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await second.mountStudio();
			const treeHandle = second.handles.find((handle) => handle.kind === "tree" && !handle.disposed);
			assert.ok(treeHandle);
			const topLevelKeys = (treeHandle.props as PluginTreeProps).rows.map((row) => row.key);
			assert.equal(topLevelKeys[3], `IMO:${addedRootId}`, "reordered root node must persist across restart");

			const persistedChild = getTreeRows(second.handles).find((row) => row.key === `IMO:${addedSubtopicId}`);
			assert.ok(persistedChild);
			assert.equal(persistedChild.cells?.tier, "T4");
			assert.equal(persistedChild.cells?.budget, "2.5 hr");

			const childRowEl = second.app.querySelector(`[data-fixture-row="IMO:${addedSubtopicId}"]`);
			assert.ok(childRowEl?.textContent?.includes("Catalan & Ballot Paths"));
			(childRowEl?.querySelector(".os-tree-title") as HTMLButtonElement).click();
			await flush();
			assert.ok(
				second.app
					.querySelector(".os-inspector")
					?.textContent?.includes("Derive reflection principle without peeking."),
			);
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("updates defaultTrack and tierSoloMinutes via dedicated Settings page, rejects out-of-range edits, and persists across restart", async () => {
		const dataDir = makeTempDir();
		const first = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await first.mountSettings();
			const rows = getSettingsRows(first.handles);
			const trackRow = rows.find((row) => row.key === "defaultTrack");
			assert.ok(trackRow && trackRow.type === "dropdown");
			assert.deepEqual(
				trackRow.options.map((option) => option.value),
				[...TRACK_IDS],
			);

			for (const tier of TIER_IDS) {
				const tierRow = rows.find((row) => row.key === `tierSoloMinutes.${tier}`);
				assert.ok(tierRow && tierRow.type === "number");
				assert.equal(tierRow.min, TIER_DEFINITIONS[tier].minSoloMinutes);
				assert.equal(tierRow.max, TIER_DEFINITIONS[tier].maxSoloMinutes);
				assert.equal(tierRow.step, TIER_DEFINITIONS[tier].stepMinutes);
			}

			await trackRow.onChange("IPhO");
			await flush();

			const t1Row = getSettingsRows(first.handles).find((row) => row.key === "tierSoloMinutes.T1");
			assert.ok(t1Row && t1Row.type === "number");
			await t1Row.onChange(15);
			await flush();

			const settingsBeforeBad = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
			await assert.rejects(async () => {
				const currentT1 = getSettingsRows(first.handles).find((row) => row.key === "tierSoloMinutes.T1");
				assert.ok(currentT1 && currentT1.type === "number");
				await currentT1.onChange(999);
			});
			await flush();

			assert.ok(
				first.settingsRoot.querySelector("[role=alert]")?.textContent?.includes("T1"),
				"out-of-range settings save must render an alert",
			);
			assert.equal(
				fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"),
				settingsBeforeBad,
				"rejected settings edit must leave saved settings untouched",
			);
		} finally {
			await first.disposeAll();
		}

		const second = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await second.mountStudio();
			const iphoButton = second.app.querySelector('[data-segment-value="IPhO"]') as HTMLButtonElement;
			assert.equal(iphoButton.getAttribute("aria-checked"), "true", "defaultTrack must persist across restart");
			assert.ok(second.app.textContent?.includes(TRACK_PROFILES.IPhO.name));
			assert.ok(second.app.textContent?.includes("15 min"), "updated T1 solo budget must display on Tier ladder");
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("defaults AI Local Verifier OFF with a non-sandbox notice and keeps path rows disabled until enabled", async () => {
		const dataDir = makeTempDir();
		const first = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await first.mountSettings();
			const rows = getSettingsRows(first.handles);
			const verifierToggle = rows.find((row) => row.key === "localVerifier.enabled");
			assert.ok(verifierToggle && verifierToggle.type === "toggle");
			assert.equal(verifierToggle.value, false);
			assert.match(String(verifierToggle.description ?? ""), /not sandboxed/i);
			assert.match(String(verifierToggle.description ?? ""), /operating-system user permissions/i);
			assert.match(first.settingsRoot.querySelector(".os-local-verifier-notice")?.textContent ?? "", /not sandboxed/i);
			assert.match(
				first.settingsRoot.querySelector(".os-local-verifier-notice")?.textContent ?? "",
				/operating-system user permissions/i,
			);
			for (const key of [
				"localVerifier.approvalMode",
				"localVerifier.pythonExecutable",
				"localVerifier.gppExecutable",
				"localVerifier.timeoutMs",
				"localVerifier.stdoutCapBytes",
				"localVerifier.stderrCapBytes",
			]) {
				const row = getSettingsRows(first.handles).find((entry) => entry.key === key);
				assert.ok(row, `Expected settings row ${key} while verifier is OFF`);
				assert.equal(row.disabled, true, `${key} must stay visible and disabled while OFF`);
			}

			await verifierToggle.onChange(true);
			await flush();
			const enabledToggle = getSettingsRows(first.handles).find((row) => row.key === "localVerifier.enabled");
			assert.ok(enabledToggle && enabledToggle.type === "toggle");
			assert.equal(enabledToggle.value, true);
			assert.match(String(enabledToggle.description ?? ""), /not sandboxed/i);
			const pythonRow = getSettingsRows(first.handles).find((row) => row.key === "localVerifier.pythonExecutable");
			assert.ok(pythonRow && pythonRow.type === "text");
			assert.equal(pythonRow.disabled, false);
			await pythonRow.onChange(process.execPath);
			await flush();
			const modeRow = getSettingsRows(first.handles).find((row) => row.key === "localVerifier.approvalMode");
			assert.ok(modeRow && modeRow.type === "dropdown");
			assert.equal(modeRow.disabled, false);
			await modeRow.onChange("auto");
			await flush();
			const timeoutRow = getSettingsRows(first.handles).find((row) => row.key === "localVerifier.timeoutMs");
			assert.ok(timeoutRow && timeoutRow.type === "number");
			await timeoutRow.onChange(15_000);
			await flush();
			const stdoutRow = getSettingsRows(first.handles).find((row) => row.key === "localVerifier.stdoutCapBytes");
			assert.ok(stdoutRow && stdoutRow.type === "number");
			await stdoutRow.onChange(2048);
			await flush();
		} finally {
			await first.disposeAll();
		}

		const second = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await second.mountSettings();
			const persisted = getSettingsRows(second.handles);
			const enabledToggle = persisted.find((row) => row.key === "localVerifier.enabled");
			assert.ok(enabledToggle && enabledToggle.type === "toggle");
			assert.equal(enabledToggle.value, true);
			const pythonRow = persisted.find((row) => row.key === "localVerifier.pythonExecutable");
			assert.ok(pythonRow && pythonRow.type === "text");
			assert.equal(pythonRow.value, process.execPath);
			const modeRow = persisted.find((row) => row.key === "localVerifier.approvalMode");
			assert.ok(modeRow && modeRow.type === "dropdown");
			assert.equal(modeRow.value, "auto");
			const timeoutRow = persisted.find((row) => row.key === "localVerifier.timeoutMs");
			assert.ok(timeoutRow && timeoutRow.type === "number");
			assert.equal(timeoutRow.value, 15_000);
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("edits coverage keywords, syncs re-tiered budgets unless edited, and rejects badInput on Solo budget", async () => {
		const dataDir = makeTempDir();
		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();

			// Select IMO seed node imo-alg-poly (currently matched to Vieta's Formulas).
			const polyRowEl = h.app.querySelector('[data-fixture-row="IMO:imo-alg-poly"]');
			assert.ok(polyRowEl);
			(polyRowEl.querySelector(".os-tree-title") as HTMLButtonElement).click();
			await flush();

			assert.ok(h.app.querySelector(".os-inspector")?.textContent?.includes("Match keywords: vieta formula"));
			assert.equal(
				getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg-poly")?.cells?.coverage,
				"Partial (1 prop · 1 chain)",
			);

			// Rename seed node so title no longer matches Vieta, then clear its keywords in Annotate -> stale match stops!
			clickButton(polyRowEl, "Topic actions");
			await flush();
			clickButton(h.document.querySelector("[role=menu]")!, "Rename");
			await flush();
			let dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(dialog.querySelector('input[name="title"]') as HTMLInputElement, "Custom Unmatched Topic");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			// Still matches via seed keywords until keywords are cleared.
			assert.equal(
				getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg-poly")?.cells?.coverage,
				"Partial (1 prop · 1 chain)",
			);

			clickButton(h.app.querySelector('[data-fixture-row="IMO:imo-alg-poly"]')!, "Topic actions");
			await flush();
			clickButton(h.document.querySelector("[role=menu]")!, "Annotate");
			await flush();
			dialog = h.document.querySelector("[role=dialog]")!;
			const keywordsInput = dialog.querySelector('input[name="keywords"]') as HTMLInputElement;
			assert.ok(keywordsInput.value.includes("vieta formula"));

			// Verify re-tiering syncs Solo budget automatically when untouched, and respects manual edits.
			const tierSelect = dialog.querySelector('select[name="tier"]') as HTMLSelectElement;
			const budgetInput = dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement;
			assert.equal(budgetInput.value, "20");
			setFieldValue(tierSelect, "T3");
			assert.equal(budgetInput.value, "60", "re-tiering in Annotate must sync to the new Tier default when untouched");
			setFieldValue(budgetInput, "75");
			setFieldValue(tierSelect, "T4");
			assert.equal(budgetInput.value, "75", "manual Solo budget edit must not be overwritten on subsequent re-tiering");

			// Clear keywords and save -> stale Vieta match disappears immediately.
			setFieldValue(keywordsInput, "");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			assert.equal(
				getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg-poly")?.cells?.coverage,
				"No graph coverage",
			);
			assert.equal(h.app.querySelector(".os-inspector")?.textContent?.includes("Match keywords:"), false);

			// Add a new keyword in Annotate -> matches Gauss's Law immediately!
			clickButton(h.app.querySelector('[data-fixture-row="IMO:imo-alg-poly"]')!, "Topic actions");
			await flush();
			clickButton(h.document.querySelector("[role=menu]")!, "Annotate");
			await flush();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(dialog.querySelector('input[name="keywords"]') as HTMLInputElement, "gauss law");
			clickButton(dialog, "Save");
			await flush();
			await flush();

			assert.equal(
				getTreeRows(h.handles).find((row) => row.key === "IMO:imo-alg-poly")?.cells?.coverage,
				"Partial (1 prop · 0 chains)",
			);
			assert.ok(h.app.querySelector(".os-inspector")?.textContent?.includes("Gauss's Law"));
			assert.ok(h.app.querySelector(".os-inspector")?.textContent?.includes("Match keywords: gauss law"));

			// badInput on Solo budget in Add dialog must surface inline alert instead of falling back silently.
			const callsBeforeBadAdd = h.calls.length;
			clickButton(h.app, "Add root topic");
			await flush();
			dialog = h.document.querySelector("[role=dialog]")!;
			setFieldValue(dialog.querySelector('input[name="title"]') as HTMLInputElement, "Bad Input Test");
			const addBudgetInput = dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement;
			addBudgetInput.value = "";
			Object.defineProperty(addBudgetInput, "validity", {
				value: { badInput: true },
				configurable: true,
			});
			clickButton(dialog, "Save");
			await flush();
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /solo minutes/i);
			assert.equal(h.calls.length, callsBeforeBadAdd, "badInput must reject before calling backend");
			clickButton(dialog, "Cancel");
			await flush();

			// badInput on Solo budget in Annotate dialog must also surface inline alert.
			const callsBeforeBadAnnotate = h.calls.length;
			clickButton(h.app.querySelector('[data-fixture-row="IMO:imo-alg-poly"]')!, "Topic actions");
			await flush();
			clickButton(h.document.querySelector("[role=menu]")!, "Annotate");
			await flush();
			dialog = h.document.querySelector("[role=dialog]")!;
			const annotateBudgetInput = dialog.querySelector('input[name="soloMinutes"]') as HTMLInputElement;
			annotateBudgetInput.value = "";
			Object.defineProperty(annotateBudgetInput, "validity", {
				value: { badInput: true },
				configurable: true,
			});
			clickButton(dialog, "Save");
			await flush();
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /solo minutes/i);
			assert.equal(h.calls.length, callsBeforeBadAnnotate);
			clickButton(dialog, "Cancel");
			await flush();
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("surfaces a visible role=status notice banner when a corrupt store is restored from .bak", async () => {
		const dataDir = makeTempDir();
		const seed = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await seed.mountSettings();
			const trackRow = getSettingsRows(seed.handles).find((row) => row.key === "defaultTrack");
			assert.ok(trackRow && trackRow.type === "dropdown");
			await trackRow.onChange("IPhO");
			await flush();
		} finally {
			await seed.disposeAll();
		}

		// Corrupt settings.json while settings.json.bak (rev 1, IMO) is valid.
		fs.writeFileSync(path.join(dataDir, "settings.json"), "{ corrupt", "utf8");

		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			assert.equal((h.app.querySelector(".os-workspace") as HTMLElement).hidden, false);
			const statusBanner = h.app.querySelector("[role=status]") as HTMLElement | null;
			assert.ok(statusBanner);
			assert.equal(statusBanner.hidden, false);
			assert.match(statusBanner.textContent ?? "", /settings\.json.*settings\.json\.bak.*corrupt-/);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("surfaces clear recovery errors for corrupt or unsupported stores without resetting files and recovers on Retry", async () => {
		const dataDir = makeTempDir();
		const seed = await createEndToEndHarness({ dataDirectory: dataDir });
		await seed.disposeAll();

		const syllabusPath = path.join(dataDir, "syllabus.json");
		const validBackup = fs.readFileSync(syllabusPath, "utf8");
		const unsupportedPayload = JSON.stringify({ version: 99, revision: 1, value: {} });
		fs.writeFileSync(syllabusPath, unsupportedPayload, "utf8");

		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			await h.mountSettings();

			const studioAlert = h.app.querySelector("[role=alert]");
			assert.ok(studioAlert?.textContent?.includes("syllabus.json"));
			assert.equal((h.app.querySelector(".os-workspace") as HTMLElement).hidden, true);

			const settingsAlert = h.settingsRoot.querySelector("[role=alert]");
			assert.ok(settingsAlert?.textContent?.includes("syllabus.json"));
			assert.equal(
				fs.readFileSync(syllabusPath, "utf8"),
				unsupportedPayload,
				"corrupt or unsupported store must remain byte-for-byte intact",
			);

			fs.writeFileSync(syllabusPath, validBackup, "utf8");
			clickButton(h.app, "Retry");
			await flush();
			await flush();

			assert.equal((h.app.querySelector(".os-workspace") as HTMLElement).hidden, false);
			assert.ok(h.app.textContent?.includes(TRACK_PROFILES.IMO.name));
			assert.equal(h.settingsRoot.querySelector("[role=alert]")?.textContent?.trim(), "");
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("cleanly unregisters everything, disposes all widget handles, and preserves data on disable", async () => {
		const dataDir = makeTempDir();
		const h = await createEndToEndHarness({ dataDirectory: dataDir });
		try {
			await h.mountStudio();
			await h.mountSettings();
			assert.ok(h.handles.length > 0);

			await h.disposeAll();

			assert.equal(h.registeredViews.size, 0);
			assert.equal(h.registeredActions.size, 0);
			assert.equal(h.placedActions.size, 0);
			assert.equal(h.registeredSettingsMount, null);
			assert.equal(h.notificationListeners.size, 0);
			assert.equal(h.resyncListeners.size, 0);
			assert.equal(h.appEventListeners.size, 0);
			assert.equal(
				h.handles.every((handle) => handle.disposed),
				true,
				"every mounted widget handle must be disposed on disable",
			);
			assert.equal(fs.existsSync(path.join(dataDir, "syllabus.json")), true);
			assert.equal(fs.existsSync(path.join(dataDir, "settings.json")), true);
		} finally {
			cleanupDir(dataDir);
		}
	});
});
