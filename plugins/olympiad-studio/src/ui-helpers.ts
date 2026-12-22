import type {
	PluginButtonProps,
	PluginDialogProps,
	PluginFrontendContext,
	PluginMarkdownProps,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import type { NodeGraphCoverage } from "./coverage.ts";
import {
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	formatNodeSoloMinutesError,
	isValidNodeSoloMinutes,
	type TierId,
	type TrackId,
} from "./domain.ts";
import type { StudioState } from "./protocol.ts";
import {
	MAX_DIAGRAM_BYTES,
	isDiagramMimeType,
	isValidCspImageSrc,
	type DiagramMimeType,
} from "./tasks.ts";

export type StateObserver = (state: StudioState | null, error: string | null) => void;

export interface ButtonController {
	update(props: Partial<PluginButtonProps>): void;
	dispose(): void;
}

export interface RecoveryCardController {
	readonly element: HTMLElement;
	show(message: string): void;
	hide(): void;
}

export interface StudioDialogHelpers {
	body: HTMLElement;
	actions: HTMLElement;
	errorEl: HTMLElement;
	signal: AbortSignal;
	run: (action: () => Promise<void>) => () => Promise<void>;
	setError: (message: string) => void;
	close: () => void;
}

export interface StudioDialogOptions {
	hideDefaultCancel?: boolean;
	onClose?: () => void;
	dialogClassName?: string;
}

let clientRequestSequence = 0;

export function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

export function errorMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

export function lifetime(...parents: AbortSignal[]): AbortController {
	const controller = new AbortController();
	const abort = (): void => controller.abort();
	for (const parent of parents) {
		if (parent.aborted) {
			abort();
		} else {
			parent.addEventListener("abort", abort, { once: true });
		}
	}
	controller.signal.addEventListener(
		"abort",
		() => {
			for (const parent of parents) {
				parent.removeEventListener("abort", abort);
			}
		},
		{ once: true },
	);
	return controller;
}

export function widget<T extends { dispose(): void }>(handle: T, signal: AbortSignal): T {
	if (signal.aborted) {
		handle.dispose();
	} else {
		signal.addEventListener("abort", () => handle.dispose(), { once: true });
	}
	return handle;
}

export function mountButton(
	ui: PluginFrontendContext["ui"],
	parent: HTMLElement,
	label: string,
	action: () => void | Promise<void>,
	signal: AbortSignal,
	options: Partial<Omit<PluginButtonProps, "label" | "onClick">> = {},
): ButtonController {
	const slot = el("span", "os-button");
	parent.append(slot);
	let pending = false;
	let disabled = Boolean(options.disabled);
	const handle = widget(
		ui.mountButton(
			slot,
			{
				label,
				size: "sm",
				variant: "outline",
				...options,
				disabled,
				onClick: async () => {
					if (pending || disabled || signal.aborted) return;
					pending = true;
					handle.update({ disabled: true });
					try {
						await action();
					} finally {
						pending = false;
						if (!signal.aborted) {
							handle.update({ disabled });
						}
					}
				},
			},
			{ signal },
		),
		signal,
	);
	return {
		update(props) {
			if (Object.hasOwn(props, "disabled")) {
				disabled = Boolean(props.disabled);
			}
			handle.update({ ...props, disabled: pending || disabled });
		},
		dispose() {
			handle.dispose();
		},
	};
}

export function mountMarkdownBlock(
	ui: PluginFrontendContext["ui"],
	parent: HTMLElement,
	text: string,
	signal: AbortSignal,
	className = "os-markdown",
): PluginWidgetHandle<PluginMarkdownProps> {
	const slot = el("div", className);
	parent.append(slot);
	if (typeof ui.mountMarkdown === "function") {
		return widget(ui.mountMarkdown(slot, { text }, { signal }), signal);
	}
	const fallback = el("div", "os-markdown-fallback", text);
	slot.append(fallback);
	let disposed = false;
	return widget(
		{
			update(next) {
				if (disposed || next.text === undefined) return;
				fallback.textContent = next.text;
			},
			dispose() {
				if (disposed) return;
				disposed = true;
				slot.replaceChildren();
			},
		},
		signal,
	);
}

export function openStudioDialog(
	ui: PluginFrontendContext["ui"],
	activationSignal: AbortSignal,
	title: string,
	parentSignal: AbortSignal,
	build: (helpers: StudioDialogHelpers) => void,
	options: StudioDialogOptions = {},
): PluginWidgetHandle<PluginDialogProps> {
	let dialogHandle: PluginWidgetHandle<PluginDialogProps> | undefined;
	const rootClass = options.dialogClassName
		? `os-root os-dialog ${options.dialogClassName}`
		: "os-root os-dialog";
	dialogHandle = widget(
		ui.openDialog(
			{
				title,
				...(options.onClose ? { onClose: options.onClose } : {}),
				content: (container, hostSignal) => {
					const scope = lifetime(parentSignal, hostSignal, activationSignal);
					const root = el("div", rootClass);
					const heading = el("h2", "os-dialog-heading", title);
					const body = el("div", "os-dialog");
					const errorEl = el("p", "os-error");
					errorEl.setAttribute("role", "alert");
					const actions = el("div", "os-actions");
					const close = (): void => {
						dialogHandle?.dispose();
					};
					const setError = (message: string): void => {
						if (!scope.signal.aborted) {
							errorEl.textContent = message;
						}
					};
					const run =
						(action: () => Promise<void>) =>
						async (): Promise<void> => {
							if (scope.signal.aborted) return;
							errorEl.textContent = "";
							try {
								await action();
							} catch (cause) {
								if (!scope.signal.aborted) {
									errorEl.textContent = errorMessage(cause);
								}
							}
						};

					root.append(heading, body, errorEl, actions);
					container.append(root);
					build({ body, actions, errorEl, signal: scope.signal, run, setError, close });
					if (!options.hideDefaultCancel) {
						mountButton(ui, actions, "Cancel", close, scope.signal, { variant: "ghost" });
					}

					const initialFocus = body.querySelector<HTMLElement>("input, textarea, select");
					if (initialFocus) {
						initialFocus.focus?.();
					}

					return () => {
						scope.abort();
						root.remove();
					};
				},
			},
			{ signal: parentSignal },
		),
		parentSignal,
	);
	return dialogHandle;
}

export function mountRecoveryCard(
	ui: PluginFrontendContext["ui"],
	title: string,
	onRetry: () => void | Promise<void>,
	signal: AbortSignal,
): RecoveryCardController {
	const element = el("section", "os-recovery");
	element.hidden = true;
	const heading = el("h2", "os-recovery-title", title);
	const messageEl = el("p", "os-error");
	const actions = el("div", "os-actions");
	element.append(heading, messageEl, actions);
	mountButton(ui, actions, "Retry", onRetry, signal, { variant: "outline" });

	return {
		element,
		show(message: string) {
			element.hidden = false;
			messageEl.textContent = message;
			messageEl.setAttribute("role", "alert");
		},
		hide() {
			element.hidden = true;
			messageEl.textContent = "";
			messageEl.removeAttribute("role");
		},
	};
}

export function wrapField(parent: HTMLElement, labelText: string, control: HTMLElement): HTMLLabelElement {
	const label = el("label", "os-field");
	label.append(el("span", "os-label", labelText), control);
	parent.append(label);
	return label;
}

export function setSelectValue(select: HTMLSelectElement, value: string): void {
	const match = [...select.querySelectorAll("option")].find((option) => option.value === value);
	if (match) {
		match.selected = true;
	}
}

export function createTrackSelect(initialTrack: TrackId, name = "trackId"): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = name;
	for (const trackId of TRACK_IDS) {
		const profile = TRACK_PROFILES[trackId];
		const option = el("option", undefined, `${trackId} — ${profile.name}`);
		option.value = trackId;
		if (trackId === initialTrack) option.selected = true;
		select.append(option);
	}
	return select;
}

export function createTierSelect(initialTier: TierId, name = "tier"): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = name;
	for (const tier of TIER_IDS) {
		const def = TIER_DEFINITIONS[tier];
		const option = el("option", undefined, `${tier} — ${def.name}`);
		option.value = tier;
		if (tier === initialTier) option.selected = true;
		select.append(option);
	}
	return select;
}

export function createClientRequestId(prefix = "req"): string {
	if (typeof globalThis.crypto?.randomUUID === "function") {
		return `${prefix}_${globalThis.crypto.randomUUID()}`;
	}
	clientRequestSequence += 1;
	return `${prefix}_${Date.now()}_${clientRequestSequence}_${Math.random().toString(36).slice(2, 10)}`;
}

// Read image files via FileReader data URLs instead of object URLs to satisfy img-src 'self' data: CSP.
export function readImageFileAsDataUrl(
	file: File,
	signal: AbortSignal,
	label = "Diagram",
): Promise<{ mimeType: DiagramMimeType; dataUrl: string }> {
	const lowerLabel = label.toLowerCase();
	if (signal.aborted) {
		return Promise.reject(new Error(`${label} upload cancelled.`));
	}
	if (!isDiagramMimeType(file.type)) {
		return Promise.reject(
			new Error(
				`Unsupported ${lowerLabel} type "${file.type || "unknown"}". Only PNG, JPEG, WebP, and GIF raster images are allowed.`,
			),
		);
	}
	if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size <= 0) {
		return Promise.reject(new Error(`${label} image file is empty.`));
	}
	if (file.size > MAX_DIAGRAM_BYTES) {
		return Promise.reject(
			new Error(`${label} image exceeds the ${Math.round(MAX_DIAGRAM_BYTES / (1024 * 1024))} MiB size limit.`),
		);
	}
	if (typeof FileReader !== "function") {
		return Promise.reject(new Error("FileReader is unavailable in this environment."));
	}

	const mimeType: DiagramMimeType = file.type;
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		let settled = false;

		const cleanup = (): void => {
			signal.removeEventListener("abort", onAbort);
		};

		const fail = (err: Error): void => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		};

		const onAbort = (): void => {
			try {
				reader.abort();
			} catch {
			}
			fail(new Error(`${label} upload cancelled.`));
		};

		signal.addEventListener("abort", onAbort, { once: true });

		reader.onload = () => {
			if (settled) return;
			const result = reader.result;
			if (typeof result !== "string" || !isValidCspImageSrc(result, mimeType)) {
				fail(
					new Error(
						`${label} image failed CSP validation for ${mimeType}. Only base64 data:image/(png|jpeg|webp|gif) URLs up to 2 MiB are allowed.`,
					),
				);
				return;
			}
			settled = true;
			cleanup();
			resolve({ mimeType, dataUrl: result });
		};

		reader.onerror = () => {
			fail(new Error(reader.error?.message || `Failed to read ${lowerLabel} image file.`));
		};

		reader.onabort = () => {
			fail(new Error(`${label} upload cancelled.`));
		};

		reader.readAsDataURL(file);
	});
}

export function parseSoloMinutesInput(input: HTMLInputElement, allowBlank: boolean): number | undefined {
	if (input.validity?.badInput) {
		throw new Error(formatNodeSoloMinutesError());
	}
	const trimmed = input.value.trim();
	if (trimmed.length === 0) {
		if (allowBlank) return undefined;
		throw new Error(formatNodeSoloMinutesError());
	}
	const parsed = Number(trimmed);
	if (!isValidNodeSoloMinutes(parsed)) {
		throw new Error(formatNodeSoloMinutesError());
	}
	return parsed;
}

export function parseKeywordsField(raw: string): string[] {
	return raw
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

export function formatKeywordsField(keywords: readonly string[]): string {
	return keywords.join(", ");
}

export function formatCount(count: number, singular: string, plural: string): string {
	return count === 1 ? `1 ${singular}` : `${count} ${plural}`;
}

export function formatGraphCoverageCell(coverage: NodeGraphCoverage | undefined): string {
	if (!coverage || coverage.status === "none" || coverage.subtreePropositionCount === 0) {
		return "No graph coverage";
	}
	const prefix = coverage.status === "covered" ? "Covered" : "Partial";
	const propsLabel = formatCount(coverage.subtreePropositionCount, "prop", "props");
	const chainsLabel = formatCount(coverage.subtreeChainCount, "chain", "chains");
	return `${prefix} (${propsLabel} · ${chainsLabel})`;
}

export function formatGraphCoverageStatus(coverage: NodeGraphCoverage | undefined): string {
	if (!coverage || coverage.status === "none") return "No graph coverage";
	return coverage.status === "covered" ? "Covered" : "Partial";
}

export function formatDurationMs(ms: number): string {
	const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
	const totalSeconds = Math.floor(safeMs / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function rowKey(trackId: TrackId, nodeId: string): string {
	return `${trackId}:${nodeId}`;
}
