import type { PluginFrontendContext } from "learnharness-plugin-api";
import { computeAttemptTimerSnapshot, type AttemptRecord } from "./attempts.ts";
import { openContestSetup } from "./contest-setup-view.ts";
import {
	TIER_IDS,
	TRACK_IDS,
	findSyllabusNode,
	flattenSyllabusNodes,
	formatSoloMinutes,
	isTierId,
	isTrackId,
	type SyllabiByTrack,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { lockIcon, playIcon, uploadIcon } from "./icon.ts";
import type {
	GenerateWarmupTaskOutput,
	ReadTaskSpoilerOutput,
	StartAttemptOutput,
	StateMutationOutput,
	StudioState,
} from "./protocol.ts";
import { openSpoilerUnlockDialog } from "./spoiler-dialog.ts";
import {
	TASK_PROVENANCES,
	TASK_PROVENANCE_LABELS,
	TASK_STATUSES,
	TASK_STATUS_LABELS,
	filterPublicTasks,
	isTaskProvenance,
	isTaskStatus,
	isValidCspImageSrc,
	type PublicTaskView,
	type RevealedSpoilerPayload,
	type TaskFilterCriteria,
	type TaskProvenance,
	type TaskStatus,
} from "./tasks.ts";
import {
	el,
	errorMessage,
	formatDurationMs,
	lifetime,
	mountButton,
	mountMarkdownBlock,
	openStudioDialog,
	setSelectValue,
	widget,
	wrapField,
} from "./ui-helpers.ts";
import { startPendingVerificationWatch } from "./verification-approval-dialog.ts";
import { WARMUP_TIERS } from "./warmup-generator.ts";

export interface TaskBankViewDeps {
	ctx: PluginFrontendContext;
	getSnapshot: () => StudioState | null;
	publish: (next: StudioState) => void;
	signal: AbortSignal;
	onOpenImport: () => void;
	onResumeDraft: (draftId: string) => void;
	onOpenAttempt: (attemptId: string) => void;
	beforeStartAttempt?: () => Promise<void>;
}

export interface TaskBankController {
	readonly element: HTMLElement;
	update(state: StudioState): void;
	selectTask(taskId: string, options?: { resetFiltersIfHidden?: boolean }): void;
}

const PROVENANCE_FILTER_LABELS: Readonly<Record<TaskProvenance, string>> = {
	official: "Official",
	ungrounded: "Ungrounded",
	ai_generated: "AI-generated",
};

function createSelectOption(value: string, label: string, selected = false): HTMLOptionElement {
	const option = el("option", undefined, label);
	option.value = value;
	if (selected) option.selected = true;
	return option;
}

function provenancePillClass(provenance: TaskProvenance): string {
	switch (provenance) {
		case "official":
			return "os-pill os-pill-official";
		case "ungrounded":
			return "os-pill os-pill-ungrounded";
		case "ai_generated":
			return "os-pill os-pill-ai";
	}
}

export function mountTaskBankView(deps: TaskBankViewDeps): TaskBankController {
	const {
		ctx,
		getSnapshot,
		publish,
		signal,
		onOpenImport,
		onResumeDraft,
		onOpenAttempt,
		beforeStartAttempt,
	} = deps;

	const root = el("div", "os-task-bank");
	const draftsBanner = el("section", "os-pending-drafts");
	draftsBanner.setAttribute("aria-label", "Pending AI Parser Drafts");
	draftsBanner.hidden = true;
	const draftsHeading = el("h3", "os-section-heading", "Pending AI Parser Drafts");
	const draftsError = el("p", "os-error");
	draftsError.setAttribute("role", "alert");
	const draftsList = el("div", "os-pending-draft-list");
	draftsBanner.append(draftsHeading, draftsError, draftsList);

	const filtersBar = el("div", "os-task-filters");

	const searchInput = el("input", "os-input");
	searchInput.type = "search";
	searchInput.name = "searchTasks";
	searchInput.setAttribute("aria-label", "Search tasks");
	searchInput.placeholder = "Search title, statement, citation, topic...";

	const trackSelect = el("select", "os-input");
	trackSelect.name = "filterTrack";
	trackSelect.setAttribute("aria-label", "Filter by Track");
	trackSelect.append(createSelectOption("ALL", "All Tracks", true));
	for (const trackId of TRACK_IDS) {
		trackSelect.append(createSelectOption(trackId, trackId));
	}

	const tierSelect = el("select", "os-input");
	tierSelect.name = "filterTier";
	tierSelect.setAttribute("aria-label", "Filter by Tier");
	tierSelect.append(createSelectOption("ALL", "All Tiers", true));
	for (const tier of TIER_IDS) {
		tierSelect.append(createSelectOption(tier, tier));
	}

	const syllabusSelect = el("select", "os-input");
	syllabusSelect.name = "filterSyllabusNode";
	syllabusSelect.setAttribute("aria-label", "Filter by syllabus topic");
	syllabusSelect.append(createSelectOption("ALL", "All syllabus topics", true));

	const provenanceSelect = el("select", "os-input");
	provenanceSelect.name = "filterProvenance";
	provenanceSelect.setAttribute("aria-label", "Filter by provenance");
	provenanceSelect.append(createSelectOption("ALL", "All provenance", true));
	for (const prov of TASK_PROVENANCES) {
		provenanceSelect.append(createSelectOption(prov, PROVENANCE_FILTER_LABELS[prov]));
	}

	const statusSelect = el("select", "os-input");
	statusSelect.name = "filterStatus";
	statusSelect.setAttribute("aria-label", "Filter by status");
	statusSelect.append(createSelectOption("ALL", "All statuses", true));
	for (const status of TASK_STATUSES) {
		statusSelect.append(createSelectOption(status, TASK_STATUS_LABELS[status]));
	}

	const resetSlot = el("div", "os-task-filter-reset");
	filtersBar.append(
		searchInput,
		trackSelect,
		tierSelect,
		syllabusSelect,
		provenanceSelect,
		statusSelect,
		resetSlot,
	);

	const summaryLine = el("p", "os-muted os-task-summary");
	const generateSlot = el("div", "os-actions os-warmup-generate");
	const contestButton = mountButton(ctx.ui, generateSlot, "Mock Contest", () => {
		if (!currentState) return;
		const selected = currentState.attempts.find(a => a.contest?.status === "active" && a.contest.selectedAt);
		if (selected) onOpenAttempt(selected.id);
		else openContestSetup(deps, filterTrack === "ALL" ? currentState.settings.defaultTrack : filterTrack);
	}, signal);
	mountButton(ctx.ui, generateSlot, "Generate Warm-up Task", () => openGenerateWarmupDialog(), signal, {
		variant: "default",
	});

	const mainGrid = el("div", "os-task-main");
	const listPanel = el("section", "os-task-list-panel");
	listPanel.setAttribute("aria-label", "Task bank list");
	const listContainer = el("div", "os-task-list");
	listPanel.append(listContainer);

	const detailPanel = el("section", "os-task-detail");
	detailPanel.setAttribute("aria-label", "Task details");

	mainGrid.append(listPanel, detailPanel);
	root.append(draftsBanner, filtersBar, generateSlot, summaryLine, mainGrid);

	let currentState: StudioState | null = null;
	let selectedTaskId: string | null = null;

	let filterQuery = "";
	let filterTrack: TrackId | "ALL" = "ALL";
	let filterTier: TierId | "ALL" = "ALL";
	let filterSyllabusNodeId = "ALL";
	let filterProvenance: TaskProvenance | "ALL" = "ALL";
	let filterStatus: TaskStatus | "ALL" = "ALL";

	let lastSyllabusRev = -1;
	let lastSyllabusTrackKey: TrackId | "ALL" | null = null;
	let lastRenderedServerNow: string | null = null;
	let lastRenderedRevs: {
		tasks: number;
		attempts: number;
		syllabus: number;
		drafts: number;
		tasksCount: number;
		attemptsCount: number;
		draftsCount: number;
	} | null = null;
	let draftsScope = lifetime(signal);
	let listScope = lifetime(signal);
	let detailScope = lifetime(signal);
	let spoilerScope = lifetime(signal);

	const revealedSpoilers = new Map<string, RevealedSpoilerPayload>();
	const inFlightSpoilers = new Map<string, Promise<RevealedSpoilerPayload>>();

	function spoilerCacheKey(task: Pick<PublicTaskView, "id" | "updatedAt">): string {
		return `${task.id}:${task.updatedAt}`;
	}

	function invalidateSpoilerCacheForTask(taskId: string): void {
		const prefix = `${taskId}:`;
		for (const key of [...revealedSpoilers.keys()]) {
			if (key.startsWith(prefix)) {
				revealedSpoilers.delete(key);
			}
		}
		for (const key of [...inFlightSpoilers.keys()]) {
			if (key.startsWith(prefix)) {
				inFlightSpoilers.delete(key);
			}
		}
	}

	function buildFilterCriteria(): TaskFilterCriteria {
		const criteria: TaskFilterCriteria = {};
		if (filterQuery.trim().length > 0) criteria.query = filterQuery;
		if (filterTrack !== "ALL") criteria.trackId = filterTrack;
		if (filterTier !== "ALL") criteria.tier = filterTier;
		if (filterSyllabusNodeId !== "ALL") criteria.syllabusNodeId = filterSyllabusNodeId;
		if (filterProvenance !== "ALL") criteria.provenance = filterProvenance;
		if (filterStatus !== "ALL") criteria.status = filterStatus;
		return criteria;
	}

	function rebuildSyllabusOptions(syllabi: SyllabiByTrack, syllabusRev: number): void {
		if (lastSyllabusRev === syllabusRev && lastSyllabusTrackKey === filterTrack) return;
		lastSyllabusRev = syllabusRev;
		lastSyllabusTrackKey = filterTrack;

		const previous = filterSyllabusNodeId;
		syllabusSelect.replaceChildren();
		syllabusSelect.append(createSelectOption("ALL", "All syllabus topics"));

		const availableIds = new Set<string>();
		if (filterTrack !== "ALL") {
			for (const entry of flattenSyllabusNodes(syllabi[filterTrack])) {
				availableIds.add(entry.id);
				syllabusSelect.append(createSelectOption(entry.id, `${entry.title} (${entry.tier})`));
			}
		} else {
			for (const trackId of TRACK_IDS) {
				for (const entry of flattenSyllabusNodes(syllabi[trackId])) {
					availableIds.add(entry.id);
					syllabusSelect.append(
						createSelectOption(entry.id, `${trackId}: ${entry.title} (${entry.tier})`),
					);
				}
			}
		}

		if (previous !== "ALL" && availableIds.has(previous)) {
			filterSyllabusNodeId = previous;
			setSelectValue(syllabusSelect, previous);
		} else {
			filterSyllabusNodeId = "ALL";
			setSelectValue(syllabusSelect, "ALL");
		}
	}

	function resetFilters(): void {
		filterQuery = "";
		filterTrack = "ALL";
		filterTier = "ALL";
		filterSyllabusNodeId = "ALL";
		filterProvenance = "ALL";
		filterStatus = "ALL";

		searchInput.value = "";
		setSelectValue(trackSelect, "ALL");
		setSelectValue(tierSelect, "ALL");
		setSelectValue(provenanceSelect, "ALL");
		setSelectValue(statusSelect, "ALL");
		if (currentState) {
			rebuildSyllabusOptions(currentState.syllabi, currentState.revisions.syllabus);
		} else {
			setSelectValue(syllabusSelect, "ALL");
		}
		render();
	}

	mountButton(ctx.ui, resetSlot, "Reset filters", resetFilters, signal, { variant: "outline" });

	searchInput.addEventListener(
		"input",
		() => {
			filterQuery = searchInput.value;
			render();
		},
		{ signal },
	);

	trackSelect.addEventListener(
		"change",
		() => {
			const val = trackSelect.value;
			filterTrack = isTrackId(val) ? val : "ALL";
			if (currentState) {
				rebuildSyllabusOptions(currentState.syllabi, currentState.revisions.syllabus);
			}
			render();
		},
		{ signal },
	);

	tierSelect.addEventListener(
		"change",
		() => {
			const val = tierSelect.value;
			filterTier = isTierId(val) ? val : "ALL";
			render();
		},
		{ signal },
	);

	syllabusSelect.addEventListener(
		"change",
		() => {
			filterSyllabusNodeId = syllabusSelect.value || "ALL";
			render();
		},
		{ signal },
	);

	provenanceSelect.addEventListener(
		"change",
		() => {
			const val = provenanceSelect.value;
			filterProvenance = isTaskProvenance(val) ? val : "ALL";
			render();
		},
		{ signal },
	);

	statusSelect.addEventListener(
		"change",
		() => {
			const val = statusSelect.value;
			filterStatus = isTaskStatus(val) ? val : "ALL";
			render();
		},
		{ signal },
	);

	function fetchRevealedSpoiler(
		task: Pick<PublicTaskView, "id" | "updatedAt">,
	): Promise<RevealedSpoilerPayload> {
		const key = spoilerCacheKey(task);
		const cached = revealedSpoilers.get(key);
		if (cached) return Promise.resolve(cached);
		const pending = inFlightSpoilers.get(key);
		if (pending) return pending;

		const promise = ctx
			.call<ReadTaskSpoilerOutput>("read-task-spoiler", { taskId: task.id })
			.then((res) => {
				if (inFlightSpoilers.get(key) === promise) {
					invalidateSpoilerCacheForTask(task.id);
					revealedSpoilers.set(key, res.spoiler);
				}
				return res.spoiler;
			})
			.finally(() => {
				if (inFlightSpoilers.get(key) === promise) {
					inFlightSpoilers.delete(key);
				}
			});
		inFlightSpoilers.set(key, promise);
		return promise;
	}

	function renderDraftsBanner(): void {
		draftsScope.abort();
		draftsScope = lifetime(signal);
		const draftsSignal = draftsScope.signal;
		draftsList.replaceChildren();
		draftsError.textContent = "";

		if (!currentState || currentState.drafts.length === 0) {
			draftsBanner.hidden = true;
			return;
		}

		draftsBanner.hidden = false;
		draftsHeading.textContent = `Pending AI Parser Drafts (${currentState.drafts.length})`;

		for (const draft of currentState.drafts) {
			const row = el("div", "os-pending-draft-row");
			row.dataset.osDraftId = draft.id;

			const meta = el("div", "os-pending-draft-meta");
			const displayTitle =
				draft.proposal?.title || draft.importedFileName || draft.sourceCitation || "Untitled draft";
			const displayTrack = draft.proposal?.suggestedTrackId ?? draft.preferredTrackId;
			meta.append(
				el("span", "os-pending-draft-title", displayTitle),
				el("span", "os-pill", displayTrack),
				el("span", "os-pill", draft.status),
			);
			if (draft.hasReferenceSolution || draft.hasMarkingScheme) {
				meta.append(el("span", "os-pill os-pill-locked", "Spoiler concealed"));
			}

			const rowActions = el("div", "os-actions");
			const resumeLabel = draft.status === "ready" ? "Review & Confirm" : "View status";
			mountButton(
				ctx.ui,
				rowActions,
				resumeLabel,
				() => {
					onResumeDraft(draft.id);
				},
				draftsSignal,
				{ variant: draft.status === "ready" ? "default" : "outline" },
			);
			mountButton(
				ctx.ui,
				rowActions,
				"Discard",
				async () => {
					const latest = getSnapshot();
					if (!latest || signal.aborted) return;
					draftsError.textContent = "";
					try {
						const result = await ctx.call<StateMutationOutput>("discard-parser-draft", {
							draftId: draft.id,
							expectedRevision: latest.revisions.drafts,
						});
						if (!signal.aborted) {
							publish(result.state);
						}
					} catch (cause) {
						if (!signal.aborted) {
							draftsError.textContent = errorMessage(cause);
						}
					}
				},
				draftsSignal,
				{ variant: "ghost" },
			);

			row.append(meta, rowActions);
			draftsList.append(row);
		}
	}

	function updateRowHighlights(): void {
		for (const row of listContainer.querySelectorAll<HTMLButtonElement>(".os-task-row")) {
			const isSelected = row.dataset.osTaskId === selectedTaskId;
			row.dataset.selected = isSelected ? "true" : "false";
			row.setAttribute("aria-pressed", isSelected ? "true" : "false");
		}
	}

	function renderDetail(filteredTasks: readonly PublicTaskView[]): void {
		detailScope.abort();
		detailScope = lifetime(signal);
		const detailSignal = detailScope.signal;
		detailPanel.replaceChildren();

		if (!currentState) return;
		const task = filteredTasks.find((entry) => entry.id === selectedTaskId);
		if (!task) {
			detailPanel.append(
				el(
					"p",
					"os-muted",
					currentState.tasks.length === 0
						? "Import your first olympiad task to populate the Task Bank."
						: "Select a task to inspect its statement, diagrams, and Spoiler Lock status.",
				),
			);
			return;
		}

		const header = el("div", "os-task-detail-header");
		header.append(el("h3", "os-task-detail-title", task.title));
		if (task.sourceCitation) {
			header.append(el("p", "os-muted", `Source: ${task.sourceCitation}`));
		}

		const badges = el("div", "os-task-detail-badges");
		const addBadge = (text: string): void => {
			const slot = el("span");
			badges.append(slot);
			widget(ctx.ui.mountBadge(slot, { text }, { signal: detailSignal }), detailSignal);
		};

		addBadge(`${task.trackId} · ${task.tier}`);
		addBadge(`Solo budget: ${formatSoloMinutes(task.soloMinutes)}`);
		addBadge(TASK_PROVENANCE_LABELS[task.provenance]);
		addBadge(TASK_STATUS_LABELS[task.status]);
		if (task.solutionViewedAt !== null) {
			addBadge("Solution viewed");
		} else if (task.spoilerLock.state === "locked") {
			addBadge("Spoiler locked");
		}

		header.append(badges);

		const attemptStats = el("div", "os-attempt-stats");
		attemptStats.append(
			el("span", "os-attempt-stat", `Blind solo attempts: ${task.blindSoloAttemptCount}`),
			el("span", "os-attempt-stat", `Re-attempts (after solution): ${task.reAttemptCount}`),
		);
		if (task.solutionViewedAt !== null) {
			attemptStats.append(
				el("span", "os-attempt-stat", `Solution viewed: ${task.solutionViewedAt}`),
			);
		}
		header.append(attemptStats);

		const taskAttempts = currentState.attempts
			.filter((entry) => entry.taskId === task.id)
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		const activeAttempt = taskAttempts.find((entry) => entry.status === "in_progress");
		const inContest = activeAttempt?.contest?.status === "active";
		const contestRunning = currentState.attempts.some(a => a.contest?.status === "active");

		const launchBox = el("div", "os-attempt-launch");
		const launchError = el("p", "os-error");
		if (contestRunning && !inContest) {
			launchBox.append(el("p", "os-muted", "The contest clock is running. Submit or abort the contest before opening other attempts."));
		} else if (activeAttempt) {
			const modeText = activeAttempt.contest ? "Mock Contest" : activeAttempt.timer.strictTimed ? "Strict Timed" : "Flexible";
			const timerText = activeAttempt.stage === "postmortem" ? "Post-mortem"
				: activeAttempt.stage === "critique" ? "Awaiting critique"
					: activeAttempt.timer.state === "paused" ? "Paused" : "Running";
			launchBox.append(
				el("p", "os-attempt-launch-status", `In progress · ${modeText} · ${timerText}`),
			);
			const launchActions = el("div", "os-actions");
			mountButton(
				ctx.ui,
				launchActions,
				activeAttempt.contest ? "Open contest task" : activeAttempt.stage === "postmortem" ? "Open post-mortem" : "Resume Solo Attempt",
				() => {
					onOpenAttempt(activeAttempt.id);
				},
				detailSignal,
				{ variant: "default", icon: playIcon },
			);
			launchBox.append(launchActions);
		} else {
			const strictLabel = el("label", "os-checkbox-label");
			const strictCheckbox = el("input");
			strictCheckbox.type = "checkbox";
			strictCheckbox.name = "strictTimed";
			strictLabel.append(strictCheckbox, el("span", undefined, "Strict Timed (disables pause)"));

			const provenanceText =
				task.nextAttemptProvenance === "blind_solo"
					? "Next attempt records as: blind solo"
					: "Next attempt records as: re-attempt (after solution)";
			const launchActions = el("div", "os-actions");
			mountButton(
				ctx.ui,
				launchActions,
				"Start Solo Attempt",
				async () => {
					if (detailSignal.aborted) return;
					const strictTimed = strictCheckbox.checked;
					launchError.textContent = "";
					launchError.removeAttribute("role");
					try {
						if (beforeStartAttempt) {
							await beforeStartAttempt();
						}
						const latest = getSnapshot();
						if (!latest || signal.aborted) return;
						const res = await ctx.call<StartAttemptOutput>("start-attempt", {
							taskId: task.id,
							strictTimed,
							expectedRevision: latest.revisions.attempts,
						});
						if (signal.aborted) return;
						publish(res.state);
						onOpenAttempt(res.attempt.id);
					} catch (cause) {
						if (!detailSignal.aborted) {
							launchError.textContent = errorMessage(cause);
							launchError.setAttribute("role", "alert");
						}
					}
				},
				detailSignal,
				{ variant: "default", icon: playIcon },
			);
			launchBox.append(strictLabel, el("p", "os-muted", provenanceText), launchError, launchActions);
		}
		header.append(launchBox);

		detailPanel.append(header);

		if (taskAttempts.length > 0) {
			const historySection = el("section", "os-task-detail-section os-attempt-history-section");
			historySection.append(el("h4", "os-section-heading", "Attempts"));
			const historyList = el("div", "os-attempt-history-list");
			const refNowMs = Date.parse(currentState.serverNow);
			const effectiveNow = Number.isFinite(refNowMs) ? refNowMs : Date.now();
			const formatOutcome = (att: AttemptRecord): string => {
				if (att.stage === "postmortem") return "Post-mortem";
				if (att.stage === "critique") return "Awaiting critique";
				if (att.status === "in_progress") {
					return att.timer.state === "paused" ? "Paused" : "In progress";
				}
				if (att.outcome === "solved") return "Solved";
				if (att.outcome === "partial") return "Partial";
				return "Abandoned";
			};
			for (const att of taskAttempts) {
				const row = el("div", "os-attempt-history-row");
				row.dataset.osAttemptId = att.id;
				const snap = computeAttemptTimerSnapshot(att, effectiveNow);
				const meta = el("div", "os-attempt-history-meta");
				meta.append(
					el(
						"span",
						"os-pill",
						att.provenance === "blind_solo" ? "Blind solo" : "Re-attempt (after solution)",
					),
					el("span", "os-pill", att.contest ? "Mock Contest" : att.timer.strictTimed ? "Strict Timed" : "Flexible"),
					el("span", "os-pill", formatOutcome(att)),
					el(
						"span",
						"os-muted os-timer-inline",
						`Active ${formatDurationMs(snap.activeTimeMs)} · Wall ${formatDurationMs(snap.wallTimeMs)}`,
					),
				);
				const rowActions = el("div", "os-actions");
				mountButton(
					ctx.ui,
					rowActions,
					"Open",
					() => onOpenAttempt(att.id),
					detailSignal,
					{ variant: "outline", disabled: contestRunning && att.contest?.status !== "active" },
				);
				row.append(meta, rowActions);
				historyList.append(row);
			}
			historySection.append(historyList);
			detailPanel.append(historySection);
		}

		const statementSection = el("section", "os-task-detail-section");
		statementSection.append(el("h4", "os-section-heading", "Statement"));
		mountMarkdownBlock(ctx.ui, statementSection, task.statement, detailSignal);
		detailPanel.append(statementSection);

		if (task.subparts.length > 0) {
			const subpartsSection = el("section", "os-task-detail-section");
			subpartsSection.append(el("h4", "os-section-heading", "Sub-parts"));
			const subpartsList = el("div", "os-subparts-list");
			for (const part of task.subparts) {
				const card = el("div", "os-subpart-card");
				const partHeader = el("div", "os-subpart-header");
				partHeader.append(el("strong", undefined, part.label));
				if (part.maxPoints !== undefined) {
					partHeader.append(el("span", "os-muted", `${part.maxPoints} pts`));
				}
				card.append(partHeader);
				mountMarkdownBlock(ctx.ui, card, part.prompt, detailSignal);
				subpartsList.append(card);
			}
			subpartsSection.append(subpartsList);
			detailPanel.append(subpartsSection);
		}

		if (task.diagrams.length > 0) {
			const diagramsSection = el("section", "os-task-detail-section");
			diagramsSection.append(el("h4", "os-section-heading", "Diagrams"));
			const grid = el("div", "os-diagrams-grid");
			for (const diagram of task.diagrams) {
				if (isValidCspImageSrc(diagram.src, diagram.mimeType)) {
					const figure = el("figure", "os-diagram-card");
					const img = el("img", "os-diagram-img");
					img.src = diagram.src;
					img.alt = diagram.caption || "Task diagram";
					figure.append(img);
					if (diagram.caption) {
						figure.append(el("figcaption", "os-diagram-caption", diagram.caption));
					}
					grid.append(figure);
				} else {
					const blocked = el("div", "os-diagram-card");
					blocked.append(el("p", "os-error", "Blocked diagram with disallowed image source."));
					grid.append(blocked);
				}
			}
			diagramsSection.append(grid);
			detailPanel.append(diagramsSection);
		}

		if (task.workspaceLinks?.ioiTestdataPath || task.workspaceLinks?.iaioWorkspacePath) {
			const wsSection = el("section", "os-task-detail-section");
			wsSection.append(el("h4", "os-section-heading", "Local workspace"));
			if (task.workspaceLinks.ioiTestdataPath) {
				const row = el("p", "os-workspace-path");
				row.append(
					el("span", "os-label", "IOI testdata path: "),
					el("code", "os-code-path", task.workspaceLinks.ioiTestdataPath),
				);
				wsSection.append(row);
			}
			if (task.workspaceLinks.iaioWorkspacePath) {
				const row = el("p", "os-workspace-path");
				row.append(
					el("span", "os-label", "IAIO workspace path: "),
					el("code", "os-code-path", task.workspaceLinks.iaioWorkspacePath),
				);
				wsSection.append(row);
			}
			detailPanel.append(wsSection);
		}

		const syllabusSection = el("section", "os-task-detail-section");
		syllabusSection.append(el("h4", "os-section-heading", "Linked syllabus topics"));
		if (task.syllabusNodeIds.length > 0) {
			const list = el("ul", "os-matched-props");
			const trackNodes = currentState.syllabi[task.trackId];
			for (const nodeId of task.syllabusNodeIds) {
				const node = findSyllabusNode(trackNodes, nodeId);
				list.append(el("li", undefined, node ? `${node.title} (${node.tier})` : nodeId));
			}
			syllabusSection.append(list);
		} else {
			syllabusSection.append(el("p", "os-muted", "No linked syllabus topics."));
		}
		detailPanel.append(syllabusSection);

		const spoilerSection = el("section", "os-task-detail-section os-spoiler-section");
		spoilerSection.append(el("h4", "os-section-heading", "Reference solution & marking scheme"));

		if (contestRunning) {
			spoilerSection.append(el("p", "os-muted", "Solutions and marking schemes are hidden until the contest ends."));
		} else if (task.spoilerLock.state === "none") {
			const note =
				task.provenance === "ai_generated"
					? "No official reference solution or marking scheme is attached to this AI-generated warm-up task."
					: "No official reference solution or marking scheme was attached to this task (Ungrounded (AI-derived)).";
			spoilerSection.append(el("p", "os-muted", note));
		} else if (task.spoilerLock.state === "locked") {
			const lockInfo = task.spoilerLock;
			const box = el("div", "os-spoiler-locked-box");
			const storedItems: string[] = [];
			if (lockInfo.hasReferenceSolution) storedItems.push("Reference Solution");
			if (lockInfo.hasMarkingScheme) storedItems.push("Marking Scheme");

			const badgeSlot = el("span");
			widget(
				ctx.ui.mountBadge(badgeSlot, { text: "Spoiler locked" }, { signal: detailSignal }),
				detailSignal,
			);
			box.append(
				badgeSlot,
				el(
					"p",
					"os-muted",
					`Concealed on disk: ${storedItems.join(" & ")}. Unlocking requires two-step confirmation and permanently marks this Task as solution-viewed.`,
				),
			);

			const unlockLabel =
				lockInfo.hasReferenceSolution && lockInfo.hasMarkingScheme
					? "Unlock solution & marking scheme..."
					: lockInfo.hasMarkingScheme
						? "Unlock marking scheme..."
						: "Unlock reference solution...";
			const actionsRow = el("div", "os-actions");
			mountButton(
				ctx.ui,
				actionsRow,
				unlockLabel,
				() => {
					openSpoilerUnlockDialog({
						ctx,
						getSnapshot,
						publish,
						parentSignal: spoilerScope.signal,
						task: {
							id: task.id,
							title: task.title,
							hasReferenceSolution: lockInfo.hasReferenceSolution,
							hasMarkingScheme: lockInfo.hasMarkingScheme,
						},
						onUnlocked: (unlockedTaskId) => {
							invalidateSpoilerCacheForTask(unlockedTaskId);
							selectedTaskId = unlockedTaskId;
						},
					});
				},
				detailSignal,
				{ variant: "outline", icon: lockIcon },
			);
			box.append(actionsRow);
			spoilerSection.append(box);
		} else {
			const unlockedBox = el("div", "os-spoiler-unlocked-box");
			const unlockedBadgeSlot = el("span");
			widget(
				ctx.ui.mountBadge(unlockedBadgeSlot, { text: "Solution viewed" }, { signal: detailSignal }),
				detailSignal,
			);
			unlockedBox.append(
				unlockedBadgeSlot,
				el(
					"p",
					"os-muted",
					"Future attempts record as: re-attempt (after solution).",
				),
			);

			const contentHost = el("div", "os-spoiler-revealed-content");
			unlockedBox.append(contentHost);
			spoilerSection.append(unlockedBox);

			const renderRevealed = (spoiler: RevealedSpoilerPayload): void => {
				if (detailSignal.aborted) return;
				contentHost.replaceChildren();
				if (spoiler.referenceSolution) {
					const refBlock = el("div", "os-spoiler-block");
					refBlock.append(el("h5", "os-section-heading", "Reference Solution"));
					mountMarkdownBlock(ctx.ui, refBlock, spoiler.referenceSolution, detailSignal);
					contentHost.append(refBlock);
				}
				if (spoiler.markingScheme) {
					const schemeBlock = el("div", "os-spoiler-block");
					schemeBlock.append(el("h5", "os-section-heading", "Marking Scheme"));
					mountMarkdownBlock(ctx.ui, schemeBlock, spoiler.markingScheme, detailSignal);
					contentHost.append(schemeBlock);
				}
			};

			const cached = revealedSpoilers.get(spoilerCacheKey(task));
			if (cached) {
				renderRevealed(cached);
			} else {
				contentHost.append(el("p", "os-muted", "Loading revealed solution..."));
				void fetchRevealedSpoiler(task).then(
					(spoiler) => {
						renderRevealed(spoiler);
					},
					(cause) => {
						if (!detailSignal.aborted) {
							contentHost.replaceChildren(el("p", "os-error", errorMessage(cause)));
						}
					},
				);
			}
		}

		detailPanel.append(spoilerSection);
	}

	function openGenerateWarmupDialog(): void {
		const state = getSnapshot();
		if (!state || signal.aborted) return;
		const trackId = filterTrack !== "ALL" ? filterTrack : state.settings.defaultTrack;
		openStudioDialog(
			ctx.ui,
			ctx.signal,
			"Generate Warm-up Task",
			signal,
			({ body, actions, signal: dialogSignal, run, setError, close }) => {
				const tierSelect = el("select", "os-input");
				tierSelect.name = "warmupTier";
				tierSelect.setAttribute("aria-label", "Warm-up Tier");
				for (const tier of WARMUP_TIERS) {
					tierSelect.append(createSelectOption(tier, tier, tier === "T1"));
				}
				const nodeSelect = el("select", "os-input");
				nodeSelect.name = "warmupSyllabusNode";
				nodeSelect.setAttribute("aria-label", "Warm-up syllabus topic");
				const nodes = flattenSyllabusNodes(state.syllabi[trackId]);
				const selectedNodeId =
					filterSyllabusNodeId !== "ALL" ? filterSyllabusNodeId : (nodes[0]?.id ?? "");
				for (const node of nodes) {
					nodeSelect.append(
						createSelectOption(node.id, `${node.title} (${node.tier})`, node.id === selectedNodeId),
					);
				}
				const focusInput = el("input", "os-input");
				focusInput.type = "text";
				focusInput.name = "warmupFocus";
				focusInput.setAttribute("aria-label", "Optional warm-up focus");
				body.append(
					el("p", "os-muted", `Generate a spoiler-locked AI-generated warm-up for Track ${trackId}. Only T1 and T2 are available.`),
					wrapField(body, "Tier", tierSelect),
					wrapField(body, "Syllabus topic", nodeSelect),
					wrapField(body, "Focus (optional)", focusInput),
				);

				let generationId: string | null = state.activeWarmupGenerationId;
				mountButton(
					ctx.ui,
					actions,
					"Generate",
					run(async () => {
						const latest = getSnapshot();
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						const stopWatch = startPendingVerificationWatch({
							ctx,
							signal: dialogSignal,
							getSnapshot,
							publish,
							onCancel: async () => {
								const latest = await ctx.call<StudioState>("get-state");
								publish(latest);
								const pendingId = latest.activeWarmupGenerationId ?? generationId;
								if (pendingId) {
									await ctx.call("cancel-warmup-generation", { generationId: pendingId });
								}
							},
						});
						try {
							const result = await ctx.call<GenerateWarmupTaskOutput>("generate-warmup-task", {
								trackId,
								tier: tierSelect.value,
								syllabusNodeId: nodeSelect.value,
								...(focusInput.value.trim() ? { focus: focusInput.value.trim() } : {}),
								expectedRevision: latest.revisions.tasks,
							});
							if (dialogSignal.aborted) return;
							publish(result.state);
							close();
						} finally {
							stopWatch();
						}
					}),
					dialogSignal,
					{ variant: "default" },
				);
				mountButton(
					ctx.ui,
					actions,
					"Cancel",
					() => {
						void (async () => {
							try {
								const latest = await ctx.call<StudioState>("get-state");
								publish(latest);
								const pendingId = latest.activeWarmupGenerationId ?? generationId;
								if (pendingId) {
									await ctx.call("cancel-warmup-generation", { generationId: pendingId });
								}
							} catch {
								/* Closing the dialog still proceeds if cancel cannot be delivered. */
							}
							close();
						})();
					},
					dialogSignal,
					{ variant: "ghost" },
				);
				void setError;
			},
			{ hideDefaultCancel: true, dialogClassName: "os-warmup-dialog" },
		);
	}

	function render(): void {
		if (signal.aborted || !currentState) return;
		contestButton.update({
			label: currentState.attempts.some(a => a.contest?.status === "active") ? "Resume contest" : "Mock Contest",
		});
		renderDraftsBanner();
		rebuildSyllabusOptions(currentState.syllabi, currentState.revisions.syllabus);

		const total = currentState.tasks.length;
		const filtered = filterPublicTasks(currentState.tasks, buildFilterCriteria(), currentState.syllabi);
		summaryLine.textContent =
			total === 0
				? "0 tasks in Task Bank"
				: `Showing ${filtered.length} of ${total} ${total === 1 ? "task" : "tasks"}`;

		if (!selectedTaskId || !filtered.some((entry) => entry.id === selectedTaskId)) {
			selectedTaskId = filtered[0]?.id ?? null;
		}

		listScope.abort();
		listScope = lifetime(signal);
		const listSignal = listScope.signal;
		listContainer.replaceChildren();

		if (total === 0) {
			const emptyBox = el("div", "os-task-empty");
			emptyBox.append(el("p", "os-muted", "No tasks imported yet."));
			mountButton(ctx.ui, emptyBox, "Import task", onOpenImport, listSignal, {
				variant: "default",
				icon: uploadIcon,
			});
			listContainer.append(emptyBox);
		} else if (filtered.length === 0) {
			listContainer.append(el("p", "os-muted os-task-empty", "No tasks match the current filters."));
		} else {
			for (const task of filtered) {
				const btn = el("button", "os-task-row");
				btn.type = "button";
				btn.dataset.osTaskId = task.id;
				const isSelected = task.id === selectedTaskId;
				btn.dataset.selected = isSelected ? "true" : "false";
				btn.setAttribute("aria-pressed", isSelected ? "true" : "false");

				const rowHeader = el("div", "os-task-row-header");
				rowHeader.append(
					el("span", "os-task-row-title", task.title),
					el("span", "os-task-row-track", `${task.trackId} · ${task.tier}`),
				);

				const rowMeta = el("div", "os-task-row-meta");
				rowMeta.append(
					el("span", provenancePillClass(task.provenance), TASK_PROVENANCE_LABELS[task.provenance]),
					el("span", "os-pill", TASK_STATUS_LABELS[task.status]),
				);
				if (task.spoilerLock.state === "locked") {
					rowMeta.append(el("span", "os-pill os-pill-locked", "Spoiler locked"));
				} else if (task.spoilerLock.state === "unlocked") {
					rowMeta.append(el("span", "os-pill os-pill-unlocked", "Solution viewed"));
				}

				btn.append(rowHeader, rowMeta);
				btn.addEventListener(
					"click",
					() => {
						if (signal.aborted) return;
						selectedTaskId = task.id;
						updateRowHighlights();
						renderDetail(filtered);
					},
					{ signal: listSignal },
				);
				listContainer.append(btn);
			}
		}

		renderDetail(filtered);
	}

	return {
		element: root,
		update(state: StudioState): void {
			const selectedHasInProgressAttempt =
				selectedTaskId !== null &&
				state.attempts.some(
					(entry) => entry.taskId === selectedTaskId && entry.status === "in_progress",
				);
			const serverNowChangedForActive =
				selectedHasInProgressAttempt && state.serverNow !== lastRenderedServerNow;
			const unchanged =
				currentState !== null &&
				lastRenderedRevs !== null &&
				!serverNowChangedForActive &&
				lastRenderedRevs.tasks === state.revisions.tasks &&
				lastRenderedRevs.attempts === state.revisions.attempts &&
				lastRenderedRevs.syllabus === state.revisions.syllabus &&
				lastRenderedRevs.drafts === state.revisions.drafts &&
				lastRenderedRevs.tasksCount === state.tasks.length &&
				lastRenderedRevs.attemptsCount === state.attempts.length &&
				lastRenderedRevs.draftsCount === state.drafts.length;
			currentState = state;
			if (unchanged) return;
			if (state.attempts.some(a => a.contest?.status === "active")) {
				spoilerScope.abort();
				revealedSpoilers.clear();
				inFlightSpoilers.clear();
			} else if (spoilerScope.signal.aborted) {
				spoilerScope = lifetime(signal);
			}
			lastRenderedServerNow = state.serverNow;
			lastRenderedRevs = {
				tasks: state.revisions.tasks,
				attempts: state.revisions.attempts,
				syllabus: state.revisions.syllabus,
				drafts: state.revisions.drafts,
				tasksCount: state.tasks.length,
				attemptsCount: state.attempts.length,
				draftsCount: state.drafts.length,
			};
			render();
		},
		selectTask(taskId: string, options?: { resetFiltersIfHidden?: boolean }): void {
			selectedTaskId = taskId;
			if (currentState && options?.resetFiltersIfHidden) {
				const visible = filterPublicTasks(
					currentState.tasks,
					buildFilterCriteria(),
					currentState.syllabi,
				);
				if (!visible.some((entry) => entry.id === taskId)) {
					resetFilters();
					return;
				}
			}
			render();
		},
	};
}
