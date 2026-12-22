import type {
	PluginButtonProps,
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginMenuItem,
	PluginSelectProps,
	PluginSettingsRow,
	PluginSettingsSchema,
	PluginTreeProps,
	PluginTreeRow,
	PluginUiContent,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import type { NodeCoverage } from "./coverage.ts";
import {
	MAX_NODE_SOLO_MINUTES,
	MIN_NODE_SOLO_MINUTES,
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	formatSoloMinutes,
	isTierId,
	isTrackId,
	isValidSoloMinutesForTier,
	type OlympiadSettings,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { actionsIcon, olympiadStudioIcon, plusIcon } from "./icon.ts";
import type { AddNodeOutput, StateMutationOutput, StudioState } from "./protocol.ts";

type StateObserver = (state: StudioState | null, error: string | null) => void;

interface RowRecord {
	trackId: TrackId;
	node: SyllabusNode;
	siblingIndex: number;
	siblingCount: number;
}

interface NodeContext {
	node: SyllabusNode;
	siblingIndex: number;
	siblingCount: number;
	ancestorIds: string[];
}

interface ButtonController {
	update(props: Partial<PluginButtonProps>): void;
	dispose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function errorMessage(cause: unknown): string {
	return cause instanceof Error ? cause.message : String(cause);
}

function lifetime(...parents: AbortSignal[]): AbortController {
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

function widget<T extends { dispose(): void }>(handle: T, signal: AbortSignal): T {
	if (signal.aborted) {
		handle.dispose();
	} else {
		signal.addEventListener("abort", () => handle.dispose(), { once: true });
	}
	return handle;
}

function formatCount(count: number, singular: string, plural: string): string {
	return count === 1 ? `1 ${singular}` : `${count} ${plural}`;
}

function formatCoverageCell(coverage: NodeCoverage | undefined): string {
	if (!coverage || coverage.status === "none" || coverage.subtreePropositionCount === 0) {
		return "No coverage";
	}
	const prefix = coverage.status === "covered" ? "Covered" : "Partial";
	const propsLabel = formatCount(coverage.subtreePropositionCount, "prop", "props");
	const chainsLabel = formatCount(coverage.subtreeChainCount, "chain", "chains");
	return `${prefix} (${propsLabel} · ${chainsLabel})`;
}

function formatCoverageStatus(coverage: NodeCoverage | undefined): string {
	if (!coverage || coverage.status === "none") return "No graph coverage";
	return coverage.status === "covered" ? "Covered" : "Partial";
}

function findNodeContext(
	nodes: readonly SyllabusNode[],
	nodeId: string,
	ancestors: readonly string[] = [],
): NodeContext | undefined {
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (!node) continue;
		if (node.id === nodeId) {
			return {
				node,
				siblingIndex: index,
				siblingCount: nodes.length,
				ancestorIds: [...ancestors],
			};
		}
		const found = findNodeContext(node.children, nodeId, [...ancestors, node.id]);
		if (found) return found;
	}
	return undefined;
}

function parseSoloMinutesField(raw: string, allowBlank: boolean): number | undefined {
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		if (allowBlank) return undefined;
		throw new Error(
			`Solo budget must be a whole number between ${MIN_NODE_SOLO_MINUTES} and ${MAX_NODE_SOLO_MINUTES} minutes.`,
		);
	}
	const parsed = Number(trimmed);
	if (
		!Number.isFinite(parsed) ||
		!Number.isSafeInteger(parsed) ||
		parsed < MIN_NODE_SOLO_MINUTES ||
		parsed > MAX_NODE_SOLO_MINUTES
	) {
		throw new Error(
			`Solo budget must be a whole number between ${MIN_NODE_SOLO_MINUTES} and ${MAX_NODE_SOLO_MINUTES} minutes.`,
		);
	}
	return parsed;
}

function createTierSelect(initialTier: TierId): HTMLSelectElement {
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

function wrapField(parent: HTMLElement, labelText: string, control: HTMLElement): void {
	const label = el("label", "os-field");
	label.append(el("span", "os-label", labelText), control);
	parent.append(label);
}

export function activate(ctx: PluginFrontendContext): () => void {
	let disposed = false;
	let snapshot: StudioState | null = null;
	let lastError: string | null = null;
	let refreshing: Promise<void> | null = null;
	let refreshAgain = false;

	const observers = new Set<StateObserver>();
	const registrations: Array<() => void> = [];

	const publish = (next: StudioState): void => {
		if (disposed || ctx.signal.aborted) return;
		if (
			snapshot &&
			lastError === null &&
			(next.revisions.syllabus < snapshot.revisions.syllabus ||
				next.revisions.settings < snapshot.revisions.settings)
		) {
			return;
		}
		snapshot = next;
		lastError = null;
		for (const observer of [...observers]) {
			observer(next, null);
		}
	};

	const report = (cause: unknown): void => {
		if (disposed || ctx.signal.aborted) return;
		snapshot = null;
		lastError = errorMessage(cause);
		for (const observer of [...observers]) {
			observer(null, lastError);
		}
	};

	const refresh = (): Promise<void> => {
		if (observers.size === 0 || disposed || ctx.signal.aborted) {
			return Promise.resolve();
		}
		if (refreshing) {
			refreshAgain = true;
			return refreshing;
		}
		refreshing = (async () => {
			do {
				refreshAgain = false;
				try {
					const state = await ctx.call<StudioState>("get-state");
					if (observers.size > 0 && !disposed && !ctx.signal.aborted) {
						publish(state);
					}
				} catch (cause) {
					if (observers.size > 0 && !disposed && !ctx.signal.aborted) {
						report(cause);
					}
				}
			} while (refreshAgain && observers.size > 0 && !disposed && !ctx.signal.aborted);
		})().finally(() => {
			refreshing = null;
		});
		return refreshing;
	};

	const observe = (observer: StateObserver, signal: AbortSignal): void => {
		if (signal.aborted || disposed || ctx.signal.aborted) return;
		observers.add(observer);
		signal.addEventListener(
			"abort",
			() => {
				observers.delete(observer);
			},
			{ once: true },
		);
		if (snapshot) {
			observer(snapshot, null);
		} else if (lastError !== null) {
			observer(null, lastError);
		}
		void refresh();
	};

	function mountButton(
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
			ctx.ui.mountButton(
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

	function openStudioDialog(
		title: string,
		parentSignal: AbortSignal,
		build: (helpers: {
			body: HTMLElement;
			actions: HTMLElement;
			signal: AbortSignal;
			run: (action: () => Promise<void>) => () => Promise<void>;
			close: () => void;
		}) => void,
	): void {
		let dialogHandle: PluginWidgetHandle<unknown> | undefined;
		dialogHandle = widget(
			ctx.ui.openDialog(
				{
					title,
					content: (container, hostSignal) => {
						const scope = lifetime(parentSignal, hostSignal, ctx.signal);
						const root = el("div", "os-root os-dialog");
						const heading = el("h2", "os-dialog-heading", title);
						const body = el("div", "os-dialog");
						const errorEl = el("p", "os-error");
						errorEl.setAttribute("role", "alert");
						const actions = el("div", "os-actions");
						const close = (): void => {
							dialogHandle?.dispose();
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
						build({ body, actions, signal: scope.signal, run, close });
						mountButton(actions, "Cancel", close, scope.signal, { variant: "ghost" });

						const initialFocus = body.querySelector<HTMLElement>("input, textarea, select");
						if (initialFocus) {
							initialFocus.setAttribute("data-plugin-initial-focus", "");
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
	}

	function mountStudio(container: HTMLElement, hostSignal: AbortSignal): () => void {
		const view = lifetime(hostSignal, ctx.signal);
		const signal = view.signal;

		const root = el("div", "os-root os-studio");

		const recovery = el("section", "os-recovery");
		recovery.hidden = true;
		const recoveryHeading = el("h2", "os-recovery-title", "Unable to load Olympiad Studio data");
		const recoveryError = el("p", "os-error");
		const recoveryActions = el("div", "os-actions");
		recovery.append(recoveryHeading, recoveryError, recoveryActions);
		mountButton(
			recoveryActions,
			"Retry",
			async () => {
				await refresh();
			},
			signal,
			{ variant: "outline" },
		);

		const workspace = el("div", "os-workspace");
		workspace.hidden = true;

		const topbar = el("div", "os-topbar");
		const switcherSlot = el("div", "os-track-switcher");
		topbar.append(switcherSlot);

		const actionError = el("p", "os-error");

		const header = el("section", "os-header");
		const headerTop = el("div", "os-header-top");
		const headerIdentity = el("div", "os-header-identity");
		const trackName = el("h2", "os-track-name");
		const trackDiscipline = el("span", "os-track-discipline");
		headerIdentity.append(trackName, trackDiscipline);
		const headerControls = el("div", "os-actions");
		headerTop.append(headerIdentity, headerControls);
		const trackDescription = el("p", "os-track-desc");
		const headerMeta = el("div", "os-header-meta");
		const rubricLine = el("p", "os-rubric");
		const mediaBadges = el("div", "os-media-badges");
		headerMeta.append(rubricLine, mediaBadges);
		const tierLadder = el("ul", "os-tier-ladder");
		tierLadder.setAttribute("aria-label", "Tier ladder");
		header.append(headerTop, trackDescription, headerMeta, tierLadder);

		const mainGrid = el("div", "os-main");
		const treePanel = el("section", "os-tree-panel");
		const treeViewport = el("div", "os-tree-viewport");
		const treeInner = el("div", "os-tree-inner");
		treeViewport.append(treeInner);
		treePanel.append(treeViewport);

		const inspector = el("aside", "os-inspector");
		inspector.setAttribute("aria-label", "Topic inspector");

		mainGrid.append(treePanel, inspector);
		workspace.append(topbar, actionError, header, mainGrid);
		root.append(recovery, workspace);
		container.append(root);

		let currentState: StudioState | null = null;
		let activeTrack: TrackId | null = null;
		let userSelectedTrack = false;
		let renderedBadgesTrack: TrackId | null = null;
		let headerBadgesScope = lifetime(signal);
		let inspectorScope = lifetime(signal);

		const initializedTracks = new Set<TrackId>();
		const expandedKeys = new Set<string>();
		const selectedNodeByTrack = new Map<TrackId, string>();

		const factories = new Map<string, PluginUiContent>();
		const records = new Map<string, RowRecord>();
		const mountedRows = new Map<string, () => void>();

		const setActionError = (text: string): void => {
			if (signal.aborted) return;
			actionError.textContent = text;
			if (text) {
				actionError.setAttribute("role", "alert");
			} else {
				actionError.removeAttribute("role");
			}
		};

		const switcher: PluginFocusableWidgetHandle<PluginSelectProps> = widget(
			ctx.ui.mountSegmentedControl(
				switcherSlot,
				{
					label: "Olympiad Track",
					value: "IMO",
					options: TRACK_IDS.map((id) => ({ value: id, label: id })),
					onChange: (value) => {
						if (signal.aborted || !isTrackId(value)) return;
						activeTrack = value;
						userSelectedTrack = true;
						setActionError("");
						render();
					},
				},
				{ signal },
			),
			signal,
		);

		mountButton(
			headerControls,
			"Add root topic",
			() => {
				if (!activeTrack) return;
				openAddDialog(activeTrack, null);
			},
			signal,
			{ variant: "default" },
		);

		const tree: PluginWidgetHandle<PluginTreeProps> = widget(
			ctx.ui.mountTree(
				treeInner,
				{
					label: "Olympiad Studio syllabus tree",
					header: "Topic",
					rows: [],
					columns: [
						{ key: "tier", header: "Tier", width: "4.5rem", align: "right" },
						{ key: "budget", header: "Solo budget", width: "6.5rem", align: "right" },
						{ key: "coverage", header: "Graph coverage", width: "11rem", align: "right" },
					],
				},
				{ signal },
			),
			signal,
		);

		function revealNode(trackId: TrackId, nodeId: string, nodes: readonly SyllabusNode[]): void {
			const context = findNodeContext(nodes, nodeId);
			if (!context) return;
			for (const ancestorId of context.ancestorIds) {
				expandedKeys.add(`${trackId}:${ancestorId}`);
			}
			selectedNodeByTrack.set(trackId, nodeId);
		}

		function openAddDialog(trackId: TrackId, parentNode: SyllabusNode | null): void {
			if (!currentState || signal.aborted) return;
			const initialTier: TierId = parentNode ? parentNode.tier : "T1";
			const initialBudget = currentState.settings.tierSoloMinutes[initialTier];
			openStudioDialog(parentNode ? "Add subtopic" : "Add topic", signal, ({ body, actions, signal: ds, run, close }) => {
				if (parentNode) {
					body.append(el("p", "os-muted", `Parent topic: ${parentNode.title}`));
				}
				const titleInput = el("input", "os-input");
				titleInput.type = "text";
				titleInput.name = "title";
				wrapField(body, "Title", titleInput);

				const tierSelect = createTierSelect(initialTier);
				wrapField(body, "Tier", tierSelect);

				const budgetInput = el("input", "os-input");
				budgetInput.type = "number";
				budgetInput.name = "soloMinutes";
				budgetInput.min = String(MIN_NODE_SOLO_MINUTES);
				budgetInput.max = String(MAX_NODE_SOLO_MINUTES);
				budgetInput.step = "5";
				budgetInput.value = String(initialBudget);
				wrapField(body, "Solo budget (minutes)", budgetInput);

				let budgetEdited = false;
				budgetInput.addEventListener(
					"input",
					() => {
						budgetEdited = true;
					},
					{ signal: ds },
				);
				tierSelect.addEventListener(
					"change",
					() => {
						if (!budgetEdited && isTierId(tierSelect.value) && snapshot) {
							budgetInput.value = String(snapshot.settings.tierSoloMinutes[tierSelect.value]);
						}
					},
					{ signal: ds },
				);

				const notesInput = el("textarea", "os-input");
				notesInput.name = "notes";
				wrapField(body, "Notes", notesInput);

				mountButton(
					actions,
					"Save",
					run(async () => {
						const latest = snapshot;
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						if (!isTierId(tierSelect.value)) throw new Error("Choose a valid Tier.");
						const soloMinutes = parseSoloMinutesField(budgetInput.value, true);
						const result = await ctx.call<AddNodeOutput>("add-node", {
							trackId,
							parentId: parentNode ? parentNode.id : null,
							title: titleInput.value,
							tier: tierSelect.value,
							...(soloMinutes !== undefined ? { soloMinutes } : {}),
							notes: notesInput.value,
							expectedRevision: latest.revisions.syllabus,
						});
						if (ds.aborted) return;
						revealNode(trackId, result.nodeId, result.state.syllabi[trackId]);
						publish(result.state);
						close();
					}),
					ds,
					{ variant: "default" },
				);
			});
		}

		function openRenameDialog(trackId: TrackId, node: SyllabusNode): void {
			if (signal.aborted) return;
			openStudioDialog("Rename topic", signal, ({ body, actions, signal: ds, run, close }) => {
				const titleInput = el("input", "os-input");
				titleInput.type = "text";
				titleInput.name = "title";
				titleInput.value = node.title;
				wrapField(body, "Title", titleInput);

				mountButton(
					actions,
					"Save",
					run(async () => {
						const latest = snapshot;
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						const result = await ctx.call<StateMutationOutput>("rename-node", {
							trackId,
							nodeId: node.id,
							title: titleInput.value,
							expectedRevision: latest.revisions.syllabus,
						});
						if (ds.aborted) return;
						selectedNodeByTrack.set(trackId, node.id);
						publish(result.state);
						close();
					}),
					ds,
					{ variant: "default" },
				);
			});
		}

		function openAnnotateDialog(trackId: TrackId, node: SyllabusNode): void {
			if (signal.aborted) return;
			openStudioDialog("Annotate topic", signal, ({ body, actions, signal: ds, run, close }) => {
				const notesInput = el("textarea", "os-input");
				notesInput.name = "notes";
				notesInput.value = node.notes;
				wrapField(body, "Notes", notesInput);

				const tierSelect = createTierSelect(node.tier);
				wrapField(body, "Tier", tierSelect);

				const budgetInput = el("input", "os-input");
				budgetInput.type = "number";
				budgetInput.name = "soloMinutes";
				budgetInput.min = String(MIN_NODE_SOLO_MINUTES);
				budgetInput.max = String(MAX_NODE_SOLO_MINUTES);
				budgetInput.step = "5";
				budgetInput.value = String(node.soloMinutes);
				wrapField(body, "Solo budget (minutes)", budgetInput);

				mountButton(
					actions,
					"Save",
					run(async () => {
						const latest = snapshot;
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						if (!isTierId(tierSelect.value)) throw new Error("Choose a valid Tier.");
						const soloMinutes = parseSoloMinutesField(budgetInput.value, false);
						const result = await ctx.call<StateMutationOutput>("annotate-node", {
							trackId,
							nodeId: node.id,
							notes: notesInput.value,
							tier: tierSelect.value,
							soloMinutes,
							expectedRevision: latest.revisions.syllabus,
						});
						if (ds.aborted) return;
						selectedNodeByTrack.set(trackId, node.id);
						publish(result.state);
						close();
					}),
					ds,
					{ variant: "default" },
				);
			});
		}

		async function reorderNode(trackId: TrackId, nodeId: string, direction: -1 | 1): Promise<void> {
			const latest = snapshot;
			if (!latest || signal.aborted) return;
			setActionError("");
			try {
				const result = await ctx.call<StateMutationOutput>("reorder-node", {
					trackId,
					nodeId,
					direction,
					expectedRevision: latest.revisions.syllabus,
				});
				if (signal.aborted) return;
				selectedNodeByTrack.set(trackId, nodeId);
				publish(result.state);
			} catch (cause) {
				setActionError(errorMessage(cause));
			}
		}

		function buildMenuItems(record: RowRecord): PluginMenuItem[] {
			return [
				{
					key: "add-subtopic",
					label: "Add subtopic",
					onSelect: () => openAddDialog(record.trackId, record.node),
				},
				{
					key: "rename",
					label: "Rename",
					onSelect: () => openRenameDialog(record.trackId, record.node),
				},
				{
					key: "annotate",
					label: "Annotate",
					onSelect: () => openAnnotateDialog(record.trackId, record.node),
				},
				{
					key: "move-up",
					label: "Move up",
					disabled: record.siblingIndex <= 0,
					onSelect: () => reorderNode(record.trackId, record.node.id, -1),
				},
				{
					key: "move-down",
					label: "Move down",
					disabled: record.siblingIndex >= record.siblingCount - 1,
					onSelect: () => reorderNode(record.trackId, record.node.id, 1),
				},
			];
		}

		function rowContentFactory(rowKey: string): PluginUiContent {
			const existing = factories.get(rowKey);
			if (existing) return existing;

			const factory: PluginUiContent = (slot, mountSignal) => {
				if (mountSignal.aborted || signal.aborted) return;
				const record = records.get(rowKey);
				if (!record) return;

				const content = el("div", "os-tree-row-content");
				content.dataset.osNodeId = record.node.id;

				const titleButton = el("button", "os-tree-title");
				titleButton.type = "button";
				titleButton.addEventListener(
					"click",
					(event) => {
						event.stopPropagation();
						if (signal.aborted) return;
						selectedNodeByTrack.set(record.trackId, record.node.id);
						refreshRowHighlights();
						renderInspector();
					},
					{ signal: mountSignal },
				);

				const noteIndicator = el("span", "os-tree-note-indicator", "Notes");
				const more = el("span", "os-tree-more");

				mountButton(
					more,
					"Add subtopic",
					() => openAddDialog(record.trackId, record.node),
					mountSignal,
					{
						icon: plusIcon,
						iconOnly: true,
						variant: "ghost",
						size: "icon-sm",
						title: "Add subtopic",
					},
				);

				mountButton(
					more,
					"Topic actions",
					() => {
						ctx.ui.openMenu(
							more,
							{
								label: "Topic actions",
								items: buildMenuItems(record),
							},
							{ signal: mountSignal },
						);
					},
					mountSignal,
					{
						icon: actionsIcon,
						iconOnly: true,
						variant: "ghost",
						size: "icon-sm",
						title: "Topic actions",
					},
				);

				content.append(titleButton, noteIndicator, more);

				const refreshRow = (): void => {
					titleButton.textContent = record.node.title;
					titleButton.title = record.node.title;
					const isSelected = selectedNodeByTrack.get(record.trackId) === record.node.id;
					content.dataset.selected = isSelected ? "true" : "false";
					titleButton.setAttribute("aria-pressed", isSelected ? "true" : "false");
					const hasNotes = record.node.notes.trim().length > 0;
					noteIndicator.hidden = !hasNotes;
					noteIndicator.title = hasNotes ? record.node.notes : "";
				};

				mountedRows.set(rowKey, refreshRow);
				slot.append(content);
				refreshRow();

				return () => {
					if (mountedRows.get(rowKey) === refreshRow) {
						mountedRows.delete(rowKey);
					}
					content.remove();
				};
			};

			factories.set(rowKey, factory);
			return factory;
		}

		function rememberRecord(rowKey: string, nextData: RowRecord): PluginUiContent {
			const existing = records.get(rowKey);
			if (existing) {
				Object.assign(existing, nextData);
			} else {
				records.set(rowKey, { ...nextData });
			}
			return rowContentFactory(rowKey);
		}

		function refreshRowHighlights(): void {
			for (const refreshRow of mountedRows.values()) {
				refreshRow();
			}
		}

		function renderHeader(state: StudioState, trackId: TrackId): void {
			const profile = state.tracks.find((track) => track.id === trackId) ?? TRACK_PROFILES[trackId];
			trackName.textContent = profile.name;
			trackDiscipline.textContent = `${profile.id} · ${profile.discipline}`;
			trackDescription.textContent = profile.description;
			rubricLine.textContent = `Rubric: ${profile.rubricProfile}`;

			if (renderedBadgesTrack !== trackId) {
				headerBadgesScope.abort();
				headerBadgesScope = lifetime(signal);
				mediaBadges.replaceChildren();
				for (const medium of profile.workspaceMedia) {
					const badgeSlot = el("span");
					mediaBadges.append(badgeSlot);
					widget(ctx.ui.mountBadge(badgeSlot, { text: medium }, { signal: headerBadgesScope.signal }), headerBadgesScope.signal);
				}
				renderedBadgesTrack = trackId;
			}

			tierLadder.replaceChildren();
			for (const tier of state.tiers) {
				const item = el("li", "os-tier-chip");
				const activeMinutes = state.settings.tierSoloMinutes[tier.id];
				item.title = `${tier.summary} Allowed range: ${tier.minSoloMinutes}–${tier.maxSoloMinutes} min.`;
				const top = el("div", "os-tier-chip-top");
				top.append(
					el("span", "os-tier-id", tier.id),
					el("span", "os-tier-budget", formatSoloMinutes(activeMinutes)),
				);
				item.append(top, el("span", "os-tier-label", tier.name));
				tierLadder.append(item);
			}
		}

		function renderTree(state: StudioState, trackId: TrackId): void {
			const nodes = state.syllabi[trackId];
			const trackCoverage = state.coverage[trackId];
			if (!initializedTracks.has(trackId)) {
				for (const rootNode of nodes) {
					expandedKeys.add(`${trackId}:${rootNode.id}`);
				}
				initializedTracks.add(trackId);
			}

			const seenKeys = new Set<string>();

			const buildRows = (list: readonly SyllabusNode[]): PluginTreeRow[] =>
				list.map((node, index) => {
					const rowKey = `${trackId}:${node.id}`;
					seenKeys.add(rowKey);
					const content = rememberRecord(rowKey, {
						trackId,
						node,
						siblingIndex: index,
						siblingCount: list.length,
					});
					const hasChildren = node.children.length > 0;
					const row: PluginTreeRow = {
						key: rowKey,
						content,
						cells: {
							tier: node.tier,
							budget: formatSoloMinutes(node.soloMinutes),
							coverage: formatCoverageCell(trackCoverage[node.id]),
						},
						...(hasChildren
							? {
									children: buildRows(node.children),
									disclosure: {
										label: `Toggle ${node.title}`,
										expanded: expandedKeys.has(rowKey),
										onChange: (expanded) => {
											if (signal.aborted) return;
											if (expanded) expandedKeys.add(rowKey);
											else expandedKeys.delete(rowKey);
											if (currentState && activeTrack) {
												renderTree(currentState, activeTrack);
											}
										},
									},
								}
							: {}),
					};
					return row;
				});

			tree.update({ rows: buildRows(nodes) });
			for (const [key, refreshRow] of mountedRows) {
				if (seenKeys.has(key)) refreshRow();
			}
		}

		function renderInspector(): void {
			inspectorScope.abort();
			inspectorScope = lifetime(signal);
			inspector.replaceChildren();

			if (!currentState || !activeTrack) return;
			const trackId = activeTrack;
			const nodes = currentState.syllabi[trackId];
			const selectedId = selectedNodeByTrack.get(trackId);
			let context = selectedId ? findNodeContext(nodes, selectedId) : undefined;
			if (!context && nodes[0]) {
				selectedNodeByTrack.set(trackId, nodes[0].id);
				context = findNodeContext(nodes, nodes[0].id);
			}
			if (!context) {
				inspector.append(el("p", "os-muted", "No topics in this Track yet. Add a root topic to begin."));
				return;
			}

			const { node, siblingIndex, siblingCount } = context;
			const is = inspectorScope.signal;
			const tierDef = TIER_DEFINITIONS[node.tier];
			const nodeCoverage = currentState.coverage[trackId][node.id];

			const headerBlock = el("div", "os-inspector-header");
			headerBlock.append(el("h3", "os-inspector-title", node.title));
			const badges = el("div", "os-inspector-badges");
			const tierBadgeSlot = el("span");
			const budgetBadgeSlot = el("span");
			badges.append(tierBadgeSlot, budgetBadgeSlot);
			widget(ctx.ui.mountBadge(tierBadgeSlot, { text: `${node.tier} · ${tierDef.name}` }, { signal: is }), is);
			widget(
				ctx.ui.mountBadge(budgetBadgeSlot, { text: `Solo budget: ${formatSoloMinutes(node.soloMinutes)}` }, { signal: is }),
				is,
			);
			headerBlock.append(badges);

			const quickActions = el("div", "os-inspector-actions");
			mountButton(quickActions, "Add subtopic", () => openAddDialog(trackId, node), is);
			mountButton(quickActions, "Rename", () => openRenameDialog(trackId, node), is);
			mountButton(quickActions, "Annotate", () => openAnnotateDialog(trackId, node), is);
			mountButton(quickActions, "Move up", () => reorderNode(trackId, node.id, -1), is, {
				disabled: siblingIndex <= 0,
			});
			mountButton(quickActions, "Move down", () => reorderNode(trackId, node.id, 1), is, {
				disabled: siblingIndex >= siblingCount - 1,
			});

			const notesSection = el("section", "os-inspector-section");
			notesSection.append(
				el("h4", "os-section-heading", "Notes"),
				el(
					"p",
					node.notes.trim() ? "os-notes-body" : "os-muted",
					node.notes.trim() || "No notes yet. Use Annotate to add reminders or study notes.",
				),
			);

			const coverageSection = el("section", "os-inspector-section os-coverage-section");
			coverageSection.append(
				el("h4", "os-section-heading", "Knowledge graph coverage (read-only)"),
				el("p", "os-coverage-status", formatCoverageStatus(nodeCoverage)),
			);

			const directProps = nodeCoverage?.directPropositionCount ?? 0;
			const directChains = nodeCoverage?.directChainCount ?? 0;
			const subtreeProps = nodeCoverage?.subtreePropositionCount ?? 0;
			const subtreeChains = nodeCoverage?.subtreeChainCount ?? 0;

			coverageSection.append(
				el(
					"p",
					"os-coverage-counts",
					`Direct: ${formatCount(directProps, "Proposition", "Propositions")} · ${formatCount(directChains, "Chain", "Chains")}`,
				),
				el(
					"p",
					"os-coverage-counts",
					`Subtree: ${formatCount(subtreeProps, "Proposition", "Propositions")} · ${formatCount(subtreeChains, "Chain", "Chains")}`,
				),
			);

			const matched = nodeCoverage?.matchedPropositions ?? [];
			if (matched.length > 0) {
				const list = el("ul", "os-matched-props");
				for (const prop of matched) {
					list.append(el("li", undefined, prop.name));
				}
				coverageSection.append(list);
			} else {
				coverageSection.append(el("p", "os-muted", "No matching Propositions in your Knowledge graph yet."));
			}

			coverageSection.append(
				el(
					"p",
					"os-muted os-readonly-note",
					"Read-only match against your Knowledge graph. No model calls or core graph writes.",
				),
			);

			inspector.append(headerBlock, quickActions, notesSection, coverageSection);
		}

		function render(): void {
			if (signal.aborted || !currentState) return;
			if (!activeTrack || !userSelectedTrack) {
				activeTrack = currentState.settings.defaultTrack;
			}
			const trackId = activeTrack;

			switcher.update({
				value: trackId,
				options: currentState.tracks.map((track) => ({ value: track.id, label: track.id })),
			});
			renderHeader(currentState, trackId);

			const nodes = currentState.syllabi[trackId];
			const existingSelected = selectedNodeByTrack.get(trackId);
			if (!existingSelected || !findNodeContext(nodes, existingSelected)) {
				if (nodes[0]) {
					selectedNodeByTrack.set(trackId, nodes[0].id);
				} else {
					selectedNodeByTrack.delete(trackId);
				}
			}

			renderTree(currentState, trackId);
			renderInspector();
		}

		observe((state, loadError) => {
			if (signal.aborted) return;
			if (loadError !== null || !state) {
				currentState = null;
				workspace.hidden = true;
				recovery.hidden = false;
				recoveryError.textContent = loadError ?? "Unable to load Olympiad Studio state.";
				recoveryError.setAttribute("role", "alert");
				setActionError("");
				return;
			}
			currentState = state;
			recovery.hidden = true;
			recoveryError.textContent = "";
			recoveryError.removeAttribute("role");
			workspace.hidden = false;
			render();
		}, signal);

		return () => {
			view.abort();
			headerBadgesScope.abort();
			inspectorScope.abort();
			factories.clear();
			records.clear();
			mountedRows.clear();
			root.remove();
		};
	}

	function mountSettings(container: HTMLElement, hostSignal: AbortSignal): () => void {
		const scope = lifetime(hostSignal, ctx.signal);
		const signal = scope.signal;

		const root = el("div", "os-root os-settings");

		const recovery = el("section", "os-recovery");
		recovery.hidden = true;
		const recoveryHeading = el("h2", "os-recovery-title", "Unable to load Olympiad Studio settings");
		const recoveryActions = el("div", "os-actions");
		recovery.append(recoveryHeading, recoveryActions);
		mountButton(
			recoveryActions,
			"Retry",
			async () => {
				await refresh();
			},
			signal,
			{ variant: "outline" },
		);

		const errorEl = el("p", "os-error");
		errorEl.setAttribute("role", "alert");

		const body = el("div", "os-settings-body");
		body.hidden = true;

		root.append(recovery, errorEl, body);
		container.append(root);

		let rowsHandle: PluginWidgetHandle<PluginSettingsSchema> | null = null;

		const save = async (patch: {
			defaultTrack?: TrackId;
			tierSoloMinutes?: Partial<Record<TierId, number>>;
		}): Promise<void> => {
			const latest = snapshot;
			if (!latest) {
				const err = new Error("Olympiad Studio state is not loaded.");
				if (!signal.aborted) errorEl.textContent = err.message;
				throw err;
			}
			try {
				const result = await ctx.call<StateMutationOutput>("save-settings", {
					...patch,
					expectedRevision: latest.revisions.settings,
				});
				if (signal.aborted) return;
				errorEl.textContent = "";
				publish(result.state);
				rowsHandle?.update({ rows: buildSettingsRows(result.state.settings) });
			} catch (cause) {
				if (!signal.aborted) {
					errorEl.textContent = errorMessage(cause);
				}
				throw cause;
			}
		};

		function buildSettingsRows(settings: OlympiadSettings): PluginSettingsRow[] {
			const rows: PluginSettingsRow[] = [
				{
					key: "defaultTrack",
					label: "Default Track",
					description: "Track selected when opening Olympiad Studio.",
					type: "dropdown",
					value: settings.defaultTrack,
					options: TRACK_IDS.map((id) => ({
						value: id,
						label: `${id} — ${TRACK_PROFILES[id].name}`,
					})),
					onChange: async (value) => {
						if (!isTrackId(value)) {
							throw new Error(`Invalid Track "${value}".`);
						}
						await save({ defaultTrack: value });
					},
				},
			];

			for (const tier of TIER_IDS) {
				const def = TIER_DEFINITIONS[tier];
				rows.push({
					key: `tierSoloMinutes.${tier}`,
					label: `${tier} · ${def.name} solo budget (min)`,
					description: `Range: ${def.minSoloMinutes}–${def.maxSoloMinutes} min. ${def.summary}`,
					type: "number",
					value: settings.tierSoloMinutes[tier],
					min: def.minSoloMinutes,
					max: def.maxSoloMinutes,
					step: tier === "T1" || tier === "T2" || tier === "T3" ? 5 : 15,
					validate: (value) =>
						isValidSoloMinutesForTier(tier, value)
							? undefined
							: `${tier} (${def.name}) solo budget must be a whole number between ${def.minSoloMinutes} and ${def.maxSoloMinutes} minutes.`,
					onChange: async (value) => {
						await save({ tierSoloMinutes: { [tier]: Number(value) } });
					},
				});
			}

			return rows;
		}

		observe((state, loadError) => {
			if (signal.aborted) return;
			if (loadError !== null || !state) {
				body.hidden = true;
				recovery.hidden = false;
				errorEl.textContent = loadError ?? "Unable to load Olympiad Studio settings.";
				return;
			}
			recovery.hidden = true;
			body.hidden = false;
			errorEl.textContent = "";
			const rows = buildSettingsRows(state.settings);
			if (!rowsHandle) {
				rowsHandle = widget(ctx.ui.mountSettingsRows(body, { rows }, { signal }), signal);
			} else {
				rowsHandle.update({ rows });
			}
		}, signal);

		return () => {
			scope.abort();
			root.remove();
		};
	}

	registrations.push(ctx.registerView({ id: "studio", name: "Olympiad Studio", mount: mountStudio }));
	registrations.push(
		ctx.registerAction({
			id: "open",
			name: "Olympiad Studio",
			icon: olympiadStudioIcon,
			run: () => ctx.app.openView("studio"),
		}),
	);
	registrations.push(ctx.placeAction({ id: "open-sidebar", actionId: "open", location: "sidebar" }));
	registrations.push(ctx.registerSettings(mountSettings));
	registrations.push(
		ctx.onNotification((event) => {
			if ((!event.pluginId || event.pluginId === ctx.manifest.id) && event.topic === "changed") {
				void refresh();
			}
		}),
	);
	registrations.push(
		ctx.onResync(() => {
			void refresh();
		}),
	);
	registrations.push(
		ctx.onAppEvent((event) => {
			if (
				event.type === "sources-changed" ||
				event.type === "activity-changed" ||
				event.type === "chats-changed"
			) {
				void refresh();
			}
		}),
	);

	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		for (const unregister of registrations.splice(0).reverse()) {
			unregister();
		}
		observers.clear();
	};

	ctx.cleanup(dispose);
	return dispose;
}
