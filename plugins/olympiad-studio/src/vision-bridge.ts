import { createHash } from "node:crypto";
import type {
	ModelCatalogResponse,
	PluginInference,
	PluginInferenceRequest,
} from "learnharness-plugin-api";
import type { AttemptRecord } from "./attempts.ts";
import type { OlympiadSettings } from "./domain.ts";
import type { HintVisionMode } from "./hints.ts";
import { parseBase64DataImageUri, type DiagramMimeType, type ParsedBase64DataImage } from "./media.ts";
import {
	resolveModelForRole,
	type ModelResolutionSuccess,
} from "./model-routing.ts";
import type { StoredTaskRecord } from "./tasks.ts";

export const MAX_VISUAL_IMAGES_PER_CALL = 4;
export const MAX_VISUAL_BYTES_PER_CALL = 6 * 1024 * 1024;
export const MAX_VISION_CACHE_ENTRIES = 64;

const ANTIGRAVITY_PROVIDER = "antigravity";

const VISION_TRANSCRIBER_PROMPT = [
	"You are a precise mathematical, scientific, and algorithmic visual transcriber for Olympiad Studio.",
	"Inspect every supplied Task diagram, handwritten proof photo, or learner sketch carefully.",
	"Transcribe all visible equations, symbolic notation, geometric labels, axes, units, tables, diagrams, crossed-out work, and visual structure accurately in Markdown and LaTeX.",
	"Identify each item by its provided ID. Note any illegible regions explicitly rather than guessing.",
	"Do NOT solve the olympiad Task or give hints; provide only faithful visual transcription and structural observations.",
].join("\n");

export interface VisualItem {
	readonly id: string;
	readonly source: "task_diagram" | "attempt_attachment";
	readonly kind: "diagram" | "photo" | "sketch";
	readonly mimeType: DiagramMimeType;
	readonly src: string;
	readonly caption: string;
	readonly subpartId?: string;
}

export interface VisualItemFilter {
	readonly attachmentIds?: readonly string[];
	readonly diagramIds?: readonly string[];
}

export type VisionRoutingPlan =
	| { readonly mode: "none"; readonly reason: string }
	| { readonly mode: "native_tool_images"; readonly reason: string }
	| {
			readonly mode: "vision_slot_summary";
			readonly visionModel: ModelResolutionSuccess;
			readonly reason: string;
	  }
	| { readonly mode: "unavailable_fallback"; readonly reason: string };

export type VisionToolContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

export interface VisionInspectionResult {
	readonly mode: HintVisionMode;
	readonly inspectedIds: readonly string[];
	readonly summaryText: string;
	readonly toolContent: VisionToolContentBlock[];
	readonly warning?: string;
}

export interface InspectVisualsInput {
	readonly items: readonly VisualItem[];
	readonly plan: VisionRoutingPlan;
	readonly focusPrompt?: string;
	readonly inference?: Pick<PluginInference, "complete">;
	readonly signal?: AbortSignal;
}

export interface VisionBridgeOptions {
	readonly maxCacheEntries?: number;
}

export interface VisionBridge {
	inspectVisuals(input: InspectVisualsInput): Promise<VisionInspectionResult>;
	clearCache(): void;
}

interface InlineVisualCandidate {
	readonly item: VisualItem;
	readonly parsed: ParsedBase64DataImage;
}

interface OmittedVisualEntry {
	readonly item: VisualItem;
	readonly reason: string;
}

function createAbortError(reason?: unknown): Error {
	if (reason instanceof Error && reason.name === "AbortError") {
		return reason;
	}
	const message =
		typeof reason === "string" && reason.trim().length > 0
			? reason.trim()
			: reason instanceof Error && reason.message.trim().length > 0
				? reason.message.trim()
				: "Visual inspection aborted.";
	return new DOMException(message, "AbortError");
}

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

function sha256Hex(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

function formatVisualMetadataLine(item: VisualItem, statusNote: string): string {
	const parts: string[] = [
		`[${item.id}]`,
		`source=${item.source}`,
		`kind=${item.kind}`,
		`mime=${item.mimeType}`,
	];
	if (item.subpartId !== undefined) {
		parts.push(`subpart=${item.subpartId}`);
	}
	const caption = item.caption.trim();
	parts.push(caption.length > 0 ? `caption=${JSON.stringify(caption)}` : "caption=(none)");
	parts.push(`(${statusNote})`);
	return `- ${parts.join(" ")}`;
}

function buildMetadataSections(params: {
	includedInline: readonly InlineVisualCandidate[];
	metadataOnly: readonly VisualItem[];
	omitted: readonly OmittedVisualEntry[];
	header: string;
	focusPrompt?: string;
}): string {
	const lines: string[] = [params.header];
	const trimmedFocus = params.focusPrompt?.trim() ?? "";
	if (trimmedFocus.length > 0) {
		lines.push(`Focus: ${trimmedFocus}`);
	}
	if (params.includedInline.length > 0) {
		lines.push("Included inline visuals:");
		for (const entry of params.includedInline) {
			lines.push(
				formatVisualMetadataLine(
					entry.item,
					`${entry.parsed.decodedBytes} bytes inline`,
				),
			);
		}
	}
	if (params.metadataOnly.length > 0) {
		lines.push("Metadata-only visual references (non-inline paths; image pixels unavailable):");
		for (const item of params.metadataOnly) {
			lines.push(formatVisualMetadataLine(item, `path=${item.src}`));
		}
	}
	if (params.omitted.length > 0) {
		lines.push("Omitted inline visuals due to per-call limits:");
		for (const entry of params.omitted) {
			lines.push(formatVisualMetadataLine(entry.item, entry.reason));
		}
	}
	return lines.join("\n");
}

function extractReplyText(reply: Awaited<ReturnType<PluginInference["complete"]>>): string {
	if (!Array.isArray(reply.content)) return "";
	const chunks: string[] = [];
	for (const block of reply.content) {
		if (block && block.type === "text" && typeof block.text === "string") {
			const trimmed = block.text.trim();
			if (trimmed.length > 0) {
				chunks.push(trimmed);
			}
		}
	}
	return chunks.join("\n\n").trim();
}

export function collectVisualItems(
	task: Pick<StoredTaskRecord, "diagrams">,
	attempt?: Pick<AttemptRecord, "attachments">,
	filter?: VisualItemFilter,
): VisualItem[] {
	const hasDiagramFilter = filter?.diagramIds !== undefined;
	const hasAttachmentFilter = filter?.attachmentIds !== undefined;
	const includeAll = !hasDiagramFilter && !hasAttachmentFilter;
	const diagramSet = hasDiagramFilter ? new Set(filter.diagramIds) : null;
	const attachmentSet = hasAttachmentFilter ? new Set(filter.attachmentIds) : null;

	const items: VisualItem[] = [];
	for (const diagram of task.diagrams) {
		if (includeAll || (diagramSet !== null && diagramSet.has(diagram.id))) {
			items.push({
				id: diagram.id,
				source: "task_diagram",
				kind: "diagram",
				mimeType: diagram.mimeType,
				src: diagram.src,
				caption: diagram.caption,
			});
		}
	}

	if (attempt) {
		for (const attachment of attempt.attachments) {
			if (includeAll || (attachmentSet !== null && attachmentSet.has(attachment.id))) {
				items.push({
					id: attachment.id,
					source: "attempt_attachment",
					kind: attachment.kind,
					mimeType: attachment.mimeType,
					src: attachment.src,
					caption: attachment.caption,
					...(attachment.subpartId !== undefined ? { subpartId: attachment.subpartId } : {}),
				});
			}
		}
	}

	return items;
}

export function hasInlineVisualImages(items: readonly VisualItem[]): boolean {
	return items.some((item) => parseBase64DataImageUri(item.src) !== null);
}

export function resolveVisionRoutingPlan(
	coachModel: ModelResolutionSuccess,
	settings: Pick<OlympiadSettings, "modelOverrides">,
	catalog: ModelCatalogResponse,
	hasInlineImages: boolean,
): VisionRoutingPlan {
	if (!hasInlineImages) {
		return {
			mode: "none",
			reason: "No inline visual images are attached to this task or attempt.",
		};
	}

	const visionOverride = settings.modelOverrides?.vision ?? null;
	const hasDistinctVisionOverride = Boolean(
		visionOverride &&
			(visionOverride.provider !== coachModel.spec.provider ||
				visionOverride.id !== coachModel.spec.id ||
				(visionOverride.thinkingLevel !== undefined &&
					visionOverride.thinkingLevel !== coachModel.spec.thinkingLevel)),
	);

	if (coachModel.entry.input.includes("image") && !hasDistinctVisionOverride) {
		return {
			mode: "native_tool_images",
			reason: "Active coach model accepts native image input; delivering images via agent tool result.",
		};
	}

	const visionRes = resolveModelForRole("vision", settings, catalog);
	if (!visionRes.ok) {
		return {
			mode: "unavailable_fallback",
			reason: visionRes.message,
		};
	}

	if (visionRes.spec.provider !== ANTIGRAVITY_PROVIDER) {
		return {
			mode: "vision_slot_summary",
			visionModel: visionRes,
			reason: hasDistinctVisionOverride
				? "Routing inline images through the configured Olympiad Studio vision override."
				: "Active coach model is text-only; routing inline images through the configured vision model.",
		};
	}

	if (coachModel.entry.input.includes("image")) {
		return {
			mode: "native_tool_images",
			reason:
				"Antigravity ACP does not support raw vision inference; delivering native image blocks via agent tool result instead.",
		};
	}
	return {
		mode: "unavailable_fallback",
		reason:
			"Antigravity ACP does not support raw vision inference, and the active coach model does not accept native image input.",
	};
}

export function createVisionBridge(options?: VisionBridgeOptions): VisionBridge {
	const maxCacheEntries = Math.max(
		1,
		Math.trunc(options?.maxCacheEntries ?? MAX_VISION_CACHE_ENTRIES),
	);
	const cache = new Map<string, string>();

	function readCache(key: string): string | undefined {
		const hit = cache.get(key);
		if (hit === undefined) return undefined;
		cache.delete(key);
		cache.set(key, hit);
		return hit;
	}

	function writeCache(key: string, value: string): void {
		if (cache.has(key)) {
			cache.delete(key);
		} else if (cache.size >= maxCacheEntries) {
			const oldestKey = cache.keys().next().value;
			if (oldestKey !== undefined) {
				cache.delete(oldestKey);
			}
		}
		cache.set(key, value);
	}

	function buildFallbackResult(params: {
		warning: string;
		includedInline: readonly InlineVisualCandidate[];
		metadataOnly: readonly VisualItem[];
		omitted: readonly OmittedVisualEntry[];
		focusPrompt?: string;
	}): VisionInspectionResult {
		const summaryText = buildMetadataSections({
			header: `Visual inspection unavailable (${params.warning}). Relying on visual metadata and captions only.`,
			includedInline: params.includedInline,
			metadataOnly: params.metadataOnly,
			omitted: params.omitted,
			focusPrompt: params.focusPrompt,
		});
		return {
			mode: "unavailable_fallback",
			inspectedIds: [],
			summaryText,
			toolContent: [{ type: "text", text: summaryText }],
			warning: params.warning,
		};
	}

	async function inspectVisuals(input: InspectVisualsInput): Promise<VisionInspectionResult> {
		if (input.signal?.aborted) {
			throw createAbortError(input.signal.reason);
		}

		if (input.items.length === 0) {
			const emptyText = "No visual diagrams or learner attachments matched the inspection request.";
			return {
				mode: "none",
				inspectedIds: [],
				summaryText: emptyText,
				toolContent: [{ type: "text", text: emptyText }],
			};
		}

		const includedInline: InlineVisualCandidate[] = [];
		const metadataOnly: VisualItem[] = [];
		const omitted: OmittedVisualEntry[] = [];
		let totalBytes = 0;

		for (const item of input.items) {
			const parsed = parseBase64DataImageUri(item.src);
			if (parsed === null) {
				metadataOnly.push(item);
				continue;
			}
			if (includedInline.length >= MAX_VISUAL_IMAGES_PER_CALL) {
				omitted.push({
					item,
					reason: `omitted: exceeds max ${MAX_VISUAL_IMAGES_PER_CALL} images per call`,
				});
				continue;
			}
			if (totalBytes + parsed.decodedBytes > MAX_VISUAL_BYTES_PER_CALL) {
				omitted.push({
					item,
					reason: `omitted: exceeds max ${MAX_VISUAL_BYTES_PER_CALL} bytes per call`,
				});
				continue;
			}
			totalBytes += parsed.decodedBytes;
			includedInline.push({ item, parsed });
		}

		const omittedWarning =
			omitted.length > 0
				? `Omitted ${omitted.length} inline visual(s) due to per-call limits (${MAX_VISUAL_IMAGES_PER_CALL} images / ${Math.round(MAX_VISUAL_BYTES_PER_CALL / (1024 * 1024))} MiB).`
				: undefined;

		if (input.plan.mode === "none" || includedInline.length === 0) {
			const summaryText = buildMetadataSections({
				header:
					includedInline.length === 0
						? "No inline raster images available for visual inspection; metadata listed below."
						: input.plan.reason,
				includedInline,
				metadataOnly,
				omitted,
				focusPrompt: input.focusPrompt,
			});
			return {
				mode: "none",
				inspectedIds: [],
				summaryText,
				toolContent: [{ type: "text", text: summaryText }],
				...(omittedWarning !== undefined ? { warning: omittedWarning } : {}),
			};
		}

		if (input.plan.mode === "unavailable_fallback") {
			return buildFallbackResult({
				warning: input.plan.reason,
				includedInline,
				metadataOnly,
				omitted,
				focusPrompt: input.focusPrompt,
			});
		}

		const inspectedIds = includedInline.map((entry) => entry.item.id);

		if (input.plan.mode === "native_tool_images") {
			const summaryText = buildMetadataSections({
				header: `Delivering ${includedInline.length} inline visual(s) directly in order as native image blocks.`,
				includedInline,
				metadataOnly,
				omitted,
				focusPrompt: input.focusPrompt,
			});
			const toolContent: VisionToolContentBlock[] = [
				{ type: "text", text: summaryText },
				...includedInline.map(({ parsed }) => ({
					type: "image" as const,
					data: parsed.data,
					mimeType: parsed.mimeType,
				})),
			];
			return {
				mode: "native_tool_images",
				inspectedIds,
				summaryText,
				toolContent,
				...(omittedWarning !== undefined ? { warning: omittedWarning } : {}),
			};
		}

		if (!input.inference || typeof input.inference.complete !== "function") {
			return buildFallbackResult({
				warning: "Host vision inference service is unavailable.",
				includedInline,
				metadataOnly,
				omitted,
				focusPrompt: input.focusPrompt,
			});
		}

		const normalizedFocus = (input.focusPrompt ?? "").trim();
		const visionSpec = input.plan.visionModel.spec;
		const cacheKey = sha256Hex(
			JSON.stringify({
				provider: visionSpec.provider,
				id: visionSpec.id,
				thinkingLevel: visionSpec.thinkingLevel ?? null,
				focusPrompt: normalizedFocus,
				items: includedInline.map(({ item }) => ({
					id: item.id,
					source: item.source,
					kind: item.kind,
					mimeType: item.mimeType,
					caption: item.caption,
					subpartId: item.subpartId ?? null,
					srcSha256: sha256Hex(item.src),
				})),
			}),
		);

		let transcription = readCache(cacheKey);
		if (transcription === undefined) {
			const promptHeader = buildMetadataSections({
				header: `Transcribe and describe the ${includedInline.length} attached image(s) in order for Olympiad Studio coaching.`,
				includedInline,
				metadataOnly: [],
				omitted: [],
				focusPrompt: normalizedFocus,
			});

			const userContent: VisionToolContentBlock[] = [
				{ type: "text", text: promptHeader },
				...includedInline.map(({ parsed }) => ({
					type: "image" as const,
					data: parsed.data,
					mimeType: parsed.mimeType,
				})),
			];

			const request: PluginInferenceRequest = {
				model: visionSpec,
				purpose: "user",
				...(input.signal !== undefined ? { signal: input.signal } : {}),
				options: { maxRetries: 0 },
				context: {
					systemPrompt: VISION_TRANSCRIBER_PROMPT,
					messages: [
						{
							role: "user",
							content: userContent,
							timestamp: Date.now(),
						},
					],
				},
			};

			let reply: Awaited<ReturnType<PluginInference["complete"]>>;
			try {
				reply = await input.inference.complete(request);
			} catch (error) {
				if (input.signal?.aborted || isAbortError(error)) {
					throw createAbortError(input.signal?.reason ?? error);
				}
				const message = error instanceof Error && error.message ? error.message : String(error);
				return buildFallbackResult({
					warning: `Vision model request failed: ${message}`,
					includedInline,
					metadataOnly,
					omitted,
					focusPrompt: input.focusPrompt,
				});
			}

			if (input.signal?.aborted || reply.stopReason === "aborted") {
				throw createAbortError(input.signal?.reason ?? reply.errorMessage);
			}

			const extracted = extractReplyText(reply);
			if (reply.stopReason === "error" || extracted.length === 0) {
				const reason =
					reply.errorMessage && reply.errorMessage.trim().length > 0
						? reply.errorMessage.trim()
						: "Vision model returned an empty transcription.";
				return buildFallbackResult({
					warning: `Vision transcription degraded: ${reason}`,
					includedInline,
					metadataOnly,
					omitted,
					focusPrompt: input.focusPrompt,
				});
			}

			transcription = extracted;
			writeCache(cacheKey, transcription);
		}

		const supplementSections: string[] = [
			`Visual transcription (${visionSpec.provider}/${visionSpec.id}):`,
			transcription,
		];
		if (metadataOnly.length > 0 || omitted.length > 0) {
			supplementSections.push(
				buildMetadataSections({
					header: "Additional visual attachment notes:",
					includedInline: [],
					metadataOnly,
					omitted,
				}),
			);
		}
		const summaryText = supplementSections.join("\n\n");

		return {
			mode: "vision_slot_summary",
			inspectedIds,
			summaryText,
			toolContent: [{ type: "text", text: summaryText }],
			...(omittedWarning !== undefined ? { warning: omittedWarning } : {}),
		};
	}

	return {
		inspectVisuals,
		clearCache() {
			cache.clear();
		},
	};
}
