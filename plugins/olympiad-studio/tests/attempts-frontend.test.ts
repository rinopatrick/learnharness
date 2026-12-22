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
import type { CreateTaskOutput, StudioState } from "../src/protocol.ts";
import {
	beginSketchStroke,
	clearSketchState,
	createSketchState,
	extendSketchStroke,
	finishSketchStroke,
	hasSketchInk,
	undoSketchStroke,
} from "../src/sketch-pad.ts";
import { formatDurationMs } from "../src/ui-helpers.ts";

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
const PNG_1X1_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_PHOTO_DATA_URI = `data:image/png;base64,${PNG_1X1_BASE64}`;
const PNG_SKETCH_DATA_URI =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const SECRET_SOLUTION = "SECRET_ATTEMPT_SPOILER_PROOF_884422";
const SECRET_SCHEME = "SECRET_ATTEMPT_MARKING_SCHEME_551199";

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

	advanceMinutes(minutes: number): void {
		this.currentMs += minutes * MINUTE_MS;
	}

	advanceMs(deltaMs: number): void {
		this.currentMs += deltaMs;
	}
}

function makeTempDir(prefix = "olympiad-studio-attempts-ui-"): string {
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

function createPoisonedWorkerService(): PluginWorkerService {
	return {
		register: () => () => {},
		list: () => [],
		start() {
			throw new Error("Forbidden workers.start during Solo Attempt flow");
		},
		get() {
			throw new Error("Forbidden workers.get during Solo Attempt flow");
		},
		subscribe() {
			throw new Error("Forbidden workers.subscribe during Solo Attempt flow");
		},
		wait() {
			throw new Error("Forbidden workers.wait during Solo Attempt flow");
		},
		cancel() {
			throw new Error("Forbidden workers.cancel during Solo Attempt flow");
		},
		dispose: async () => {},
	};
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

async function createAttemptHarness(options: { dataDirectory: string; clock: FakeClock }) {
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

	const calls: Array<{ operation: string; input: unknown }> = [];
	const handles: TrackedHandle[] = [];
	let markdownUpdateCalls = 0;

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
			catalog() {
				throw new Error("Forbidden inference.catalog during Solo Attempt flow");
			},
			stream() {
				throw new Error("Forbidden inference.stream during Solo Attempt flow");
			},
			complete() {
				throw new Error("Forbidden inference.complete during Solo Attempt flow");
			},
		},
		agents: new Proxy({} as PluginBackendContext["agents"], {
			get(_target, prop) {
				throw new Error(`Forbidden agents.${String(prop)} during Solo Attempt flow`);
			},
		}),
		workers: createPoisonedWorkerService(),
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
		(globalThis as unknown as { FileReader?: unknown }).FileReader = prevFileReader;
	}

	return {
		document,
		app,
		calls,
		handles,
		registeredViews,
		registeredActions,
		placedActions,
		notificationListeners,
		resyncListeners,
		appEventListeners,
		get createObjectUrlCalls() {
			return createObjectUrlCalls;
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

function attachFakeFile(input: HTMLInputElement, file: FakeFileInput): void {
	Object.defineProperty(input, "files", {
		value: [file],
		configurable: true,
	});
	const ctor = input.ownerDocument.defaultView?.Event ?? Event;
	input.dispatchEvent(new ctor("change", { bubbles: true }));
}

function dispatchCanvasEvent(
	canvas: HTMLCanvasElement,
	type: string,
	coords: { clientX: number; clientY: number; pointerId?: number; button?: number },
): void {
	const ctor = canvas.ownerDocument.defaultView?.Event ?? Event;
	const event = new ctor(type, { bubbles: true });
	Object.assign(event, coords);
	canvas.dispatchEvent(event);
}

function spyInputValueSets(
	element: HTMLInputElement | HTMLTextAreaElement,
): { count: () => number; restore: () => void } {
	let proto: object | null = Object.getPrototypeOf(element);
	let desc: PropertyDescriptor | undefined;
	while (proto && !desc) {
		desc = Object.getOwnPropertyDescriptor(proto, "value");
		if (!desc) proto = Object.getPrototypeOf(proto);
	}
	assert.ok(desc?.get && desc?.set, "Expected value accessor on input prototype");
	let sets = 0;
	const origGet = desc.get;
	const origSet = desc.set;
	Object.defineProperty(element, "value", {
		configurable: true,
		get() {
			return origGet.call(this);
		},
		set(next: string) {
			sets += 1;
			origSet.call(this, next);
		},
	});
	return {
		count: () => sets,
		restore: () => {
			delete (element as unknown as Record<string, unknown>).value;
		},
	};
}

function switchSection(app: HTMLElement, section: "syllabus" | "tasks" | "attempt"): void {
	const btn = app.querySelector(`[data-segment-value="${section}"]`) as HTMLButtonElement | null;
	assert.ok(btn, `Expected section switcher button "${section}"`);
	btn.click();
}

function readTimerValue(app: HTMLElement, key: "active" | "wall" | "budget" | "remaining"): string {
	const node = app.querySelector(`[data-os-timer="${key}"]`);
	assert.ok(node, `Expected timer metric "${key}"`);
	return node.textContent?.trim() ?? "";
}

describe("Solo Attempt UI pure helpers (formatDurationMs & sketch stroke model)", () => {
	test("formats non-negative durations as HH:MM:SS and clamps negative/non-finite values", () => {
		assert.equal(formatDurationMs(0), "00:00:00");
		assert.equal(formatDurationMs(-5000), "00:00:00");
		assert.equal(formatDurationMs(Number.NaN), "00:00:00");
		assert.equal(formatDurationMs(15 * 60_000), "00:15:00");
		assert.equal(formatDurationMs((3600 + 5 * 60 + 9) * 1000), "01:05:09");
		assert.equal(formatDurationMs((100 * 3600 + 2 * 60 + 3) * 1000), "100:02:03");
	});

	test("manages immutable sketch stroke lifecycle with begin, extend, finish, undo, clear, and ink detection", () => {
		let state = createSketchState();
		assert.equal(hasSketchInk(state), false);

		state = beginSketchStroke(state, { x: 10, y: 20 }, "#111827", 2);
		assert.equal(hasSketchInk(state), true);
		state = extendSketchStroke(state, { x: 30, y: 40 });
		state = finishSketchStroke(state);
		assert.equal(state.activeStroke, null);
		assert.equal(state.strokes.length, 1);
		assert.deepEqual(state.strokes[0]?.points, [
			{ x: 10, y: 20 },
			{ x: 30, y: 40 },
		]);

		state = beginSketchStroke(state, { x: 50, y: 60 }, "#dc2626", 6);
		state = finishSketchStroke(state);
		assert.equal(state.strokes.length, 2);

		state = undoSketchStroke(state);
		assert.equal(state.strokes.length, 1);
		assert.equal(hasSketchInk(state), true);

		state = clearSketchState();
		assert.equal(state.strokes.length, 0);
		assert.equal(hasSketchInk(state), false);
	});
});

describe("Olympiad Studio Solo Attempt workspace UI", () => {
	test("emitted browser bundle contains zero createObjectURL or blob: references", () => {
		const bundle = buildFrontendBundle();
		assert.equal(bundle.includes("createObjectURL"), false);
		assert.equal(bundle.includes("blob:"), false);
	});

	test("launches silent Flexible Solo Attempt on IMO task with live LaTeX preview and observations log", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const h = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Cyclic Sum Inequality",
				statement: "Prove that for positive reals, $\\sum_{\\text{cyc}} \\frac{a}{b+c} \\ge \\frac{3}{2}$.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: { referenceSolution: SECRET_SOLUTION },
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();

			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.equal(attemptSection.hidden, false);
			assert.ok(attemptSection.textContent?.includes("Cyclic Sum Inequality"));
			assert.ok(attemptSection.textContent?.includes("Blind solo"));
			assert.ok(attemptSection.textContent?.includes("Solo Attempt"));
			assert.ok(
				attemptSection.textContent?.includes(
					"Solo mode — AI coach remains silent until you explicitly request a hint or submit for critique.",
				),
			);
			assert.equal(h.document.documentElement.outerHTML.includes(SECRET_SOLUTION), false);

			const latexText = "Try Cauchy-Schwarz: $$\\sum_{k=1}^n k^2 = \\frac{n(n+1)(2n+1)}{6}$$";
			const scratchpad = attemptSection.querySelector(
				'textarea[name="attemptScratchpad"]',
			) as HTMLTextAreaElement;
			setFieldValue(scratchpad, latexText);

			const previewNode = attemptSection.querySelector(".os-scratchpad-preview [data-host-markdown]");
			assert.equal(previewNode?.textContent, latexText);

			const previewBtn = attemptSection.querySelector('[data-segment-value="preview"]') as HTMLButtonElement;
			previewBtn.click();
			await flush();
			assert.equal((scratchpad.parentElement as HTMLElement).hidden, true);
			const splitBtn = attemptSection.querySelector('[data-segment-value="split"]') as HTMLButtonElement;
			splitBtn.click();
			await flush();
			assert.equal((scratchpad.parentElement as HTMLElement).hidden, false);

			clock.advanceMinutes(3);
			setFieldValue(
				attemptSection.querySelector('select[name="observationKind"]') as HTMLSelectElement,
				"dead_end",
			);
			setFieldValue(
				attemptSection.querySelector('textarea[name="observationText"]') as HTMLTextAreaElement,
				"Direct AM-GM loses homogeneity margin.",
			);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			const obsItem = attemptSection.querySelector(".os-observation-item") as HTMLElement | null;
			assert.ok(obsItem);
			assert.ok(obsItem.textContent?.includes("Dead end"));
			assert.ok(obsItem.textContent?.includes("00:03:00"));
			assert.ok(obsItem.textContent?.includes("Direct AM-GM loses homogeneity margin."));

			assert.equal(
				scratchpad.value,
				latexText,
				"Background update must not clobber dirty unsaved scratchpad edits.",
			);

			const diskAfterAdd = JSON.parse(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8")) as {
				value: Array<{ observations: Array<{ text: string }> }>;
			};
			assert.equal(diskAfterAdd.value[0]?.observations.length, 1);

			clickButton(obsItem, "Remove");
			await settleUi();
			assert.equal(attemptSection.querySelectorAll(".os-observation-item").length, 0);

			const diskAfterRemove = JSON.parse(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8")) as {
				value: Array<{ observations: Array<{ text: string }> }>;
			};
			assert.equal(diskAfterRemove.value[0]?.observations.length, 0);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("persists Flexible Pause/Resume active vs wall time, draft, and observations across simulated reload", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const scratchText = "Reduction via Ravi substitution: $a=y+z, b=z+x, c=x+y$.";

		const first = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Triangle Inequality Reload Test",
				statement: "Prove the geometric triangle inequality.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: initial.revisions.tasks,
			});

			await first.mountStudio();
			switchSection(first.app, "tasks");
			await settleUi();
			clickButton(first.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = first.app.querySelector(".os-section-attempt") as HTMLElement;
			setFieldValue(
				attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement,
				scratchText,
			);
			setFieldValue(
				attemptSection.querySelector('textarea[name="observationText"]') as HTMLTextAreaElement,
				"Ravi substitution removes triangle constraints.",
			);
			clickButton(attemptSection, "Log entry");
			await settleUi();

			clock.advanceMinutes(15);
			clickButton(attemptSection, "Pause");
			await settleUi();

			assert.equal(readTimerValue(first.app, "active"), "00:15:00");
			assert.equal(readTimerValue(first.app, "wall"), "00:15:00");
			assert.ok(findButton(attemptSection, "Resume"));
		} finally {
			await first.disposeAll();
		}

		clock.advanceMinutes(45);

		const second = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			await second.mountStudio();
			switchSection(second.app, "tasks");
			await settleUi();
			assert.ok(second.app.textContent?.includes("In progress · Flexible · Paused"));
			clickButton(second.app, "Resume Solo Attempt");
			await settleUi();

			const attemptSection = second.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.equal(readTimerValue(second.app, "active"), "00:15:00");
			assert.equal(readTimerValue(second.app, "wall"), "01:00:00");
			assert.equal(
				(attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement).value,
				scratchText,
			);
			assert.equal(
				attemptSection.querySelector(".os-scratchpad-preview [data-host-markdown]")?.textContent,
				scratchText,
			);
			assert.ok(attemptSection.textContent?.includes("Ravi substitution removes triangle constraints."));

			clickButton(attemptSection, "Resume");
			await settleUi();
			assert.ok(findButton(attemptSection, "Pause"));

			clock.advanceMinutes(10);
			second.triggerResync();
			await settleUi();

			assert.equal(readTimerValue(second.app, "active"), "00:25:00");
			assert.equal(readTimerValue(second.app, "wall"), "01:10:00");
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("disables Pause in Strict Timed mode and surfaces role=alert budget-elapsed banner with overtime", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		const first = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T1",
				title: "Strict Timed Parity Sprint",
				statement: "Solve the parity invariant within the 20 minute T1 budget.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: initial.revisions.tasks,
			});

			await first.mountStudio();
			switchSection(first.app, "tasks");
			await settleUi();

			const strictCheckbox = first.app.querySelector('input[name="strictTimed"]') as HTMLInputElement;
			assert.ok(strictCheckbox);
			strictCheckbox.checked = true;
			clickButton(first.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = first.app.querySelector(".os-section-attempt") as HTMLElement;
			const pauseBtn = findButton(attemptSection, "Pause");
			assert.equal(pauseBtn.disabled, true);
			assert.ok(attemptSection.textContent?.includes("Strict Timed — pause disabled"));
			assert.equal(attemptSection.querySelector('.os-budget-alert [role="alert"]'), null);
			assert.equal((attemptSection.querySelector(".os-budget-alert") as HTMLElement).hidden, true);
			assert.equal(readTimerValue(first.app, "budget"), "00:20:00");

			clock.advanceMinutes(25);
			first.triggerResync();
			await settleUi();

			const liveAlert = attemptSection.querySelector('.os-budget-alert .os-budget-alert-text[role="alert"]');
			const overtimeReadout = attemptSection.querySelector(".os-budget-alert .os-budget-overtime");
			assert.ok(liveAlert);
			assert.ok(overtimeReadout);
			assert.equal(liveAlert.textContent, "Target Tier time budget elapsed.");
			assert.equal(overtimeReadout.getAttribute("role"), null);
			assert.equal(overtimeReadout.textContent, " (+00:05:00 overtime)");

			clock.advanceMinutes(1);
			first.triggerResync();
			await settleUi();

			assert.equal(
				attemptSection.querySelector('.os-budget-alert .os-budget-alert-text[role="alert"]'),
				liveAlert,
			);
			assert.equal(
				liveAlert.textContent,
				"Target Tier time budget elapsed.",
				"role=alert announcement text must remain static while overtime ticks.",
			);
			assert.equal(overtimeReadout.textContent, " (+00:06:00 overtime)");
		} finally {
			await first.disposeAll();
		}

		const second = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			await second.mountStudio();
			switchSection(second.app, "attempt");
			await settleUi();

			const attemptSection = second.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.equal(findButton(attemptSection, "Pause").disabled, true);
			assert.equal(readTimerValue(second.app, "active"), "00:26:00");
			assert.equal(readTimerValue(second.app, "wall"), "00:26:00");
			assert.equal(readTimerValue(second.app, "remaining"), "+00:06:00");
			const reloadAlert = attemptSection.querySelector('.os-budget-alert .os-budget-alert-text[role="alert"]');
			const reloadOvertime = attemptSection.querySelector(".os-budget-alert .os-budget-overtime");
			assert.ok(reloadAlert);
			assert.equal(reloadAlert.textContent, "Target Tier time budget elapsed.");
			assert.equal(reloadOvertime?.textContent, " (+00:06:00 overtime)");
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("captures CSP-safe photos and lightweight vector sketches with empty-ink guard, Undo/Clear, zero blob: URLs, and reload persistence", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		const first = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "Radical Axis Geometry Proof",
				statement: "Let $\\omega_1, \\omega_2$ intersect at $A, B$. Prove radical center concurrency.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: initial.revisions.tasks,
			});

			await first.mountStudio();
			switchSection(first.app, "tasks");
			await settleUi();
			clickButton(first.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = first.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.ok(attemptSection.textContent?.includes("Handwritten proof & geometry sketches"));

			const photoInput = attemptSection.querySelector('input[name="attemptPhotoFile"]') as HTMLInputElement;
			attachFakeFile(photoInput, {
				name: "bad.svg",
				type: "image/svg+xml",
				size: 120,
				dataUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
			});
			await settleUi();
			assert.match(
				attemptSection.querySelector(".os-attempt-media-section [role=alert]")?.textContent ?? "",
				/Unsupported attachment type/i,
			);
			assert.equal(attemptSection.querySelectorAll("img.os-attempt-media-img").length, 0);

			const inlineCaptionInput = attemptSection.querySelector(
				'input[name="attachmentCaption"]',
			) as HTMLInputElement;
			setFieldValue(inlineCaptionInput, "Handwritten page 1");
			attachFakeFile(photoInput, {
				name: "proof-page-1.png",
				type: "image/png",
				size: 128,
				dataUrl: PNG_PHOTO_DATA_URI,
			});
			await settleUi();

			assert.equal(first.createObjectUrlCalls, 0);
			assert.equal(attemptSection.querySelectorAll("img.os-attempt-media-img").length, 1);

			setFieldValue(inlineCaptionInput, "Radical axis sketch");
			clickButton(attemptSection, "Capture sketch...");
			await settleUi();
			const dialog = first.document.querySelector("[role=dialog]") as HTMLElement;
			assert.ok(dialog);
			const sketchCaptionInput = dialog.querySelector('input[name="sketchCaption"]') as HTMLInputElement;
			assert.equal(sketchCaptionInput.value, "Radical axis sketch");

			clickButton(dialog, "Save sketch");
			await settleUi();
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /at least one stroke/i);
			assert.ok(first.document.querySelector("[role=dialog]"));

			const canvas = dialog.querySelector("canvas.os-sketch-canvas") as HTMLCanvasElement;
			assert.ok(canvas);
			const blueSwatch = dialog.querySelector('[data-sketch-color="#1d4ed8"]') as HTMLButtonElement;
			blueSwatch.click();
			setFieldValue(dialog.querySelector('select[name="sketchWidth"]') as HTMLSelectElement, "4");

			dispatchCanvasEvent(canvas, "pointerdown", { clientX: 10, clientY: 10, pointerId: 9, button: 2 });
			dispatchCanvasEvent(canvas, "pointermove", { clientX: 50, clientY: 50, pointerId: 9, button: 2 });
			dispatchCanvasEvent(canvas, "pointerup", { clientX: 50, clientY: 50, pointerId: 9, button: 2 });
			dispatchCanvasEvent(canvas, "mousedown", { clientX: 10, clientY: 10, button: 2 });
			dispatchCanvasEvent(canvas, "mouseup", { clientX: 50, clientY: 50, button: 2 });
			assert.equal(canvas.dataset.osStrokeCount, "0");

			dispatchCanvasEvent(canvas, "pointerdown", { clientX: 20, clientY: 30, pointerId: 1, button: 0 });
			dispatchCanvasEvent(canvas, "pointermove", { clientX: 100, clientY: 120, pointerId: 1, button: 0 });
			dispatchCanvasEvent(canvas, "pointerup", { clientX: 100, clientY: 120, pointerId: 99, button: 0 });
			dispatchCanvasEvent(canvas, "pointerdown", { clientX: 5, clientY: 5, pointerId: 98, button: 0 });
			assert.equal(
				canvas.dataset.osStrokeCount,
				"1",
				"Mismatched pointerId pointerup must not terminate the active stroke.",
			);
			dispatchCanvasEvent(canvas, "pointermove", { clientX: 140, clientY: 160, pointerId: 1, button: 0 });
			dispatchCanvasEvent(canvas, "pointerup", { clientX: 140, clientY: 160, pointerId: 1, button: 0 });
			dispatchCanvasEvent(canvas, "mousedown", { clientX: 20, clientY: 30, button: 0 });
			dispatchCanvasEvent(canvas, "mouseup", { clientX: 20, clientY: 30, button: 0 });
			assert.equal(canvas.dataset.osStrokeCount, "1");

			dispatchCanvasEvent(canvas, "pointerdown", { clientX: 200, clientY: 100, pointerId: 2, button: 0 });
			dispatchCanvasEvent(canvas, "pointermove", { clientX: 300, clientY: 200, pointerId: 2, button: 0 });
			dispatchCanvasEvent(canvas, "pointerup", { clientX: 300, clientY: 200, pointerId: 2, button: 0 });
			assert.equal(canvas.dataset.osStrokeCount, "2");

			clickButton(dialog, "Undo");
			await flush();
			assert.equal(canvas.dataset.osStrokeCount, "1");

			clickButton(dialog, "Clear");
			await flush();
			assert.equal(canvas.dataset.osStrokeCount, "0");

			clickButton(dialog, "Save sketch");
			await settleUi();
			assert.match(dialog.querySelector("[role=alert]")?.textContent ?? "", /at least one stroke/i);

			dispatchCanvasEvent(canvas, "pointerdown", { clientX: 40, clientY: 50, pointerId: 3, button: 0 });
			dispatchCanvasEvent(canvas, "pointermove", { clientX: 240, clientY: 220, pointerId: 3, button: 0 });
			dispatchCanvasEvent(canvas, "pointerup", { clientX: 240, clientY: 220, pointerId: 3, button: 0 });
			assert.equal(canvas.dataset.osStrokeCount, "1");

			(canvas as unknown as { toDataURL: (type?: string) => string }).toDataURL = (type?: string) => {
				assert.equal(type, "image/png");
				return PNG_SKETCH_DATA_URI;
			};
			clickButton(dialog, "Save sketch");
			await settleUi();
			assert.equal(first.document.querySelector("[role=dialog]"), null);
			assert.equal(inlineCaptionInput.value, "");

			const afterSketchState = await first.callBackend<StudioState>("get-state");
			const activeAttemptId = afterSketchState.attempts[0]?.id;
			assert.ok(activeAttemptId);
			await first.callBackend("add-attempt-attachment", {
				attemptId: activeAttemptId,
				kind: "sketch",
				src: "/sketches/radical-center.png",
				mimeType: "image/png",
				caption: "Same-origin relative diagram",
				expectedRevision: afterSketchState.revisions.attempts,
			});
			await settleUi();

			const imgs = [...attemptSection.querySelectorAll<HTMLImageElement>("img.os-attempt-media-img")];
			assert.equal(imgs.length, 3);
			assert.equal(imgs[0]?.src, PNG_PHOTO_DATA_URI);
			assert.equal(imgs[1]?.src, PNG_SKETCH_DATA_URI);
			assert.equal(imgs[2]?.src, "/sketches/radical-center.png");
			assert.equal(first.document.documentElement.outerHTML.includes("blob:"), false);
			assert.equal(first.createObjectUrlCalls, 0);

			const firstCard = attemptSection.querySelector(".os-attempt-media-card") as HTMLElement;
			clickButton(firstCard, "Inspect");
			await settleUi();
			const inspectDialog = first.document.querySelector("[role=dialog]") as HTMLElement;
			assert.ok(inspectDialog.querySelector("img.os-attempt-media-full"));
			clickButton(inspectDialog, "Close");
			await settleUi();
			assert.equal(first.document.querySelector("[role=dialog]"), null);

			const rawAttemptsDisk = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			assert.equal(rawAttemptsDisk.includes("blob:"), false);
		} finally {
			await first.disposeAll();
		}

		const second = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			await second.mountStudio();
			switchSection(second.app, "attempt");
			await settleUi();

			const attemptSection = second.app.querySelector(".os-section-attempt") as HTMLElement;
			const imgs = [...attemptSection.querySelectorAll<HTMLImageElement>("img.os-attempt-media-img")];
			assert.equal(imgs.length, 3);
			assert.equal(imgs[0]?.src, PNG_PHOTO_DATA_URI);
			assert.equal(imgs[1]?.src, PNG_SKETCH_DATA_URI);
			assert.equal(imgs[2]?.src, "/sketches/radical-center.png");
			assert.ok(attemptSection.textContent?.includes("Handwritten page 1"));
			assert.ok(attemptSection.textContent?.includes("Radical axis sketch"));
			assert.ok(attemptSection.textContent?.includes("Same-origin relative diagram"));
			assert.equal(second.document.documentElement.outerHTML.includes("blob:"), false);
			assert.equal(second.createObjectUrlCalls, 0);
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("navigates IPhO multi-subpart workspace, preserves unsaved edits across tabs, and persists structured answers across reload", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);

		const first = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await first.callBackend<StudioState>("get-state");
			await first.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "Rolling Cylinder Mechanics",
				statement: "A uniform cylinder of mass $m$ and radius $R$ rolls without slipping.",
				subparts: [
					{ id: "part-a1", label: "A.1", prompt: "Derive linear acceleration $a$.", maxPoints: 4 },
					{ id: "part-a2", label: "A.2", prompt: "Derive static friction force $f_s$.", maxPoints: 3 },
					{ id: "part-b1", label: "B.1", prompt: "Find minimum coefficient $\\mu_s$.", maxPoints: 3 },
				],
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: initial.revisions.tasks,
			});

			await first.mountStudio();
			switchSection(first.app, "tasks");
			await settleUi();
			clickButton(first.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = first.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.ok(attemptSection.textContent?.includes("Derivations, diagrams & sketches"));

			const tablist = attemptSection.querySelector('[role="tablist"]');
			assert.ok(tablist);
			const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			assert.equal(tabs.length, 3);
			assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");
			assert.equal(findButton(attemptSection, "Previous part").disabled, true);
			assert.equal(findButton(attemptSection, "Next part").disabled, false);

			const derivationInput = attemptSection.querySelector(
				'textarea[name="subpartDerivation"]',
			) as HTMLTextAreaElement;
			const finalAnswerInput = attemptSection.querySelector(
				'input[name="subpartFinalAnswer"]',
			) as HTMLInputElement;
			const unitsInput = attemptSection.querySelector('input[name="subpartUnits"]') as HTMLInputElement;

			const a1Derivation = "Using $I = \\frac{1}{2}mR^2$, $$a = \\frac{2}{3} g \\sin\\theta$$.";
			setFieldValue(derivationInput, a1Derivation);
			setFieldValue(finalAnswerInput, "(2/3) g sin(theta)");
			setFieldValue(unitsInput, "m/s^2");

			const subpartPreview = attemptSection.querySelector(
				".os-subpart-derivation-grid [data-host-markdown]",
			);
			assert.equal(subpartPreview?.textContent, a1Derivation);

			clickButton(attemptSection, "Next part");
			await flush();
			assert.equal(tabs[1]?.getAttribute("aria-selected"), "true");
			assert.ok(attemptSection.querySelector(".os-subpart-prompt")?.textContent?.includes("static friction"));

			const a2Derivation = "From torque balance, $$f_s = \\frac{1}{3} m g \\sin\\theta$$.";
			setFieldValue(derivationInput, a2Derivation);
			setFieldValue(finalAnswerInput, "(1/3) m g sin(theta)");
			setFieldValue(unitsInput, "N");

			tabs[0]!.click();
			await flush();
			assert.equal(derivationInput.value, a1Derivation);
			assert.equal(finalAnswerInput.value, "(2/3) g sin(theta)");
			assert.equal(unitsInput.value, "m/s^2");

			const derivationSpy = spyInputValueSets(derivationInput);
			const finalAnswerSpy = spyInputValueSets(finalAnswerInput);
			const unitsSpy = spyInputValueSets(unitsInput);
			const mdUpdatesBeforeSave = first.markdownUpdateCalls;

			clickButton(attemptSection, "Save draft");
			await settleUi();
			first.triggerResync();
			await settleUi();

			assert.equal(
				derivationSpy.count(),
				0,
				"Autosave and resync must not re-assign unchanged sub-part derivation input.",
			);
			assert.equal(
				finalAnswerSpy.count(),
				0,
				"Autosave and resync must not re-assign unchanged sub-part final answer input.",
			);
			assert.equal(
				unitsSpy.count(),
				0,
				"Autosave and resync must not re-assign unchanged sub-part units input.",
			);
			assert.equal(
				first.markdownUpdateCalls,
				mdUpdatesBeforeSave,
				"Unchanged syncs must not re-invoke mountMarkdown.update.",
			);
			derivationSpy.restore();
			finalAnswerSpy.restore();
			unitsSpy.restore();

			tabs[2]!.click();
			await flush();
			assert.equal(findButton(attemptSection, "Next part").disabled, true);
		} finally {
			await first.disposeAll();
		}

		const second = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			await second.mountStudio();
			switchSection(second.app, "attempt");
			await settleUi();

			const attemptSection = second.app.querySelector(".os-section-attempt") as HTMLElement;
			const tabs = [...attemptSection.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
			assert.equal(tabs.length, 3);
			assert.equal(tabs[0]?.querySelector(".os-subpart-dot")?.getAttribute("data-drafted"), "true");
			assert.equal(tabs[1]?.querySelector(".os-subpart-dot")?.getAttribute("data-drafted"), "true");
			assert.equal(tabs[2]?.querySelector(".os-subpart-dot")?.getAttribute("data-drafted"), "false");

			const derivationInput = attemptSection.querySelector(
				'textarea[name="subpartDerivation"]',
			) as HTMLTextAreaElement;
			const finalAnswerInput = attemptSection.querySelector(
				'input[name="subpartFinalAnswer"]',
			) as HTMLInputElement;
			const unitsInput = attemptSection.querySelector('input[name="subpartUnits"]') as HTMLInputElement;

			assert.ok(derivationInput.value.includes("\\frac{2}{3} g \\sin\\theta"));
			assert.equal(finalAnswerInput.value, "(2/3) g sin(theta)");
			assert.equal(unitsInput.value, "m/s^2");

			tabs[1]!.click();
			await flush();
			assert.ok(attemptSection.querySelector(".os-subpart-prompt")?.textContent?.includes("static friction"));
			assert.ok(derivationInput.value.includes("\\frac{1}{3} m g \\sin\\theta"));
			assert.equal(finalAnswerInput.value, "(1/3) m g sin(theta)");
			assert.equal(unitsInput.value, "N");
		} finally {
			await second.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("tags re_attempt_after_solution after Spoiler Lock unlock, atomically completes to read-only state, and disposes cleanly", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const h = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			const created1 = await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Spoiler Provenance Task",
				statement: "Find all integer solutions to $x^2 - 2y^2 = 1$.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: initial.revisions.tasks,
			});
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T2",
				title: "Second Active Task For Teardown",
				statement: "Count lattice paths under the diagonal.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: created1.state.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();

			clickButton(h.app, "Unlock solution & marking scheme...");
			await settleUi();
			let dialog = h.document.querySelector("[role=dialog]") as HTMLElement;
			clickButton(dialog, "Continue to final confirmation");
			await settleUi();
			clickButton(dialog, "Reveal solution permanently");
			await settleUi();

			assert.ok(
				h.app
					.querySelector(".os-task-detail")
					?.textContent?.includes("Next attempt records as: re-attempt (after solution)"),
			);

			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.ok(attemptSection.textContent?.includes("Re-attempt (after solution)"));

			clock.advanceMinutes(12);
			const finalDraft = "Pell recurrence $(x_k, y_k) = (3 + 2\\sqrt{2})^k$.";
			setFieldValue(
				attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement,
				finalDraft,
			);

			clickButton(attemptSection, "Complete attempt...");
			await settleUi();
			dialog = h.document.querySelector("[role=dialog]") as HTMLElement;
			setFieldValue(dialog.querySelector('select[name="completionOutcome"]') as HTMLSelectElement, "solved");
			setFieldValue(
				dialog.querySelector('textarea[name="completionNotes"]') as HTMLTextAreaElement,
				"Clean induction after reviewing Pell structure.",
			);
			clickButton(dialog, "Complete attempt");
			await settleUi();
			assert.equal(h.document.querySelector("[role=dialog]"), null);

			assert.ok(attemptSection.textContent?.includes("Completed · Solved"));
			assert.ok(attemptSection.textContent?.includes("00:12:00"));
			assert.ok(attemptSection.textContent?.includes("Clean induction after reviewing Pell structure."));
			const readonlyScratchpad = attemptSection.querySelector(
				'textarea[name="attemptScratchpad"]',
			) as HTMLTextAreaElement;
			assert.equal(readonlyScratchpad.disabled, true);
			assert.equal(readonlyScratchpad.value, finalDraft);

			const persistedDisk = JSON.parse(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8")) as {
				value: Array<{ provenance: string; status: string; outcome: string; scratchpad: string }>;
			};
			assert.equal(persistedDisk.value[0]?.provenance, "re_attempt_after_solution");
			assert.equal(persistedDisk.value[0]?.status, "completed");
			assert.equal(persistedDisk.value[0]?.outcome, "solved");
			assert.equal(persistedDisk.value[0]?.scratchpad, finalDraft);

			switchSection(h.app, "tasks");
			await settleUi();
			const historyRow = h.app.querySelector(".os-attempt-history-row") as HTMLElement | null;
			assert.ok(historyRow);
			assert.ok(historyRow.textContent?.includes("Re-attempt (after solution)"));
			assert.ok(historyRow.textContent?.includes("Solved"));

			const secondTaskRow = [...h.app.querySelectorAll<HTMLButtonElement>(".os-task-row")].find((btn) =>
				btn.textContent?.includes("Second Active Task For Teardown"),
			);
			assert.ok(secondTaskRow);
			secondTaskRow.click();
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			clickButton(h.app.querySelector(".os-section-attempt")!, "Capture sketch...");
			await settleUi();
			assert.ok(h.handles.some((item) => item.kind === "markdown" && !item.disposed));
			assert.ok(h.handles.some((item) => item.kind === "dialog" && !item.disposed));

			await h.disposeAll();
			assert.equal(h.registeredViews.size, 0);
			assert.equal(h.registeredActions.size, 0);
			assert.equal(h.placedActions.size, 0);
			assert.equal(h.notificationListeners.size, 0);
			assert.equal(h.resyncListeners.size, 0);
			assert.equal(h.appEventListeners.size, 0);
			assert.equal(
				h.handles.every((item) => item.disposed),
				true,
				"every mounted handle must be disposed on disable",
			);
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});

	test("flushes dirty unsaved scratchpad on view unmount and hides physics Units field for non-IPhO sub-part tasks", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const h = await createAttemptHarness({ dataDirectory: dataDir, clock });
		try {
			const initial = await h.callBackend<StudioState>("get-state");
			await h.callBackend<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "Multi-Part Number Theory Lemma",
				statement: "Solve both parts for positive integers $n$.",
				subparts: [
					{ id: "part-1", label: "Part 1", prompt: "Show $v_2(n!) < n$.", maxPoints: 3 },
					{ id: "part-2", label: "Part 2", prompt: "Characterize equality cases.", maxPoints: 4 },
				],
				sourceKind: "curated_external",
				originFormat: "markdown",
				expectedRevision: initial.revisions.tasks,
			});

			await h.mountStudio();
			switchSection(h.app, "tasks");
			await settleUi();
			clickButton(h.app, "Start Solo Attempt");
			await settleUi();

			const attemptSection = h.app.querySelector(".os-section-attempt") as HTMLElement;
			assert.equal(
				attemptSection.querySelector('input[name="subpartUnits"]'),
				null,
				"Non-IPhO tasks with sub-parts must omit the physics Units field.",
			);

			const derivationInput = attemptSection.querySelector(
				'textarea[name="subpartDerivation"]',
			) as HTMLTextAreaElement;
			const finalAnswerInput = attemptSection.querySelector(
				'input[name="subpartFinalAnswer"]',
			) as HTMLInputElement;
			setFieldValue(derivationInput, "Legendre formula gives $v_2(n!) = n - s_2(n)$.");
			setFieldValue(finalAnswerInput, "n - s_2(n)");

			const unsavedScratch = "Dirty scratchpad written inside the 1s debounce window before unmount.";
			setFieldValue(
				attemptSection.querySelector('textarea[name="attemptScratchpad"]') as HTMLTextAreaElement,
				unsavedScratch,
			);

			await h.unmountStudio();
			await settleUi();

			const persistedDisk = JSON.parse(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8")) as {
				value: Array<{
					scratchpad: string;
					subpartAnswers: Array<{ subpartId: string; finalAnswer: string; units: string }>;
				}>;
			};
			assert.equal(persistedDisk.value[0]?.scratchpad, unsavedScratch);
			assert.equal(persistedDisk.value[0]?.subpartAnswers[0]?.finalAnswer, "n - s_2(n)");
			assert.equal(persistedDisk.value[0]?.subpartAnswers[0]?.units, "");
		} finally {
			await h.disposeAll();
			cleanupDir(dataDir);
		}
	});
});
