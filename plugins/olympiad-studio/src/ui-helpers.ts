import type { PluginButtonProps, PluginFrontendContext } from "learnharness-plugin-api";
import type { NodeGraphCoverage } from "./coverage.ts";
import {
	TIER_DEFINITIONS,
	TIER_IDS,
	formatNodeSoloMinutesError,
	isValidNodeSoloMinutes,
	type TierId,
	type TrackId,
} from "./domain.ts";
import type { StudioState } from "./protocol.ts";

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

export function wrapField(parent: HTMLElement, labelText: string, control: HTMLElement): void {
	const label = el("label", "os-field");
	label.append(el("span", "os-label", labelText), control);
	parent.append(label);
}

export function createTierSelect(initialTier: TierId): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = "tier";
	for (const tier of TIER_IDS) {
		const def = TIER_DEFINITIONS[tier];
		const option = el("option", undefined, `${tier} — ${def.name}`);
		option.value = tier;
		if (tier === initialTier) option.selected = true;
		select.append(option);
	}
	return select;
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

export function rowKey(trackId: TrackId, nodeId: string): string {
	return `${trackId}:${nodeId}`;
}
