import type { PluginFrontendContext, PluginWidgetHandle, PluginBadgeProps } from "learnharness-plugin-api";
import {
	TIER_DEFINITIONS,
	TIER_IDS,
	isTierId,
	isTrackId,
	type SyllabusNode,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { lockIcon, plusIcon, uploadIcon } from "./icon.ts";
import type { PublicParserDraftView } from "./parser-worker.ts";
import type {
	CommitParserDraftOutput,
	CreateTaskOutput,
	StartParserDraftOutput,
	StateMutationOutput,
	StudioState,
} from "./protocol.ts";
import {
	ALLOWED_DIAGRAM_MIME_TYPES,
	MAX_TASK_DIAGRAMS,
	TASK_PROVENANCE_LABELS,
	deriveTaskProvenance,
	isTaskSourceKind,
	isValidCspImageSrc,
	type TaskDiagramAttachment,
	type TaskOriginFormat,
	type TaskSourceKind,
	type TaskSpoilerVault,
	type TaskSubpart,
	type TaskWorkspaceLinks,
} from "./tasks.ts";
import {
	createClientRequestId,
	createTierSelect,
	createTrackSelect,
	el,
	errorMessage,
	lifetime,
	mountButton,
	mountMarkdownBlock,
	openStudioDialog,
	readImageFileAsDataUrl,
	widget,
	wrapField,
	type StateObserver,
} from "./ui-helpers.ts";

export interface ImportDialogDeps {
	ctx: PluginFrontendContext;
	getSnapshot: () => StudioState | null;
	publish: (next: StudioState) => void;
	observe: (observer: StateObserver, signal: AbortSignal) => void;
	parentSignal: AbortSignal;
	initialTrackId: TrackId;
	preferredTier?: TierId;
	resumeDraftId?: string;
	onImported: (taskId: string, trackId: TrackId) => void;
}

type ImportStage = "source" | "parsing" | "confirm";
type SpoilerFieldKind = "referenceSolution" | "markingScheme";

interface ConcealedSpoilerField {
	text: string;
	concealed: boolean;
	label: string | null;
}

type ConcealedSpoilerState = Record<SpoilerFieldKind, ConcealedSpoilerField>;

interface EditableSubpart {
	id: string;
	label: string;
	prompt: string;
	maxPointsText: string;
}

const IMPORT_SOURCE_KIND_OPTIONS: ReadonlyArray<{ value: TaskSourceKind; label: string }> = [
	{ value: "curated_external", label: "Curated external olympiad archive" },
	{ value: "general_textbook", label: "General / textbook Task (T1-T2 only)" },
];

const DIAGRAM_ACCEPT = ALLOWED_DIAGRAM_MIME_TYPES.join(",");
const DOC_ACCEPT = ".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain";

function isPdfFile(file: File): boolean {
	return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function createSourceKindSelect(initial: TaskSourceKind): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = "sourceKind";
	for (const opt of IMPORT_SOURCE_KIND_OPTIONS) {
		const option = el("option", undefined, opt.label);
		option.value = opt.value;
		if (opt.value === initial) option.selected = true;
		select.append(option);
	}
	return select;
}

function createOptionalTierSelect(initial: TierId | ""): HTMLSelectElement {
	const select = el("select", "os-input");
	select.name = "preferredTier";
	const autoOption = el("option", undefined, "Auto (let parser suggest)");
	autoOption.value = "";
	if (initial === "") autoOption.selected = true;
	select.append(autoOption);
	for (const tier of TIER_IDS) {
		const def = TIER_DEFINITIONS[tier];
		const option = el("option", undefined, `${tier} — ${def.name}`);
		option.value = tier;
		if (tier === initial) option.selected = true;
		select.append(option);
	}
	return select;
}

function extractHeadingTitle(markdown: string): string {
	for (const line of markdown.split(/\r?\n/)) {
		const match = /^#+\s+(.+)$/.exec(line.trim());
		if (match?.[1]) {
			return match[1].trim().slice(0, 120);
		}
	}
	return "";
}

function flattenWithDepth(
	nodes: readonly SyllabusNode[],
	depth = 0,
): Array<{ node: SyllabusNode; depth: number }> {
	const result: Array<{ node: SyllabusNode; depth: number }> = [];
	for (const node of nodes) {
		result.push({ node, depth });
		result.push(...flattenWithDepth(node.children, depth + 1));
	}
	return result;
}

export function openImportTaskDialog(deps: ImportDialogDeps): void {
	const {
		ctx,
		getSnapshot,
		publish,
		observe,
		parentSignal,
		initialTrackId,
		preferredTier: initialPreferredTier,
		resumeDraftId,
		onImported,
	} = deps;
	if (parentSignal.aborted || ctx.signal.aborted) return;

	openStudioDialog(
		ctx.ui,
		ctx.signal,
		"Import task",
		parentSignal,
		({ body, actions, signal: dialogSignal, run, setError, close }) => {
			let stage: ImportStage = "source";
			let stageScope = lifetime(dialogSignal);
			let diagramSeq = 0;
			let subpartSeq = 0;

			let preferredTrackId: TrackId = initialTrackId;
			let sourceKind: TaskSourceKind = "curated_external";
			let preferredTier: TierId | "" = initialPreferredTier ?? "";
			let sourceCitation = "";
			let rawStatementMarkdown = "";
			let originFormat: TaskOriginFormat = "markdown";
			let importedFileName: string | undefined;
			let conversionNotices: string[] = [];
			let diagrams: TaskDiagramAttachment[] = [];
			let ioiTestdataPath = "";
			let iaioWorkspacePath = "";

			// Concealed spoiler text stays exclusively in closure memory outside Stage 2/3 DOM.
			const concealedSpoiler: ConcealedSpoilerState = {
				referenceSolution: { text: "", concealed: false, label: null },
				markingScheme: { text: "", concealed: false, label: null },
			};

			let activeDraftId: string | null = null;
			let activeDraft: PublicParserDraftView | null = null;
			let carriedDraftId: string | null = null;
			const carriedFromDisk = {
				referenceSolution: false,
				markingScheme: false,
			};

			let confirmTitle = "";
			let confirmStatement = "";
			let confirmTrackId: TrackId = initialTrackId;
			let confirmTier: TierId = "T3";
			let confirmSourceKind: TaskSourceKind = "curated_external";
			let confirmSourceCitation = "";
			let confirmSyllabusNodeIds = new Set<string>();
			let confirmSubparts: EditableSubpart[] = [];
			let confirmWarnings: string[] = [];

			const supportsDocuments = typeof ctx.documents?.toMarkdown === "function";

			function nextDiagramId(): string {
				const used = new Set(diagrams.map((item) => item.id));
				do {
					diagramSeq += 1;
				} while (used.has(`diag-${diagramSeq}`));
				return `diag-${diagramSeq}`;
			}

			function nextSubpartId(): string {
				const used = new Set(confirmSubparts.map((part) => part.id));
				do {
					subpartSeq += 1;
				} while (used.has(`part-${subpartSeq}`));
				return `part-${subpartSeq}`;
			}

			function buildSpoilerVault(): TaskSpoilerVault | undefined {
				const ref = concealedSpoiler.referenceSolution.text.trim();
				const scheme = concealedSpoiler.markingScheme.text.trim();
				if (!ref && !scheme) return undefined;
				return {
					...(ref ? { referenceSolution: ref } : {}),
					...(scheme ? { markingScheme: scheme } : {}),
				};
			}

			function concealPastedSpoilers(): void {
				if (
					concealedSpoiler.referenceSolution.text.trim().length > 0 &&
					!concealedSpoiler.referenceSolution.concealed
				) {
					concealedSpoiler.referenceSolution.concealed = true;
					concealedSpoiler.referenceSolution.label = "Pasted reference solution";
				}
				if (
					concealedSpoiler.markingScheme.text.trim().length > 0 &&
					!concealedSpoiler.markingScheme.concealed
				) {
					concealedSpoiler.markingScheme.concealed = true;
					concealedSpoiler.markingScheme.label = "Pasted marking scheme";
				}
			}

			function buildWorkspaceLinks(trackId: TrackId): TaskWorkspaceLinks | undefined {
				if (trackId === "IOI") {
					const trimmed = ioiTestdataPath.trim();
					return trimmed ? { ioiTestdataPath: trimmed } : undefined;
				}
				if (trackId === "IAIO") {
					const trimmed = iaioWorkspacePath.trim();
					return trimmed ? { iaioWorkspacePath: trimmed } : undefined;
				}
				return undefined;
			}

			function getSpoilerPresence(): { hasRef: boolean; hasScheme: boolean; hasAny: boolean } {
				const usesCarriedFlags =
					carriedDraftId !== null && (activeDraft === null || activeDraft.id === carriedDraftId);
				const hasRef =
					concealedSpoiler.referenceSolution.text.trim().length > 0 ||
					(usesCarriedFlags
						? carriedFromDisk.referenceSolution
						: Boolean(activeDraft?.hasReferenceSolution));
				const hasScheme =
					concealedSpoiler.markingScheme.text.trim().length > 0 ||
					(usesCarriedFlags
						? carriedFromDisk.markingScheme
						: Boolean(activeDraft?.hasMarkingScheme));
				return { hasRef, hasScheme, hasAny: hasRef || hasScheme };
			}

			function hasDiskOnlyCarriedSpoiler(draft: PublicParserDraftView | null): boolean {
				if (!draft) return false;
				return (
					(draft.hasReferenceSolution && concealedSpoiler.referenceSolution.text.trim().length === 0) ||
					(draft.hasMarkingScheme && concealedSpoiler.markingScheme.text.trim().length === 0)
				);
			}

			function rememberDiskCarriedSpoiler(draft: PublicParserDraftView): void {
				carriedDraftId = draft.id;
				carriedFromDisk.referenceSolution =
					draft.hasReferenceSolution && concealedSpoiler.referenceSolution.text.trim().length === 0;
				carriedFromDisk.markingScheme =
					draft.hasMarkingScheme && concealedSpoiler.markingScheme.text.trim().length === 0;
				if (carriedFromDisk.referenceSolution) {
					concealedSpoiler.referenceSolution.concealed = true;
					concealedSpoiler.referenceSolution.label = "Saved reference solution";
				}
				if (carriedFromDisk.markingScheme) {
					concealedSpoiler.markingScheme.concealed = true;
					concealedSpoiler.markingScheme.label = "Saved marking scheme";
				}
			}

			async function returnToInputFromDraft(): Promise<void> {
				setError("");
				const isTrackedCarriedDraft = activeDraft !== null && carriedDraftId === activeDraft.id;
				if (isTrackedCarriedDraft) {
					if (!carriedFromDisk.referenceSolution && !carriedFromDisk.markingScheme) {
						await discardActiveDraftBestEffort();
						if (dialogSignal.aborted) return;
						carriedDraftId = null;
					}
				} else if (activeDraft && hasDiskOnlyCarriedSpoiler(activeDraft)) {
					rememberDiskCarriedSpoiler(activeDraft);
				} else {
					await discardActiveDraftBestEffort();
					if (dialogSignal.aborted) return;
					if (carriedDraftId === activeDraftId) {
						carriedDraftId = null;
						carriedFromDisk.referenceSolution = false;
						carriedFromDisk.markingScheme = false;
					}
				}
				activeDraftId = null;
				activeDraft = null;
				stage = "source";
				renderStage();
			}

			async function discardDraftByIdBestEffort(draftIdToDiscard: string | null): Promise<void> {
				if (!draftIdToDiscard) return;
				const latest = getSnapshot();
				if (!latest || !latest.drafts.some((entry) => entry.id === draftIdToDiscard)) return;
				try {
					const discarded = await ctx.call<StateMutationOutput>("discard-parser-draft", {
						draftId: draftIdToDiscard,
						expectedRevision: latest.revisions.drafts,
					});
					if (!dialogSignal.aborted) {
						publish(discarded.state);
					}
				} catch {
				}
			}

			async function discardActiveDraftBestEffort(): Promise<void> {
				await discardDraftByIdBestEffort(activeDraftId);
			}

			function hydrateFromResumedDraft(draft: PublicParserDraftView): void {
				activeDraftId = draft.id;
				activeDraft = draft;
				preferredTrackId = draft.preferredTrackId;
				sourceKind = draft.sourceKind;
				originFormat = draft.originFormat;
				importedFileName = draft.importedFileName;
				preferredTier = draft.preferredTier ?? "";
				sourceCitation = draft.sourceCitation ?? "";
				rawStatementMarkdown = draft.rawStatementMarkdown;
				diagrams = draft.diagrams.map((d) => ({ ...d }));
				ioiTestdataPath = draft.workspaceLinks?.ioiTestdataPath ?? "";
				iaioWorkspacePath = draft.workspaceLinks?.iaioWorkspacePath ?? "";

				if (draft.hasReferenceSolution || draft.hasMarkingScheme) {
					rememberDiskCarriedSpoiler(draft);
				}

				if (draft.status === "ready") {
					populateConfirmFromDraft(draft);
					stage = "confirm";
				} else {
					stage = "parsing";
				}
			}

			function populateConfirmFromDraft(draft: PublicParserDraftView): void {
				activeDraftId = draft.id;
				activeDraft = draft;
				diagrams = draft.diagrams.map((d) => ({ ...d }));
				if (draft.workspaceLinks?.ioiTestdataPath !== undefined) {
					ioiTestdataPath = draft.workspaceLinks.ioiTestdataPath;
				}
				if (draft.workspaceLinks?.iaioWorkspacePath !== undefined) {
					iaioWorkspacePath = draft.workspaceLinks.iaioWorkspacePath;
				}

				if (draft.proposal) {
					const proposal = draft.proposal;
					confirmTitle = proposal.title;
					confirmStatement = proposal.statement;
					confirmTrackId = proposal.suggestedTrackId;
					confirmTier = proposal.suggestedTier;
					confirmSourceKind = draft.sourceKind;
					confirmSourceCitation = draft.sourceCitation ?? proposal.suggestedSourceCitation ?? "";
					confirmSyllabusNodeIds = new Set(proposal.syllabusNodeIds);
					confirmSubparts = proposal.subparts.map((part) => ({
						id: part.id,
						label: part.label,
						prompt: part.prompt,
						maxPointsText: part.maxPoints !== undefined ? String(part.maxPoints) : "",
					}));
					confirmWarnings = [...proposal.warnings];
				} else {
					confirmTitle = extractHeadingTitle(draft.rawStatementMarkdown);
					confirmStatement = draft.rawStatementMarkdown;
					confirmTrackId = draft.preferredTrackId;
					confirmTier =
						draft.preferredTier ?? (draft.sourceKind === "curated_external" ? "T3" : "T2");
					confirmSourceKind = draft.sourceKind;
					confirmSourceCitation = draft.sourceCitation ?? "";
					confirmSyllabusNodeIds = new Set();
					confirmSubparts = [];
					confirmWarnings = [];
				}
			}

			function populateConfirmManual(): void {
				activeDraftId = null;
				activeDraft = null;
				confirmTitle = extractHeadingTitle(rawStatementMarkdown);
				confirmStatement = rawStatementMarkdown;
				confirmTrackId = preferredTrackId;
				confirmTier = preferredTier || (sourceKind === "curated_external" ? "T3" : "T2");
				confirmSourceKind = sourceKind;
				confirmSourceCitation = sourceCitation;
				confirmSyllabusNodeIds = new Set();
				confirmSubparts = [];
				confirmWarnings = [];
			}

			function renderWorkspacePathField(
				container: HTMLElement,
				trackId: TrackId,
				signal: AbortSignal,
			): void {
				container.replaceChildren();
				if (trackId === "IOI") {
					const input = el("input", "os-input");
					input.type = "text";
					input.name = "ioiTestdataPath";
					input.placeholder = "e.g. /work/ioi-2024/nile/testdata";
					input.value = ioiTestdataPath;
					input.addEventListener(
						"input",
						() => {
							ioiTestdataPath = input.value;
						},
						{ signal },
					);
					wrapField(container, "IOI testdata path (local, optional)", input);
				} else if (trackId === "IAIO") {
					const input = el("input", "os-input");
					input.type = "text";
					input.name = "iaioWorkspacePath";
					input.placeholder = "e.g. /work/iaio-2025/vision-baseline";
					input.value = iaioWorkspacePath;
					input.addEventListener(
						"input",
						() => {
							iaioWorkspacePath = input.value;
						},
						{ signal },
					);
					wrapField(container, "IAIO workspace path (local, optional)", input);
				}
			}

			function mountDiagramSection(parent: HTMLElement, parentScopeSignal: AbortSignal): void {
				const section = el("section", "os-import-section");
				section.append(el("h3", "os-section-heading", "Diagram images (optional)"));
				const controlsRow = el("div", "os-actions");
				const fileInput = el("input", "os-file-input");
				fileInput.type = "file";
				fileInput.name = "diagramFile";
				fileInput.accept = DIAGRAM_ACCEPT;

				const listEl = el("div", "os-diagram-list");
				let listScope = lifetime(parentScopeSignal);

				const renderList = (): void => {
					listScope.abort();
					listScope = lifetime(parentScopeSignal);
					const listSignal = listScope.signal;
					listEl.replaceChildren();

					if (diagrams.length === 0) {
						listEl.append(
							el("p", "os-muted", "No diagrams attached. PNG, JPEG, WebP, or GIF up to 2 MiB."),
						);
						return;
					}

					for (let index = 0; index < diagrams.length; index++) {
						const diagram = diagrams[index];
						if (!diagram) continue;
						const row = el("div", "os-diagram-preview-row");
						if (isValidCspImageSrc(diagram.src, diagram.mimeType)) {
							const img = el("img", "os-diagram-thumb");
							img.src = diagram.src;
							img.alt = diagram.caption || "Diagram preview";
							row.append(img);
						} else {
							row.append(el("p", "os-error", "Invalid diagram source blocked."));
						}

						const captionInput = el("input", "os-input");
						captionInput.type = "text";
						captionInput.name = "diagramCaption";
						captionInput.placeholder = "Diagram caption";
						captionInput.value = diagram.caption;
						captionInput.addEventListener(
							"input",
							() => {
								diagram.caption = captionInput.value;
							},
							{ signal: listSignal },
						);
						row.append(captionInput);

						mountButton(
							ctx.ui,
							row,
							"Remove",
							() => {
								diagrams = diagrams.filter((item) => item.id !== diagram.id);
								renderList();
							},
							listSignal,
							{ variant: "ghost" },
						);
						listEl.append(row);
					}
				};

				mountButton(
					ctx.ui,
					controlsRow,
					"Attach diagram image...",
					() => {
						fileInput.click();
					},
					parentScopeSignal,
					{ variant: "outline", icon: uploadIcon },
				);

				fileInput.addEventListener(
					"change",
					() => {
						const file = fileInput.files?.[0];
						if (!file) return;
						void (async () => {
							setError("");
							try {
								if (diagrams.length >= MAX_TASK_DIAGRAMS) {
									throw new Error(`A task may include at most ${MAX_TASK_DIAGRAMS} diagrams.`);
								}
								const { mimeType, dataUrl } = await readImageFileAsDataUrl(file, parentScopeSignal);
								if (parentScopeSignal.aborted) return;
								diagrams.push({
									id: nextDiagramId(),
									src: dataUrl,
									mimeType,
									caption: file.name.replace(/\.[^.]+$/, ""),
								});
								renderList();
							} catch (cause) {
								if (!parentScopeSignal.aborted) {
									setError(errorMessage(cause));
								}
							} finally {
								fileInput.value = "";
							}
						})();
					},
					{ signal: parentScopeSignal },
				);

				section.append(controlsRow, fileInput, listEl);
				parent.append(section);
				renderList();
			}

			async function launchParserDraft(replaceDraftId?: string): Promise<void> {
				const latest = getSnapshot();
				if (!latest) throw new Error("Olympiad Studio state is not loaded.");
				if (rawStatementMarkdown.trim().length === 0) {
					throw new Error("Enter or upload a task statement before parsing.");
				}
				const workspaceLinks = buildWorkspaceLinks(preferredTrackId);
				const spoilerVault = buildSpoilerVault();
				const citation = sourceCitation.trim();
				const requestId = createClientRequestId("parse");
				const effectiveSourceDraftId =
					replaceDraftId ??
					(carriedDraftId !== null && latest.drafts.some((entry) => entry.id === carriedDraftId)
						? carriedDraftId
						: undefined);
				const effectiveCarrySpoiler =
					effectiveSourceDraftId !== undefined
						? replaceDraftId !== undefined
							? { referenceSolution: true, markingScheme: true }
							: {
									referenceSolution: carriedFromDisk.referenceSolution,
									markingScheme: carriedFromDisk.markingScheme,
								}
						: undefined;

				const result = await ctx.call<StartParserDraftOutput>("start-parser-draft", {
					preferredTrackId,
					sourceKind,
					originFormat,
					...(importedFileName ? { importedFileName } : {}),
					...(preferredTier ? { preferredTier } : {}),
					rawStatementMarkdown,
					diagrams: diagrams.map((d) => ({
						id: d.id,
						src: d.src,
						mimeType: d.mimeType,
						caption: d.caption.trim(),
					})),
					...(workspaceLinks ? { workspaceLinks } : {}),
					...(citation ? { sourceCitation: citation } : {}),
					...(spoilerVault ? { spoilerVault } : {}),
					...(effectiveSourceDraftId !== undefined
						? { sourceDraftId: effectiveSourceDraftId, carrySpoiler: effectiveCarrySpoiler }
						: {}),
					requestId,
					expectedRevision: latest.revisions.drafts,
				});
				if (dialogSignal.aborted) return;
				concealPastedSpoilers();
				activeDraftId = result.draft.id;
				activeDraft = result.draft;
				if (result.draft.hasReferenceSolution || result.draft.hasMarkingScheme) {
					rememberDiskCarriedSpoiler(result.draft);
				} else {
					carriedDraftId = null;
					carriedFromDisk.referenceSolution = false;
					carriedFromDisk.markingScheme = false;
				}
				publish(result.state);

				if (result.draft.status === "ready" && result.draft.proposal) {
					populateConfirmFromDraft(result.draft);
					stage = "confirm";
				} else {
					stage = "parsing";
				}
				renderStage();
			}

			function renderStage1(signal: AbortSignal): void {
				const metaGrid = el("div", "os-import-grid");

				const trackSelect = createTrackSelect(preferredTrackId, "preferredTrackId");
				wrapField(metaGrid, "Preferred Track", trackSelect);

				const sourceKindSelect = createSourceKindSelect(sourceKind);
				wrapField(metaGrid, "Source kind", sourceKindSelect);

				const preferredTierSelect = createOptionalTierSelect(preferredTier);
				wrapField(metaGrid, "Preferred Tier (optional)", preferredTierSelect);

				const citationInput = el("input", "os-input");
				citationInput.type = "text";
				citationInput.name = "sourceCitation";
				citationInput.placeholder = "e.g. IMO 2023 P2 or IPhO 2022 Problem 1";
				citationInput.value = sourceCitation;
				wrapField(metaGrid, "Source citation (optional)", citationInput);

				body.append(metaGrid);

				const workspaceSlot = el("div", "os-import-workspace-slot");
				body.append(workspaceSlot);
				renderWorkspacePathField(workspaceSlot, preferredTrackId, signal);

				trackSelect.addEventListener(
					"change",
					() => {
						if (isTrackId(trackSelect.value)) {
							preferredTrackId = trackSelect.value;
							renderWorkspacePathField(workspaceSlot, preferredTrackId, signal);
						}
					},
					{ signal },
				);

				sourceKindSelect.addEventListener(
					"change",
					() => {
						if (isTaskSourceKind(sourceKindSelect.value)) {
							sourceKind = sourceKindSelect.value;
						}
					},
					{ signal },
				);

				preferredTierSelect.addEventListener(
					"change",
					() => {
						const val = preferredTierSelect.value;
						preferredTier = val && isTierId(val) ? val : "";
					},
					{ signal },
				);

				citationInput.addEventListener(
					"input",
					() => {
						sourceCitation = citationInput.value;
					},
					{ signal },
				);

				const statementSection = el("section", "os-import-section");
				const statementHeader = el("div", "os-import-row");
				statementHeader.append(el("h3", "os-section-heading", "Task statement (Markdown / PDF)"));
				const statementFileInput = el("input", "os-file-input");
				statementFileInput.type = "file";
				statementFileInput.name = "statementFile";
				statementFileInput.accept = DOC_ACCEPT;

				const noticesBox = el("div", "os-import-notices");
				const renderNotices = (): void => {
					noticesBox.replaceChildren();
					noticesBox.hidden = conversionNotices.length === 0;
					for (const notice of conversionNotices) {
						noticesBox.append(el("p", "os-muted", notice));
					}
				};

				const statementTextarea = el("textarea", "os-input");
				statementTextarea.name = "rawStatement";
				statementTextarea.placeholder = "Paste task statement Markdown/LaTeX or upload a PDF/Markdown file...";
				statementTextarea.value = rawStatementMarkdown;
				statementTextarea.addEventListener(
					"input",
					() => {
						rawStatementMarkdown = statementTextarea.value;
						if (rawStatementMarkdown.trim().length === 0) {
							originFormat = "markdown";
							importedFileName = undefined;
							if (conversionNotices.length > 0) {
								conversionNotices = [];
								renderNotices();
							}
						}
					},
					{ signal },
				);

				mountButton(
					ctx.ui,
					statementHeader,
					"Upload PDF / Markdown...",
					() => {
						statementFileInput.click();
					},
					signal,
					{
						variant: "outline",
						icon: uploadIcon,
						disabled: !supportsDocuments,
					},
				);

				statementFileInput.addEventListener(
					"change",
					() => {
						const file = statementFileInput.files?.[0];
						if (!file) return;
						void (async () => {
							setError("");
							try {
								if (!supportsDocuments) {
									throw new Error("Document conversion is not available in this host.");
								}
								const converted = await ctx.documents.toMarkdown(file, { signal });
								if (signal.aborted) return;
								rawStatementMarkdown = converted.markdown;
								statementTextarea.value = converted.markdown;
								originFormat = isPdfFile(file) ? "pdf" : "markdown";
								importedFileName = converted.name || file.name;
								conversionNotices = [...converted.notices];
								renderNotices();
							} catch (cause) {
								if (!signal.aborted) {
									setError(errorMessage(cause));
								}
							} finally {
								statementFileInput.value = "";
							}
						})();
					},
					{ signal },
				);

				statementSection.append(statementHeader, statementFileInput, statementTextarea, noticesBox);
				body.append(statementSection);
				renderNotices();

				mountDiagramSection(body, signal);

				const spoilerSection = el("section", "os-import-section os-spoiler-import-box");
				spoilerSection.append(
					el("h3", "os-section-heading", "Concealed Reference Solution & Marking Scheme (optional)"),
					el(
						"p",
						"os-muted",
						"Stored behind Spoiler Lock and never sent to the AI parser or shown during confirmation.",
					),
				);

				const textareaRefs: Record<SpoilerFieldKind, HTMLTextAreaElement | null> = {
					referenceSolution: null,
					markingScheme: null,
				};

				const mountConcealedField = (
					kind: SpoilerFieldKind,
					labelText: string,
					uploadLabel: string,
					clearLabel: string,
					textareaName: string,
					fileInputName: string,
				): void => {
					const fieldWrap = el("div", "os-import-spoiler-field");
					let fieldScope = lifetime(signal);

					const renderField = (): void => {
						fieldScope.abort();
						fieldScope = lifetime(signal);
						const fieldSignal = fieldScope.signal;
						fieldWrap.replaceChildren();

						const entry = concealedSpoiler[kind];

						if (entry.concealed) {
							textareaRefs[kind] = null;
							const chip = el("div", "os-spoiler-concealed-chip");
							chip.append(
								el(
									"span",
									undefined,
									`Attached: ${entry.label || labelText} (concealed behind Spoiler Lock)`,
								),
							);
							mountButton(
								ctx.ui,
								chip,
								clearLabel,
								() => {
									entry.text = "";
									entry.concealed = false;
									entry.label = null;
									carriedFromDisk[kind] = false;
									renderField();
								},
								fieldSignal,
								{ variant: "ghost" },
							);
							fieldWrap.append(chip);
							return;
						}

						const rowHeader = el("div", "os-import-row");
						rowHeader.append(el("span", "os-label", labelText));
						const fileInput = el("input", "os-file-input");
						fileInput.type = "file";
						fileInput.name = fileInputName;
						fileInput.accept = DOC_ACCEPT;

						const textarea = el("textarea", "os-input");
						textarea.name = textareaName;
						textarea.placeholder = `Paste ${labelText.toLowerCase()} or upload PDF / Markdown...`;
						textarea.value = entry.text;
						textarea.addEventListener(
							"input",
							() => {
								entry.text = textarea.value;
							},
							{ signal: fieldSignal },
						);

						textareaRefs[kind] = textarea;

						mountButton(
							ctx.ui,
							rowHeader,
							uploadLabel,
							() => {
								fileInput.click();
							},
							fieldSignal,
							{
								variant: "outline",
								icon: lockIcon,
								disabled: !supportsDocuments,
							},
						);

						fileInput.addEventListener(
							"change",
							() => {
								const file = fileInput.files?.[0];
								if (!file) return;
								void (async () => {
									setError("");
									try {
										if (!supportsDocuments) {
											throw new Error("Document conversion is not available in this host.");
										}
										const converted = await ctx.documents.toMarkdown(file, { signal: fieldSignal });
										if (fieldSignal.aborted) return;
										if (converted.markdown.trim().length === 0) {
											throw new Error(`${labelText} file did not contain any text.`);
										}
										entry.text = converted.markdown;
										entry.concealed = true;
										entry.label = converted.name || file.name;
										carriedFromDisk[kind] = false;
										textarea.value = "";
										if (converted.notices.length > 0) {
											conversionNotices = [...conversionNotices, ...converted.notices];
											renderNotices();
										}
										renderField();
									} catch (cause) {
										if (!fieldSignal.aborted) {
											setError(errorMessage(cause));
										}
									} finally {
										fileInput.value = "";
									}
								})();
							},
							{ signal: fieldSignal },
						);

						fieldWrap.append(rowHeader, fileInput, textarea);
					};

					spoilerSection.append(fieldWrap);
					renderField();
				};

				mountConcealedField(
					"referenceSolution",
					"Reference solution",
					"Upload solution PDF / Markdown...",
					"Clear",
					"referenceSolution",
					"referenceSolutionFile",
				);
				mountConcealedField(
					"markingScheme",
					"Marking scheme",
					"Upload marking scheme PDF / Markdown...",
					"Clear",
					"markingScheme",
					"markingSchemeFile",
				);

				body.append(spoilerSection);

				const captureStage1Values = (): void => {
					rawStatementMarkdown = statementTextarea.value;
					sourceCitation = citationInput.value;
					if (textareaRefs.referenceSolution) {
						concealedSpoiler.referenceSolution.text = textareaRefs.referenceSolution.value;
					}
					if (textareaRefs.markingScheme) {
						concealedSpoiler.markingScheme.text = textareaRefs.markingScheme.value;
					}
				};

				mountButton(
					ctx.ui,
					actions,
					"Parse with AI Draft",
					run(async () => {
						captureStage1Values();
						await launchParserDraft();
					}),
					signal,
					{ variant: "default" },
				);

				mountButton(
					ctx.ui,
					actions,
					"Review manually",
					run(async () => {
						captureStage1Values();
						if (rawStatementMarkdown.trim().length === 0) {
							throw new Error("Enter or upload a task statement before continuing.");
						}
						concealPastedSpoilers();
						populateConfirmManual();
						if (carriedDraftId !== null) {
							const carried = getSnapshot()?.drafts.find((entry) => entry.id === carriedDraftId) ?? null;
							if (carried && (carriedFromDisk.referenceSolution || carriedFromDisk.markingScheme)) {
								activeDraftId = carried.id;
								activeDraft = carried;
							} else {
								await discardDraftByIdBestEffort(carriedDraftId);
								if (dialogSignal.aborted) return;
								carriedDraftId = null;
							}
						}
						stage = "confirm";
						renderStage();
					}),
					signal,
					{ variant: "outline" },
				);

				mountButton(ctx.ui, actions, "Cancel", close, signal, { variant: "ghost" });
			}

			function renderStage2(signal: AbortSignal): void {
				const statusEl = el("p", "os-parse-status");
				statusEl.setAttribute("role", "status");
				const noteEl = el("p", "os-muted");
				body.append(statusEl, noteEl);

				let mode: "none" | "active" | "terminal" = "none";
				let actionsScope = lifetime(signal);

				const applyDraft = (draft: PublicParserDraftView): void => {
					if (signal.aborted) return;
					activeDraft = draft;

					if (draft.status === "ready" && draft.proposal) {
						setError("");
						populateConfirmFromDraft(draft);
						stage = "confirm";
						renderStage();
						return;
					}

					if (draft.status === "queued" || draft.status === "running") {
						setError("");
						statusEl.textContent = `Parsing task with AI Parser Draft (${draft.status})...`;
						noteEl.textContent =
							draft.hasReferenceSolution || draft.hasMarkingScheme
								? "Reference solution and marking scheme are concealed behind Spoiler Lock and excluded from the parser prompt."
								: "Extracting clean Markdown statement, sub-parts, Tier suggestion, and syllabus tags.";

						if (mode !== "active") {
							mode = "active";
							actionsScope.abort();
							actionsScope = lifetime(signal);
							const btnSignal = actionsScope.signal;
							actions.replaceChildren();

							mountButton(
								ctx.ui,
								actions,
								"Cancel parsing",
								run(async () => {
									const latest = getSnapshot();
									if (!latest || !activeDraftId) return;
									const result = await ctx.call<StateMutationOutput>("cancel-parser-draft", {
										draftId: activeDraftId,
										expectedRevision: latest.revisions.drafts,
									});
									if (signal.aborted) return;
									publish(result.state);
								}),
								btnSignal,
								{ variant: "outline" },
							);
							mountButton(ctx.ui, actions, "Cancel", close, btnSignal, { variant: "ghost" });
						}
						return;
					}

					const fallbackMessage =
						draft.status === "cancelled"
							? "AI Parser Draft was cancelled."
							: draft.status === "interrupted"
								? "AI Parser Draft was interrupted before completing."
								: "AI Parser Draft failed.";
					statusEl.textContent = `AI Parser Draft status: ${draft.status}.`;
					noteEl.textContent =
						"You can retry parsing, edit the imported task manually while keeping any concealed spoilers, or return to the input step.";
					setError(draft.error || fallbackMessage);

					if (mode !== "terminal") {
						mode = "terminal";
						actionsScope.abort();
						actionsScope = lifetime(signal);
						const btnSignal = actionsScope.signal;
						actions.replaceChildren();

						mountButton(
							ctx.ui,
							actions,
							"Retry parsing",
							run(async () => {
								setError("");
								const previousDraftId = activeDraftId;
								await launchParserDraft(previousDraftId ?? undefined);
							}),
							btnSignal,
							{ variant: "default" },
						);

						mountButton(
							ctx.ui,
							actions,
							"Edit manually instead",
							() => {
								if (!activeDraft) return;
								setError("");
								populateConfirmFromDraft(activeDraft);
								stage = "confirm";
								renderStage();
							},
							btnSignal,
							{ variant: "outline" },
						);

						mountButton(
							ctx.ui,
							actions,
							"Back to input",
							run(async () => {
								await returnToInputFromDraft();
							}),
							btnSignal,
							{ variant: "outline" },
						);

						mountButton(ctx.ui, actions, "Cancel", close, btnSignal, { variant: "ghost" });
					}
				};

				if (activeDraft) {
					applyDraft(activeDraft);
				}

				observe((state) => {
					if (signal.aborted || !state || !activeDraftId) return;
					const latestDraft = state.drafts.find((entry) => entry.id === activeDraftId);
					if (latestDraft) {
						applyDraft(latestDraft);
					}
				}, signal);
			}

			function renderStage3(signal: AbortSignal): void {
				const spoilerInfo = getSpoilerPresence();

				const previewHeader = el("div", "os-import-row");
				const provenanceSlot = el("span");
				const initialProvenance = deriveTaskProvenance(confirmSourceKind, spoilerInfo.hasAny);
				const provenanceBadge: PluginWidgetHandle<PluginBadgeProps> = widget(
					ctx.ui.mountBadge(
						provenanceSlot,
						{ text: TASK_PROVENANCE_LABELS[initialProvenance] },
						{ signal },
					),
					signal,
				);
				previewHeader.append(el("span", "os-label", "Provenance:"), provenanceSlot);
				body.append(previewHeader);

				if (spoilerInfo.hasAny) {
					const items: string[] = [];
					if (spoilerInfo.hasRef) items.push("Reference solution");
					if (spoilerInfo.hasScheme) items.push("Marking scheme");
					const notice = el(
						"p",
						"os-spoiler-concealed-notice",
						`${items.join(" & ")} attached and concealed behind Spoiler Lock — hidden during confirmation.`,
					);
					body.append(notice);
				} else {
					body.append(
						el(
							"p",
							"os-muted",
							"No official reference solution or marking scheme attached. This task will be saved as Ungrounded (AI-derived).",
						),
					);
				}

				if (confirmWarnings.length > 0) {
					const warningsBox = el("div", "os-import-warnings");
					warningsBox.append(el("p", "os-label", "Parser warnings"));
					const list = el("ul");
					for (const warning of confirmWarnings) {
						list.append(el("li", undefined, warning));
					}
					warningsBox.append(list);
					body.append(warningsBox);
				}

				const titleInput = el("input", "os-input");
				titleInput.type = "text";
				titleInput.name = "title";
				titleInput.value = confirmTitle;
				titleInput.addEventListener(
					"input",
					() => {
						confirmTitle = titleInput.value;
					},
					{ signal },
				);
				wrapField(body, "Task title", titleInput);

				const metaGrid = el("div", "os-import-grid");
				const trackSelect = createTrackSelect(confirmTrackId, "trackId");
				wrapField(metaGrid, "Track", trackSelect);

				const tierSelect = createTierSelect(confirmTier, "tier");
				wrapField(metaGrid, "Tier", tierSelect);

				const sourceKindSelect = createSourceKindSelect(confirmSourceKind);
				wrapField(metaGrid, "Source kind", sourceKindSelect);

				const citationInput = el("input", "os-input");
				citationInput.type = "text";
				citationInput.name = "sourceCitation";
				citationInput.value = confirmSourceCitation;
				citationInput.addEventListener(
					"input",
					() => {
						confirmSourceCitation = citationInput.value;
					},
					{ signal },
				);
				wrapField(metaGrid, "Source citation (optional)", citationInput);
				body.append(metaGrid);

				const workspaceSlot = el("div", "os-import-workspace-slot");
				body.append(workspaceSlot);
				renderWorkspacePathField(workspaceSlot, confirmTrackId, signal);

				const statementSection = el("section", "os-import-section");
				const statementTextarea = el("textarea", "os-input");
				statementTextarea.name = "statement";
				statementTextarea.value = confirmStatement;
				wrapField(statementSection, "Statement (Markdown)", statementTextarea);

				const previewLabel = el("span", "os-label", "Statement preview");
				statementSection.append(previewLabel);
				const previewHandle = mountMarkdownBlock(
					ctx.ui,
					statementSection,
					confirmStatement,
					signal,
					"os-markdown os-markdown-preview",
				);
				statementTextarea.addEventListener(
					"input",
					() => {
						confirmStatement = statementTextarea.value;
						previewHandle.update({ text: confirmStatement });
					},
					{ signal },
				);
				body.append(statementSection);

				const subpartsSection = el("section", "os-import-section os-subparts-editor");
				const subpartsHeader = el("div", "os-import-row");
				subpartsHeader.append(el("h3", "os-section-heading", "Sub-parts (optional)"));
				const subpartsList = el("div", "os-subparts-editor-list");
				let subpartsScope = lifetime(signal);

				const renderSubparts = (): void => {
					subpartsScope.abort();
					subpartsScope = lifetime(signal);
					const subSignal = subpartsScope.signal;
					subpartsList.replaceChildren();

					if (confirmSubparts.length === 0) {
						subpartsList.append(el("p", "os-muted", "No sub-parts defined."));
						return;
					}

					for (let index = 0; index < confirmSubparts.length; index++) {
						const part = confirmSubparts[index];
						if (!part) continue;
						const row = el("div", "os-subpart-editor-row");
						const grid = el("div", "os-subpart-editor-grid");

						const idInput = el("input", "os-input");
						idInput.type = "text";
						idInput.name = "subpartId";
						idInput.value = part.id;
						idInput.addEventListener(
							"input",
							() => {
								part.id = idInput.value;
							},
							{ signal: subSignal },
						);
						wrapField(grid, "ID", idInput);

						const labelInput = el("input", "os-input");
						labelInput.type = "text";
						labelInput.name = "subpartLabel";
						labelInput.value = part.label;
						labelInput.addEventListener(
							"input",
							() => {
								part.label = labelInput.value;
							},
							{ signal: subSignal },
						);
						wrapField(grid, "Label", labelInput);

						const pointsInput = el("input", "os-input");
						pointsInput.type = "number";
						pointsInput.name = "subpartMaxPoints";
						pointsInput.min = "0.5";
						pointsInput.step = "0.5";
						pointsInput.value = part.maxPointsText;
						pointsInput.addEventListener(
							"input",
							() => {
								part.maxPointsText = pointsInput.value;
							},
							{ signal: subSignal },
						);
						wrapField(grid, "Max points", pointsInput);

						const promptTextarea = el("textarea", "os-input");
						promptTextarea.name = "subpartPrompt";
						promptTextarea.value = part.prompt;
						promptTextarea.addEventListener(
							"input",
							() => {
								part.prompt = promptTextarea.value;
							},
							{ signal: subSignal },
						);

						row.append(grid);
						wrapField(row, "Sub-part prompt", promptTextarea);

						const removeRow = el("div", "os-actions");
						mountButton(
							ctx.ui,
							removeRow,
							"Remove sub-part",
							() => {
								confirmSubparts = confirmSubparts.filter((_, idx) => idx !== index);
								renderSubparts();
							},
							subSignal,
							{ variant: "ghost" },
						);
						row.append(removeRow);
						subpartsList.append(row);
					}
				};

				mountButton(
					ctx.ui,
					subpartsHeader,
					"Add sub-part",
					() => {
						const nextNum = confirmSubparts.length + 1;
						confirmSubparts.push({
							id: nextSubpartId(),
							label: `Part ${nextNum}`,
							prompt: "",
							maxPointsText: "",
						});
						renderSubparts();
					},
					signal,
					{ variant: "outline", icon: plusIcon },
				);

				subpartsSection.append(subpartsHeader, subpartsList);
				body.append(subpartsSection);
				renderSubparts();

				const syllabusSection = el("section", "os-import-section");
				syllabusSection.append(el("h3", "os-section-heading", "Syllabus tags"));
				const syllabusPicker = el("div", "os-syllabus-picker");
				syllabusSection.append(syllabusPicker);
				body.append(syllabusSection);

				let syllabusScope = lifetime(signal);
				const renderSyllabusCheckboxes = (): void => {
					syllabusScope.abort();
					syllabusScope = lifetime(signal);
					const sylSignal = syllabusScope.signal;
					syllabusPicker.replaceChildren();

					const latest = getSnapshot();
					const trackNodes = latest?.syllabi[confirmTrackId] ?? [];
					const flattened = flattenWithDepth(trackNodes);
					const validIds = new Set(flattened.map((entry) => entry.node.id));
					for (const id of [...confirmSyllabusNodeIds]) {
						if (!validIds.has(id)) {
							confirmSyllabusNodeIds.delete(id);
						}
					}

					if (flattened.length === 0) {
						syllabusPicker.append(el("p", "os-muted", "No syllabus topics in this Track."));
						return;
					}

					for (const { node, depth } of flattened) {
						const optionLabel = el("label", "os-syllabus-option");
						if (depth > 0) {
							optionLabel.style.paddingLeft = `${depth * 14}px`;
						}
						const checkbox = el("input");
						checkbox.type = "checkbox";
						checkbox.name = "syllabusNodeId";
						checkbox.value = node.id;
						checkbox.checked = confirmSyllabusNodeIds.has(node.id);
						checkbox.addEventListener(
							"change",
							() => {
								if (checkbox.checked) confirmSyllabusNodeIds.add(node.id);
								else confirmSyllabusNodeIds.delete(node.id);
							},
							{ signal: sylSignal },
						);
						optionLabel.append(checkbox, el("span", undefined, `${node.title} (${node.tier})`));
						syllabusPicker.append(optionLabel);
					}
				};

				renderSyllabusCheckboxes();

				mountDiagramSection(body, signal);

				trackSelect.addEventListener(
					"change",
					() => {
						if (isTrackId(trackSelect.value)) {
							confirmTrackId = trackSelect.value;
							renderWorkspacePathField(workspaceSlot, confirmTrackId, signal);
							renderSyllabusCheckboxes();
						}
					},
					{ signal },
				);

				tierSelect.addEventListener(
					"change",
					() => {
						if (isTierId(tierSelect.value)) {
							confirmTier = tierSelect.value;
						}
					},
					{ signal },
				);

				sourceKindSelect.addEventListener(
					"change",
					() => {
						if (isTaskSourceKind(sourceKindSelect.value)) {
							confirmSourceKind = sourceKindSelect.value;
							const nextProv = deriveTaskProvenance(confirmSourceKind, spoilerInfo.hasAny);
							provenanceBadge.update({ text: TASK_PROVENANCE_LABELS[nextProv] });
						}
					},
					{ signal },
				);

				mountButton(
					ctx.ui,
					actions,
					"Save to Task Bank",
					run(async () => {
						const latest = getSnapshot();
						if (!latest) throw new Error("Olympiad Studio state is not loaded.");
						confirmTitle = titleInput.value;
						confirmStatement = statementTextarea.value;
						confirmSourceCitation = citationInput.value;

						const subparts: TaskSubpart[] = confirmSubparts.map((part, idx) => {
							const trimmedPoints = part.maxPointsText.trim();
							let maxPoints: number | undefined;
							if (trimmedPoints.length > 0) {
								const parsed = Number(trimmedPoints);
								if (!Number.isFinite(parsed) || parsed <= 0) {
									throw new Error(`Sub-part #${idx + 1} max points must be a positive number.`);
								}
								maxPoints = parsed;
							}
							return {
								id: part.id.trim(),
								label: part.label.trim(),
								prompt: part.prompt.trim(),
								...(maxPoints !== undefined ? { maxPoints } : {}),
							};
						});

						const normalizedDiagrams = diagrams.map((d) => ({
							id: d.id,
							src: d.src,
							mimeType: d.mimeType,
							caption: d.caption.trim(),
						}));
						const nextWorkspaceLinks = buildWorkspaceLinks(confirmTrackId);
						const citation = confirmSourceCitation.trim();
						const syllabusNodeIds = [...confirmSyllabusNodeIds];

						if (activeDraftId) {
							const explicitSpoilerVault = buildSpoilerVault();
							const useCarriedMerge = carriedDraftId === activeDraftId;
							const result = await ctx.call<CommitParserDraftOutput>("commit-parser-draft", {
								draftId: activeDraftId,
								trackId: confirmTrackId,
								tier: confirmTier,
								title: confirmTitle,
								statement: confirmStatement,
								subparts,
								syllabusNodeIds,
								diagrams: normalizedDiagrams,
								workspaceLinks: nextWorkspaceLinks ?? null,
								sourceKind: confirmSourceKind,
								sourceCitation: citation.length > 0 ? citation : null,
								...(useCarriedMerge
									? {
											...(explicitSpoilerVault ? { spoilerVault: explicitSpoilerVault } : {}),
											carrySpoiler: {
												referenceSolution: carriedFromDisk.referenceSolution,
												markingScheme: carriedFromDisk.markingScheme,
											},
										}
									: {}),
								expectedDraftsRevision: latest.revisions.drafts,
								expectedTasksRevision: latest.revisions.tasks,
							});
							if (dialogSignal.aborted) return;
							publish(result.state);
							onImported(result.task.id, result.task.trackId);
							close();
							return;
						}

						const spoilerVault = buildSpoilerVault();
						const result = await ctx.call<CreateTaskOutput>("create-task", {
							trackId: confirmTrackId,
							tier: confirmTier,
							title: confirmTitle,
							statement: confirmStatement,
							subparts,
							syllabusNodeIds,
							diagrams: normalizedDiagrams,
							...(nextWorkspaceLinks ? { workspaceLinks: nextWorkspaceLinks } : {}),
							sourceKind: confirmSourceKind,
							originFormat,
							...(citation.length > 0 ? { sourceCitation: citation } : {}),
							...(importedFileName ? { importedFileName } : {}),
							...(spoilerVault ? { spoilerVault } : {}),
							expectedRevision: latest.revisions.tasks,
						});
						if (dialogSignal.aborted) return;
						publish(result.state);
						onImported(result.task.id, result.task.trackId);
						close();
					}),
					signal,
					{ variant: "default" },
				);

				mountButton(
					ctx.ui,
					actions,
					"Back to input",
					run(async () => {
						await returnToInputFromDraft();
					}),
					signal,
					{ variant: "outline" },
				);

				mountButton(ctx.ui, actions, "Cancel", close, signal, { variant: "ghost" });
			}

			function renderStage(): void {
				if (dialogSignal.aborted) return;
				stageScope.abort();
				stageScope = lifetime(dialogSignal);
				const stageSignal = stageScope.signal;
				body.replaceChildren();
				actions.replaceChildren();

				if (stage === "source") {
					renderStage1(stageSignal);
				} else if (stage === "parsing") {
					renderStage2(stageSignal);
				} else {
					renderStage3(stageSignal);
				}
			}

			if (resumeDraftId) {
				const resumed = getSnapshot()?.drafts.find((entry) => entry.id === resumeDraftId);
				if (resumed) {
					hydrateFromResumedDraft(resumed);
				}
			}

			renderStage();
		},
		{
			hideDefaultCancel: true,
			dialogClassName: "os-import-dialog",
		},
	);
}
