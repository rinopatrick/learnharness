import type { PluginFrontendContext, PluginSessionViewContext, PluginSurfaceTarget } from "learnharness-plugin-api";
import { capability, type Card, type ContextMatchResult, type GraphOverviewResult } from "./catalog.ts";
import { experiment } from "./experiment.ts";
import { button, el, errorText, row } from "./ui.ts";

const sessions = ["teaching", "practice"] as const;

// Lucide box icon (ISC) representing interactive 3D modules.
const cubeIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>';

export interface BridgeRequest {
	query: string;
	sourceLabel: string;
}

function isDesktopHost() {
	if (typeof window === "undefined") return false;
	return Boolean((window as { lh?: { platform?: unknown } }).lh?.platform);
}

export function openModulesLauncher(query?: string) {
	const trimmed = query?.trim();
	const url = trimmed ? "/modules?" + new URLSearchParams({ q: trimmed }) : "/modules";
	if (typeof location !== "undefined" && location.protocol !== "file:") location.assign(url);
}

export function extractSessionQuery(view: PluginSessionViewContext) {
	const chunks: string[] = [];
	if (view.title?.trim()) chunks.push(view.title.trim());
	for (const msg of view.transcript.slice(-4)) {
		for (const part of msg.parts) {
			if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
				chunks.push(part.text.trim());
			}
		}
	}
	return chunks.join("\n").slice(0, 2500);
}

export function mountCompanionPanel(
	container: HTMLElement,
	ctx: PluginFrontendContext,
	signal: AbortSignal,
	initialRequest?: BridgeRequest,
) {
	const shell = el("div", "", "il-root il-bridge");
	const header = el("div", "", "il-bridge-head");
	const status = el("div", "", "il-bridge-status");
	const switcher = el("div", "", "il-bridge-switcher");
	const stageHost = el("div", "", "il-bridge-sim");
	shell.append(header, status, switcher, stageHost);
	container.append(shell);

	let activeSim: AbortController | null = null;
	let requestSeq = 0;

	function stopActiveSim() {
		if (activeSim) {
			activeSim.abort();
			activeSim = null;
		}
		stageHost.replaceChildren();
	}

	async function mountSim(moduleId: string) {
		if (signal.aborted) return;
		stopActiveSim();
		const simCtrl = new AbortController();
		activeSim = simCtrl;
		const mountRoot = el("div", "", "il-root");
		stageHost.append(mountRoot);
		try {
			await experiment(ctx, mountRoot, simCtrl.signal, moduleId, {
				compact: true,
				onOpenFullView: id => ctx.app.openView("explore", { moduleId: id }),
			});
		} catch (error) {
			if (!simCtrl.signal.aborted) stageHost.replaceChildren(el("p", errorText(error)));
		}
	}

	async function loadContext(req: BridgeRequest) {
		const seq = ++requestSeq;
		stopActiveSim();
		header.replaceChildren(
			row(
				el("strong", req.sourceLabel || "3D Explorer"),
				button("Open in Modules", () => openModulesLauncher(req.query)),
			),
		);
		status.replaceChildren(el("small", "Checking local 3D modules…"));
		switcher.replaceChildren();
		try {
			const match = await ctx.call<ContextMatchResult>("matchContext", { query: req.query });
			if (signal.aborted || seq !== requestSeq) return;
			const openQuery = match.suggestedQuery || req.query;
			header.replaceChildren(
				row(
					el("strong", match.sceneLabel ? `${req.sourceLabel} · ${match.sceneLabel}` : (req.sourceLabel || "3D Explorer")),
					button("Open in Modules", () => openModulesLauncher(openQuery)),
				),
			);

			const statusNodes: HTMLElement[] = [];
			if (match.topic?.summary) {
				statusNodes.push(row(
					el("small", match.topic.summary),
					button("Create from Sources", () => openModulesLauncher(openQuery), "il-primary"),
				));
			} else if (match.detectedScene && match.topic?.unavailable) {
				statusNodes.push(el("small", match.topic.unavailable));
			} else if (!match.matched.length) {
				statusNodes.push(el("small", "No direct 3D match for this passage. Pick any built-in 3D simulation below or search Modules."));
			}
			status.replaceChildren(...statusNodes);

			const tabs = row();
			const select = el("select", "", "il-bridge-select");
			select.setAttribute("aria-label", "Choose a 3D simulation");
			const placeholder = el("option", "All built-in 3D simulations…");
			placeholder.value = "";
			select.append(placeholder);
			for (const c of match.builtIns) {
				const opt = el("option", c.title);
				opt.value = c.moduleId;
				select.append(opt);
			}
			const activateModule = (card: Card) => {
				for (const child of tabs.children) {
					child.setAttribute("aria-pressed", String((child as HTMLElement).dataset.moduleId === card.moduleId));
				}
				select.value = match.builtIns.some(b => b.moduleId === card.moduleId) ? card.moduleId : "";
				void mountSim(card.moduleId);
			};
			select.onchange = () => {
				const chosen = match.builtIns.find(c => c.moduleId === select.value);
				if (chosen) activateModule(chosen);
			};

			const quickList = match.matched.length ? match.matched : match.builtIns;
			for (const card of quickList) {
				const pill = button(card.title, () => activateModule(card));
				pill.dataset.moduleId = card.moduleId;
				tabs.append(pill);
			}
			switcher.replaceChildren(tabs, select);

			if (match.matched.length) {
				activateModule(match.matched[0]!);
			}
		} catch (error) {
			if (!signal.aborted && seq === requestSeq) {
				status.replaceChildren(el("p", errorText(error)));
			}
		}
	}

	signal.addEventListener("abort", () => {
		stopActiveSim();
		shell.remove();
	}, { once: true });

	void loadContext(initialRequest ?? { query: "", sourceLabel: "3D Explorer" });

	return {
		updateContext(req: BridgeRequest) {
			if (!signal.aborted) void loadContext(req);
		},
		dispose() {
			stopActiveSim();
			shell.remove();
		},
	};
}

function openGraphDialog(ctx: PluginFrontendContext) {
	const dialog = ctx.ui.openDialog({
		title: "Visualize in 3D",
		content(container, signal) {
			const root = el("div", "", "il-root il-graph-dialog");
			const header = row(
				el("h2", "Visualize in 3D"),
				button("Open Modules", () => { dialog.dispose(); openModulesLauncher(); }),
			);
			const body = el("div", "", "il-sections");
			body.append(el("p", "Scanning your knowledge graph and imported Sources…"));
			root.append(header, body);
			container.append(root);

			void ctx.call<GraphOverviewResult>("graphOverview").then(overview => {
				if (signal.aborted) return;
				body.replaceChildren();
				body.append(el("small",
					`${overview.stats.propositions} graph propositions · ${overview.stats.sources} imported Sources (${overview.stats.statements} extracted statements)`));

				if (overview.readyToGenerate.length) {
					body.append(el("h3", "Ready to generate from your Sources"));
					for (const item of overview.readyToGenerate) {
						const art = el("article");
						const copy = el("div");
						copy.append(el("strong", item.question));
						if (item.reason) copy.append(el("p", item.reason));
						if (item.summary) copy.append(el("p", item.summary, "il-match-summary"));
						const actions = row();
						if (item.match) {
							const matched = item.match;
							actions.append(button("Open " + matched.title, () => {
								dialog.dispose();
								ctx.app.openView("explore", { moduleId: matched.moduleId });
							}));
						}
						actions.append(button("Create in Modules", () => {
							dialog.dispose();
							openModulesLauncher(item.question);
						}, "il-primary"));
						art.append(copy, actions);
						body.append(art);
					}
				}

				if (overview.readyModules.length) {
					body.append(el("h3", "Matching 3D modules for your graph"));
					const list = row();
					for (const card of overview.readyModules) {
						list.append(button(card.title, () => {
							dialog.dispose();
							ctx.app.openView("explore", { moduleId: card.moduleId });
						}, "il-primary"));
					}
					body.append(list);
				}

				body.append(el("h3", "Built-in 3D simulations"));
				const grid = row();
				for (const card of overview.builtIns) {
					grid.append(button(card.title, () => {
						dialog.dispose();
						ctx.app.openView("explore", { moduleId: card.moduleId });
					}));
				}
				body.append(grid);
			}, error => {
				if (!signal.aborted) body.replaceChildren(el("p", errorText(error)));
			});

			return () => root.remove();
		},
	}, { signal: ctx.signal });
}

export function registerBridge(ctx: PluginFrontendContext) {
	if (!isDesktopHost()) return;
	if (typeof ctx.registerSidePanel !== "function" ||
		typeof ctx.registerAction !== "function" ||
		typeof ctx.placeAction !== "function" ||
		typeof ctx.registerSelectionAction !== "function") return;

	const pending = new WeakMap<PluginSurfaceTarget, BridgeRequest>();
	const mounts = new WeakMap<PluginSurfaceTarget, ReturnType<typeof mountCompanionPanel>>();

	const panel = ctx.registerSidePanel({
		id: "visualize-3d",
		title: "3D Explorer",
		mount(container, context) {
			if (context.surface !== "session") return;
			const req = pending.get(context.surfaceTarget);
			const mounted = mountCompanionPanel(container, ctx, context.signal, req);
			mounts.set(context.surfaceTarget, mounted);
			return () => {
				if (mounts.get(context.surfaceTarget) === mounted) mounts.delete(context.surfaceTarget);
				mounted.dispose();
			};
		},
	});

	function openInSession(target: PluginSurfaceTarget, req: BridgeRequest) {
		pending.set(target, req);
		const existing = mounts.get(target);
		panel.open(target);
		if (existing) existing.updateContext(req);
	}

	ctx.registerAction({
		id: "visualize-3d-session",
		name: "Visualize in 3D",
		icon: cubeIcon,
		shortcut: { scope: { sessions: [...sessions] }, defaultBinding: "mod+shift+3" },
		run(context) {
			if (context.surface !== "session") return;
			const query = extractSessionQuery(context.view);
			openInSession(context.surfaceTarget, { query, sourceLabel: "Session context" });
		},
	});
	ctx.placeAction({
		id: "visualize-3d-session",
		actionId: "visualize-3d-session",
		location: "top-bar",
		sessions: [...sessions],
		iconOnly: true,
	});

	ctx.registerSelectionAction({
		id: "visualize-3d-selection",
		name: "Visualize in 3D",
		icon: cubeIcon,
		visible: selection => Boolean(capability(selection.text)),
		run(selection) {
			openInSession(selection.surfaceTarget, { query: selection.text, sourceLabel: "Selected passage" });
		},
	});

	ctx.registerAction({
		id: "visualize-3d-graph",
		name: "Visualize in 3D",
		icon: cubeIcon,
		run(context) {
			if (context.surface !== "graph") return;
			openGraphDialog(ctx);
		},
	});
	ctx.placeAction({
		id: "visualize-3d-graph",
		actionId: "visualize-3d-graph",
		location: "graph",
	});
}
