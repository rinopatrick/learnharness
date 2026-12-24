import type {
	PluginFocusableWidgetHandle,
	PluginFrontendContext,
	PluginMenuItem,
	PluginSelectProps,
	PluginTreeProps,
	PluginTreeRow,
	PluginUiContent,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	MAX_NODE_SOLO_MINUTES,
	MIN_NODE_SOLO_MINUTES,
	TIER_DEFINITIONS,
	TRACK_IDS,
	TRACK_PROFILES,
	formatSoloMinutes,
	isTierId,
	isTrackId,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { mountAttemptWorkspaceView } from "./attempt-workspace-view.ts";
import { actionsIcon, olympiadStudioIcon, plusIcon, uploadIcon } from "./icon.ts";
import { openImportTaskDialog } from "./import-dialog.ts";
import { formatPlacementCell } from "./placement.ts";
import { mountPlacementView } from "./placement-view.ts";
import type { AddNodeOutput, StateMutationOutput, StudioState } from "./protocol.ts";
import { mountSettingsView } from "./settings-view.ts";
import { mountTaskBankView } from "./task-bank-view.ts";
import {
	createTierSelect,
	el,
	errorMessage,
	formatCount,
	formatGraphCoverageCell,
	formatGraphCoverageStatus,
	formatKeywordsField,
	lifetime,
	mountButton,
	mountRecoveryCard,
	openStudioDialog,
	parseKeywordsField,
	parseSoloMinutesInput,
	rowKey,
	widget,
	wrapField,
	type StateObserver,
} from "./ui-helpers.ts";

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

export function activate(ctx: PluginFrontendContext): () => void {
	let disposed = false;
	let snapshot: StudioState | null = null;
	let lastError: string | null = null;
	let refreshing: Promise<void> | null = null;
	let refreshAgain = false;
	let stateSequence = 0;

	const observers = new Set<StateObserver>();
	const registrations: Array<() => void> = [];

	const applyState = (next: StudioState): void => {
		snapshot = next;
		lastError = null;
		for (const observer of [...observers]) {
			observer(next, null);
		}
	};

	const publish = (next: StudioState): void => {
		if (disposed || ctx.signal.aborted) return;
		stateSequence += 1;
		applyState(next);
	};

	const report = (cause: unknown): void => {
		if (disposed || ctx.signal.aborted) return;
		stateSequence += 1;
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
				const seq = stateSequence;
				try {
					const state = await ctx.call<StudioState>("get-state");
					if (observers.size > 0 && !disposed && !ctx.signal.aborted) {
						if (seq !== stateSequence) {
							continue;
						}
						applyState(state);
					}
				} catch (cause) {
					if (observers.size > 0 && !disposed && !ctx.signal.aborted) {
						if (seq !== stateSequence) {
							continue;
						}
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

	function mountStudio(container: HTMLElement, hostSignal: AbortSignal): () => void {
		const view = lifetime(hostSignal, ctx.signal);
		const signal = view.signal;

		const root = el("div", "os-root os-studio");
		const recovery = mountRecoveryCard(
			ctx.ui,
			"Unable to load Olympiad Studio data",
			() => refresh(),
			signal,
		);

		const workspace = el("div", "os-workspace");
		workspace.hidden = true;

		const topbar = el("div", "os-topbar");
		const switcherSlot = el("div", "os-track-switcher");
		const topbarActions = el("div", "os-topbar-actions");
		const sectionSwitcherSlot = el("div", "os-section-switcher");
		const importButtonSlot = el("div", "os-import-trigger");
		topbarActions.append(sectionSwitcherSlot, importButtonSlot);
		topbar.append(switcherSlot, topbarActions);

		const noticeBanner = el("section", "os-notice");
		noticeBanner.setAttribute("role", "status");
		noticeBanner.hidden = true;

		const actionError = el("p", "os-error");

		const syllabusSection = el("div", "os-section-syllabus");
		const dueSection = el("section", "os-reattempts-due");
		dueSection.hidden = true;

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
		syllabusSection.append(dueSection, header, mainGrid);

		const tasksSection = el("div", "os-section-tasks");
		tasksSection.hidden = true;

		const attemptSection = el("div", "os-section-attempt");
		attemptSection.hidden = true;

		workspace.append(topbar, noticeBanner, actionError, syllabusSection, tasksSection, attemptSection);
		root.append(recovery.element, workspace);
		container.append(root);

		let currentState: StudioState | null = null;
		let activeTrack: TrackId | null = null;
		let activeSection: "syllabus" | "tasks" | "attempt" = "syllabus";
		let userSelectedTrack = false;
		let renderedBadgesTrack: TrackId | null = null;
		let headerBadgesScope = lifetime(signal);
		let inspectorScope = lifetime(signal);
		let dueScope = lifetime(signal);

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

		const applySectionVisibility = (): void => {
			syllabusSection.hidden = activeSection !== "syllabus";
			tasksSection.hidden = activeSection !== "tasks";
			attemptSection.hidden = activeSection !== "attempt";
			switcherSlot.hidden = activeSection !== "syllabus";
			sectionSwitcher.update({ value: activeSection });
			attemptWorkspace.setVisible(activeSection === "attempt");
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

		const sectionSwitcher: PluginFocusableWidgetHandle<PluginSelectProps> = widget(
			ctx.ui.mountSegmentedControl(
				sectionSwitcherSlot,
				{
					label: "Workspace section",
					value: "syllabus",
					options: [
						{ value: "syllabus", label: "Syllabus" },
						{ value: "tasks", label: "Task Bank" },
						{ value: "attempt", label: "Attempt" },
					],
					onChange: (value) => {
						if (signal.aborted) return;
						if (value !== "syllabus" && value !== "tasks" && value !== "attempt") return;
						if (activeSection === "attempt" && value !== "attempt") {
							void attemptWorkspace.flushDirtyDrafts();
						}
						activeSection = value;
						setActionError("");
						applySectionVisibility();
					},
				},
				{ signal },
			),
			signal,
		);

		const openImport = (
			resumeDraftIdOrOptions?:
				| string
				| { resumeDraftId?: string; initialTrackId?: TrackId; preferredTier?: TierId },
		): void => {
			if (!currentState || signal.aborted) return;
			const options =
				typeof resumeDraftIdOrOptions === "string"
					? { resumeDraftId: resumeDraftIdOrOptions }
					: (resumeDraftIdOrOptions ?? {});
			openImportTaskDialog({
				ctx,
				getSnapshot: () => snapshot,
				publish,
				observe,
				parentSignal: signal,
				initialTrackId: options.initialTrackId ?? activeTrack ?? currentState.settings.defaultTrack,
				...(options.preferredTier ? { preferredTier: options.preferredTier } : {}),
				...(options.resumeDraftId ? { resumeDraftId: options.resumeDraftId } : {}),
				onImported: (taskId) => {
					if (activeSection === "attempt") {
						void attemptWorkspace.flushDirtyDrafts();
					}
					activeSection = "tasks";
					applySectionVisibility();
					taskBank.selectTask(taskId, { resetFiltersIfHidden: true });
				},
			});
		};

		mountButton(ctx.ui, importButtonSlot, "Import task", () => openImport(), signal, {
			variant: "default",
			icon: uploadIcon,
		});

		const attemptWorkspace = mountAttemptWorkspaceView({
			ctx,
			getSnapshot: () => snapshot,
			publish,
			signal,
			onBrowseTasks: () => {
				if (signal.aborted) return;
				if (activeSection === "attempt") {
					void attemptWorkspace.flushDirtyDrafts();
				}
				activeSection = "tasks";
				setActionError("");
				applySectionVisibility();
			},
		});
		attemptSection.append(attemptWorkspace.element);

		const taskBank = mountTaskBankView({
			ctx,
			getSnapshot: () => snapshot,
			publish,
			signal,
			onOpenImport: () => openImport(),
			onResumeDraft: (draftId) => openImport(draftId),
			beforeStartAttempt: () => attemptWorkspace.flushDirtyDrafts(true),
			onOpenAttempt: (attemptId) => {
				if (signal.aborted) return;
				activeSection = "attempt";
				setActionError("");
				attemptWorkspace.openAttempt(attemptId);
				applySectionVisibility();
			},
		});
		tasksSection.append(taskBank.element);

		const placementView = mountPlacementView({
			ctx,
			getState: () => currentState,
			publish,
			parentSignal: signal,
			openImport: (trackId, preferredTier) => {
				openImport({ initialTrackId: trackId, preferredTier });
			},
			openAttempt: (attemptId) => {
				if (signal.aborted) return;
				activeSection = "attempt";
				setActionError("");
				applySectionVisibility();
				attemptWorkspace.openAttempt(attemptId);
			},
			onError: (message) => setActionError(message),
		});

		mountButton(
			ctx.ui,
			headerControls,
			"Diagnostic Placement",
			() => {
				if (!activeTrack) return;
				placementView.openTrackPlacement(activeTrack);
			},
			signal,
			{ variant: "default" },
		);

		mountButton(
			ctx.ui,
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
						{ key: "placement", header: "Placement", width: "6.5rem", align: "right" },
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
				expandedKeys.add(rowKey(trackId, ancestorId));
			}
			selectedNodeByTrack.set(trackId, nodeId);
		}

		function bindTierBudgetSync(
			tierSelect: HTMLSelectElement,
			budgetInput: HTMLInputElement,
			dialogSignal: AbortSignal,
		): void {
			let budgetEdited = false;
			budgetInput.addEventListener(
				"input",
				() => {
					budgetEdited = true;
				},
				{ signal: dialogSignal },
			);
			tierSelect.addEventListener(
				"change",
				() => {
					if (!budgetEdited && isTierId(tierSelect.value) && snapshot) {
						budgetInput.value = String(snapshot.settings.tierSoloMinutes[tierSelect.value]);
					}
				},
				{ signal: dialogSignal },
			);
		}

		function createBudgetInput(initialValue: number): HTMLInputElement {
			const budgetInput = el("input", "os-input");
			budgetInput.type = "number";
			budgetInput.name = "soloMinutes";
			budgetInput.min = String(MIN_NODE_SOLO_MINUTES);
			budgetInput.max = String(MAX_NODE_SOLO_MINUTES);
			budgetInput.step = "5";
			budgetInput.value = String(initialValue);
			return budgetInput;
		}

		function createKeywordsInput(initialValue: string): HTMLInputElement {
			const keywordsInput = el("input", "os-input");
			keywordsInput.type = "text";
			keywordsInput.name = "keywords";
			keywordsInput.placeholder = "e.g. vieta formula, polynomial roots";
			keywordsInput.value = initialValue;
			return keywordsInput;
		}

		function openAddDialog(trackId: TrackId, parentNode: SyllabusNode | null): void {
			if (!currentState || signal.aborted) return;
			const initialTier: TierId = parentNode ? parentNode.tier : "T1";
			const initialBudget = currentState.settings.tierSoloMinutes[initialTier];
			openStudioDialog(
				ctx.ui,
				ctx.signal,
				parentNode ? "Add subtopic" : "Add topic",
				signal,
				({ body, actions, signal: dialogSignal, run, close }) => {
					if (parentNode) {
						body.append(el("p", "os-muted", `Parent topic: ${parentNode.title}`));
					}
					const titleInput = el("input", "os-input");
					titleInput.type = "text";
					titleInput.name = "title";
					wrapField(body, "Title", titleInput);

					const tierSelect = createTierSelect(initialTier);
					wrapField(body, "Tier", tierSelect);

					const budgetInput = createBudgetInput(initialBudget);
					wrapField(body, "Solo budget (minutes)", budgetInput);
					bindTierBudgetSync(tierSelect, budgetInput, dialogSignal);

					const keywordsInput = createKeywordsInput("");
					wrapField(body, "Coverage keywords (comma-separated)", keywordsInput);

					const notesInput = el("textarea", "os-input");
					notesInput.name = "notes";
					wrapField(body, "Notes", notesInput);

					mountButton(
						ctx.ui,
						actions,
						"Save",
						run(async () => {
							const latest = snapshot;
							if (!latest) throw new Error("Olympiad Studio state is not loaded.");
							if (!isTierId(tierSelect.value)) throw new Error("Choose a valid Tier.");
							const soloMinutes = parseSoloMinutesInput(budgetInput, true);
							const keywords = parseKeywordsField(keywordsInput.value);
							const result = await ctx.call<AddNodeOutput>("add-node", {
								trackId,
								parentId: parentNode ? parentNode.id : null,
								title: titleInput.value,
								tier: tierSelect.value,
								...(soloMinutes !== undefined ? { soloMinutes } : {}),
								notes: notesInput.value,
								...(keywords.length > 0 ? { keywords } : {}),
								expectedRevision: latest.revisions.syllabus,
							});
							if (dialogSignal.aborted) return;
							revealNode(trackId, result.nodeId, result.state.syllabi[trackId]);
							publish(result.state);
							close();
						}),
						dialogSignal,
						{ variant: "default" },
					);
				},
			);
		}

		function openRenameDialog(trackId: TrackId, node: SyllabusNode): void {
			if (signal.aborted) return;
			openStudioDialog(ctx.ui, ctx.signal, "Rename topic", signal, ({ body, actions, signal: dialogSignal, run, close }) => {
				const titleInput = el("input", "os-input");
				titleInput.type = "text";
				titleInput.name = "title";
				titleInput.value = node.title;
				wrapField(body, "Title", titleInput);

				mountButton(
					ctx.ui,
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
						if (dialogSignal.aborted) return;
						selectedNodeByTrack.set(trackId, node.id);
						publish(result.state);
						close();
					}),
					dialogSignal,
					{ variant: "default" },
				);
			});
		}

		function openAnnotateDialog(trackId: TrackId, node: SyllabusNode): void {
			if (signal.aborted) return;
			openStudioDialog(ctx.ui, ctx.signal, "Annotate topic", signal, ({ body, actions, signal: dialogSignal, run, close }) => {
				const notesInput = el("textarea", "os-input");
				notesInput.name = "notes";
				notesInput.value = node.notes;
				wrapField(body, "Notes", notesInput);

				const tierSelect = createTierSelect(node.tier);
				wrapField(body, "Tier", tierSelect);

				const budgetInput = createBudgetInput(node.soloMinutes);
				wrapField(body, "Solo budget (minutes)", budgetInput);
				bindTierBudgetSync(tierSelect, budgetInput, dialogSignal);

				const keywordsInput = createKeywordsInput(formatKeywordsField(node.keywords));
				wrapField(body, "Coverage keywords (comma-separated)", keywordsInput);

				mountButton(
					ctx.ui,
					actions,
					"Save",
					run(async () => {
						const latest = snapshot;
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						if (!isTierId(tierSelect.value)) throw new Error("Choose a valid Tier.");
						const soloMinutes = parseSoloMinutesInput(budgetInput, false);
						const keywords = parseKeywordsField(keywordsInput.value);
						const result = await ctx.call<StateMutationOutput>("annotate-node", {
							trackId,
							nodeId: node.id,
							notes: notesInput.value,
							tier: tierSelect.value,
							soloMinutes,
							keywords,
							expectedRevision: latest.revisions.syllabus,
						});
						if (dialogSignal.aborted) return;
						selectedNodeByTrack.set(trackId, node.id);
						publish(result.state);
						close();
					}),
					dialogSignal,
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

		function rowContentFactory(key: string): PluginUiContent {
			const existing = factories.get(key);
			if (existing) return existing;

			const factory: PluginUiContent = (slot, mountSignal) => {
				if (mountSignal.aborted || signal.aborted) return;
				const record = records.get(key);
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
					ctx.ui,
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
					ctx.ui,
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

				mountedRows.set(key, refreshRow);
				slot.append(content);
				refreshRow();

				return () => {
					if (mountedRows.get(key) === refreshRow) {
						mountedRows.delete(key);
					}
					content.remove();
				};
			};

			factories.set(key, factory);
			return factory;
		}

		function rememberRecord(key: string, nextData: RowRecord): PluginUiContent {
			const existing = records.get(key);
			if (existing) {
				Object.assign(existing, nextData);
			} else {
				records.set(key, { ...nextData });
			}
			return rowContentFactory(key);
		}

		function refreshRowHighlights(): void {
			for (const refreshRow of mountedRows.values()) {
				refreshRow();
			}
		}

		function renderReminders(state: StudioState): void {
			dueScope.abort();
			dueScope = lifetime(signal);
			const dueSignal = dueScope.signal;
			const due = state.reattempts.filter((entry) => entry.isDue);
			if (due.length < state.reattempts.length) {
				const now = new Date(state.serverNow);
				const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
				const timer = setTimeout(() => void refresh(), midnight - now.getTime());
				dueSignal.addEventListener("abort", () => clearTimeout(timer), { once: true });
			}
			dueSection.hidden = due.length === 0;
			dueSection.replaceChildren();
			if (due.length === 0) return;
			dueSection.append(el("h3", "os-section-heading", `Re-attempts due (${due.length})`));
			for (const entry of due) {
				const row = el("div", "os-reattempt-row");
				const meta = el("div", "os-reattempt-meta");
				const provenance = entry.nextAttemptProvenance === "blind_solo" ? "Blind solo" : "After solution";
				meta.append(
					el("strong", "os-reattempt-title", entry.taskTitle),
					el("span", "os-pill", `${entry.trackId} · ${entry.taskTier}`),
					el("span", "os-muted", `Due ${entry.dueDate} (UTC) · ${provenance}`),
				);
				if (entry.reason) meta.append(el("span", "os-notes-body", entry.reason));
				const actions = el("div", "os-actions");
				mountButton(ctx.ui, actions, "Open task", () => {
					activeSection = "tasks";
					setActionError("");
					applySectionVisibility();
					taskBank.selectTask(entry.taskId, { resetFiltersIfHidden: true });
				}, dueSignal, { variant: "default" });
				mountButton(ctx.ui, actions, "Dismiss", async () => {
					setActionError("");
					try {
						const result = await ctx.call<StateMutationOutput>("dismiss-reattempt", {
							reattemptId: entry.id,
							expectedRevision: state.revisions.reattempts,
						});
						if (!dueSignal.aborted) publish(result.state);
					} catch (cause) {
						if (!dueSignal.aborted) setActionError(errorMessage(cause));
					}
				}, dueSignal, { variant: "ghost" });
				row.append(meta, actions);
				dueSection.append(row);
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
					widget(
						ctx.ui.mountBadge(badgeSlot, { text: medium }, { signal: headerBadgesScope.signal }),
						headerBadgesScope.signal,
					);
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
					expandedKeys.add(rowKey(trackId, rootNode.id));
				}
				initializedTracks.add(trackId);
			}

			const seenKeys = new Set<string>();

			const buildRows = (list: readonly SyllabusNode[]): PluginTreeRow[] =>
				list.map((node, index) => {
					const key = rowKey(trackId, node.id);
					seenKeys.add(key);
					const content = rememberRecord(key, {
						trackId,
						node,
						siblingIndex: index,
						siblingCount: list.length,
					});
					const hasChildren = node.children.length > 0;
					const row: PluginTreeRow = {
						key,
						content,
						cells: {
							tier: node.tier,
							placement: formatPlacementCell(state.placementDisplay[trackId]?.[node.id]),
							budget: formatSoloMinutes(node.soloMinutes),
							coverage: formatGraphCoverageCell(trackCoverage[node.id]),
						},
						...(hasChildren
							? {
									children: buildRows(node.children),
									disclosure: {
										label: `Toggle ${node.title}`,
										expanded: expandedKeys.has(key),
										onChange: (expanded) => {
											if (signal.aborted) return;
											if (expanded) expandedKeys.add(key);
											else expandedKeys.delete(key);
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
			const inspectorSignal = inspectorScope.signal;
			const tierDef = TIER_DEFINITIONS[node.tier];
			const nodeCoverage = currentState.coverage[trackId][node.id];

			const headerBlock = el("div", "os-inspector-header");
			headerBlock.append(el("h3", "os-inspector-title", node.title));
			const badges = el("div", "os-inspector-badges");
			const tierBadgeSlot = el("span");
			const budgetBadgeSlot = el("span");
			badges.append(tierBadgeSlot, budgetBadgeSlot);
			widget(
				ctx.ui.mountBadge(
					tierBadgeSlot,
					{ text: `${node.tier} · ${tierDef.name}` },
					{ signal: inspectorSignal },
				),
				inspectorSignal,
			);
			widget(
				ctx.ui.mountBadge(
					budgetBadgeSlot,
					{ text: `Solo budget: ${formatSoloMinutes(node.soloMinutes)}` },
					{ signal: inspectorSignal },
				),
				inspectorSignal,
			);
			headerBlock.append(badges);

			const quickActions = el("div", "os-inspector-actions");
			mountButton(ctx.ui, quickActions, "Add subtopic", () => openAddDialog(trackId, node), inspectorSignal);
			mountButton(ctx.ui, quickActions, "Rename", () => openRenameDialog(trackId, node), inspectorSignal);
			mountButton(ctx.ui, quickActions, "Annotate", () => openAnnotateDialog(trackId, node), inspectorSignal);
			mountButton(ctx.ui, quickActions, "Move up", () => reorderNode(trackId, node.id, -1), inspectorSignal, {
				disabled: siblingIndex <= 0,
			});
			mountButton(
				ctx.ui,
				quickActions,
				"Recalibrate this branch",
				() => placementView.openBranchPlacement(trackId, node.id),
				inspectorSignal,
			);
			mountButton(ctx.ui, quickActions, "Move down", () => reorderNode(trackId, node.id, 1), inspectorSignal, {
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
				el("p", "os-coverage-status", formatGraphCoverageStatus(nodeCoverage)),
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

			if (node.keywords.length > 0) {
				coverageSection.append(
					el("p", "os-coverage-keywords", `Match keywords: ${formatKeywordsField(node.keywords)}`),
				);
			}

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

			inspector.append(headerBlock, quickActions);
			const summary = currentState.readiness[trackId][node.id];
			if (summary) {
				const section = el("section", "os-inspector-section os-readiness");
				const { blindSolo, reattemptsAfterSolution: after, errorSummary } = summary;
				section.append(
					el("h4", "os-section-heading", "Tier readiness"),
					el("strong", "os-coverage-status", summary.label),
					el("p", "os-notes-body", summary.rationale),
					el("p", "os-muted", `Blind solo · ${blindSolo.solved} of ${blindSolo.total} solved · Highest hint ${blindSolo.maxHintRungUsed}`),
					el("p", "os-muted", `After solution · ${after.solved} of ${after.total} solved · Excluded from readiness`),
				);
				if (errorSummary.topTags.length > 0) {
					section.append(el("h5", "os-section-heading", "Errors in this branch"));
					for (const tag of errorSummary.topTags) {
						section.append(el("p", "os-notes-body",
							`${tag.label} · ${tag.blindSoloCount} blind solo · ${tag.reattemptCount} after solution`));
					}
				}
				inspector.append(section);
			}
			inspector.append(notesSection, coverageSection);
		}

		function render(): void {
			if (signal.aborted || !currentState) return;
			if (!activeTrack || !userSelectedTrack) {
				activeTrack = currentState.settings.defaultTrack;
			}
			const trackId = activeTrack;

			if (currentState.recoveryNotices.length > 0) {
				noticeBanner.replaceChildren(
					...currentState.recoveryNotices.map((notice) => el("p", "os-notice-text", notice)),
				);
				noticeBanner.hidden = false;
			} else {
				noticeBanner.replaceChildren();
				noticeBanner.hidden = true;
			}

			switcher.update({
				value: trackId,
				options: currentState.tracks.map((track) => ({ value: track.id, label: track.id })),
			});
			renderReminders(currentState);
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
			placementView.resumeIfActive(currentState, trackId);
			applySectionVisibility();
			taskBank.update(currentState);
			attemptWorkspace.update(currentState);
		}

		observe((state, loadError) => {
			if (signal.aborted) return;
			if (loadError !== null || !state) {
				currentState = null;
				workspace.hidden = true;
				recovery.show(loadError ?? "Unable to load Olympiad Studio state.");
				setActionError("");
				return;
			}
			const resume = !currentState && state.attempts.find(a => a.contest?.status === "active" && a.contest.selectedAt);
			if (resume) activeSection = "attempt";
			currentState = state;
			recovery.hide();
			workspace.hidden = false;
			render();
			if (resume) attemptWorkspace.openAttempt(resume.id);
		}, signal);

		return () => {
			void attemptWorkspace.flushDirtyDrafts();
			view.abort();
			headerBadgesScope.abort();
			inspectorScope.abort();
			factories.clear();
			records.clear();
			mountedRows.clear();
			root.remove();
		};
	}

	const settingsDeps = {
		ctx,
		getSnapshot: () => snapshot,
		publish,
		refresh,
		observe,
	};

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
	registrations.push(ctx.registerSettings((container, hostSignal) => mountSettingsView(settingsDeps, container, hostSignal)));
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
