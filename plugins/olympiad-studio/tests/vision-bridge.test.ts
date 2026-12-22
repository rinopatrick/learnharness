import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type {
	ModelCatalogResponse,
	PluginInference,
	PluginInferenceRequest,
} from "learnharness-plugin-api";
import { addAttemptAttachment, createAttemptRecord } from "../src/attempts.ts";
import { defaultModelOverrides, type OlympiadSettings } from "../src/domain.ts";
import { requireResolvedModelForRole } from "../src/model-routing.ts";
import { createTaskRecord } from "../src/tasks.ts";
import {
	MAX_VISUAL_BYTES_PER_CALL,
	MAX_VISUAL_IMAGES_PER_CALL,
	collectVisualItems,
	createVisionBridge,
	hasInlineVisualImages,
	resolveVisionRoutingPlan,
	type VisualItem,
} from "../src/vision-bridge.ts";

const T0 = "2026-12-22T10:00:00.000Z";
const PNG_RAW = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PNG_URI = `data:image/png;base64,${PNG_RAW}`;
const JPEG_RAW = "/9j/4AAQSkZJ";
const JPEG_URI = `data:image/jpeg;base64,${JPEG_RAW}`;

function makeLargePngUri(decodedByteSize: number, fillByte: number): string {
	const raw = Buffer.alloc(decodedByteSize, fillByte).toString("base64");
	return `data:image/png;base64,${raw}`;
}

function makeCatalog(overrides?: Partial<ModelCatalogResponse>): ModelCatalogResponse {
	return {
		models: [
			{
				id: "claude-opus-4-6",
				name: "Claude Opus 4.6",
				provider: "anthropic",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["off", "low", "medium", "high"],
				cost: null,
				contextWindow: 200_000,
				maxTokens: 16_384,
			},
			{
				id: "deepseek-r1",
				name: "DeepSeek R1",
				provider: "deepseek",
				reasoning: true,
				input: ["text"],
				supportedLevels: ["off", "low", "high"],
				cost: null,
				contextWindow: 64_000,
				maxTokens: 8_192,
			},
			{
				id: "gemini-2.5-pro",
				name: "Gemini 2.5 Pro",
				provider: "google",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["off", "low", "medium", "high"],
				cost: null,
				contextWindow: 1_000_000,
				maxTokens: 8_192,
			},
			{
				id: "gpt-4.1-vision",
				name: "GPT-4.1 Vision",
				provider: "openai",
				reasoning: false,
				input: ["text", "image"],
				supportedLevels: ["off"],
				cost: null,
				contextWindow: 128_000,
				maxTokens: 8_192,
			},
			{
				id: "ag-multimodal",
				name: "Antigravity Multimodal",
				provider: "antigravity",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["off", "medium", "high"],
				cost: null,
				contextWindow: null,
				maxTokens: null,
			},
			{
				id: "unkeyed-vision",
				name: "Unkeyed Vision",
				provider: "mistral",
				reasoning: false,
				input: ["text", "image"],
				supportedLevels: ["off"],
				cost: null,
				contextWindow: 64_000,
				maxTokens: 4_096,
			},
		],
		defaults: {
			model: { provider: "anthropic", id: "claude-opus-4-6" },
			thinkingLevel: "high",
		},
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
		slots: {
			strong: { model: { provider: "anthropic", id: "claude-opus-4-6" }, thinkingLevel: "high" },
			cheap: { model: { provider: "deepseek", id: "deepseek-r1" }, thinkingLevel: "low" },
			vision: { model: { provider: "google", id: "gemini-2.5-pro" } },
		},
		providers: [
			{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
			{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true },
			{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
			{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
			{ id: "antigravity", envVar: "", keyPresent: true },
			{ id: "mistral", envVar: "MISTRAL_API_KEY", keyPresent: false },
		],
		...overrides,
	};
}

function makeAssistantReply(
	text: string,
	stopReason: "stop" | "error" | "aborted" = "stop",
	errorMessage?: string,
) {
	return {
		role: "assistant" as const,
		api: "google-generative-ai",
		provider: "google",
		model: "gemini-2.5-pro",
		content: text.length > 0 ? [{ type: "text" as const, text }] : [],
		usage: {
			input: 100,
			output: 40,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 140,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		...(errorMessage !== undefined ? { errorMessage } : {}),
		timestamp: Date.now(),
	};
}

describe("collectVisualItems and resolveVisionRoutingPlan", () => {
	test("collects and filters task diagrams and attempt attachments cleanly", () => {
		const task = createTaskRecord({
			id: "task-vis",
			trackId: "IPhO",
			tier: "T4",
			title: "Circuit Diagram",
			statement: "Analyze the RLC bridge.",
			subparts: [{ id: "part-a", label: "A", prompt: "Find impedance." }],
			diagrams: [
				{ id: "diag-1", src: PNG_URI, mimeType: "image/png", caption: "Bridge schematic" },
				{ id: "diag-2", src: "/diagrams/wave.png", mimeType: "image/png", caption: "Waveform" },
			],
			sourceKind: "curated_external",
			originFormat: "pdf",
			soloMinutes: 120,
			createdAt: T0,
		});

		let attempt = createAttemptRecord(task, { id: "att-vis", createdAt: T0 });
		attempt = addAttemptAttachment(task, attempt, {
			id: "photo-1",
			kind: "photo",
			src: JPEG_URI,
			mimeType: "image/jpeg",
			caption: "Handwritten KVL loop",
			subpartId: "part-a",
			createdAt: T0,
		}).attempt;
		attempt = addAttemptAttachment(task, attempt, {
			id: "sketch-1",
			kind: "sketch",
			src: PNG_URI,
			mimeType: "image/png",
			caption: "Phasor diagram",
			createdAt: T0,
		}).attempt;

		const all = collectVisualItems(task, attempt);
		assert.deepEqual(
			all.map((item) => [item.id, item.source, item.kind, item.subpartId ?? null]),
			[
				["diag-1", "task_diagram", "diagram", null],
				["diag-2", "task_diagram", "diagram", null],
				["photo-1", "attempt_attachment", "photo", "part-a"],
				["sketch-1", "attempt_attachment", "sketch", null],
			],
		);
		assert.equal(hasInlineVisualImages(all), true);

		const diagramsOnly = collectVisualItems(task);
		assert.deepEqual(diagramsOnly.map((i) => i.id), ["diag-1", "diag-2"]);

		const filteredDiag = collectVisualItems(task, attempt, { diagramIds: ["diag-2"] });
		assert.deepEqual(filteredDiag.map((i) => i.id), ["diag-2"]);
		assert.equal(hasInlineVisualImages(filteredDiag), false);

		const filteredAtt = collectVisualItems(task, attempt, { attachmentIds: ["photo-1"] });
		assert.deepEqual(filteredAtt.map((i) => i.id), ["photo-1"]);

		const filteredBoth = collectVisualItems(task, attempt, {
			diagramIds: ["diag-1"],
			attachmentIds: ["sketch-1"],
		});
		assert.deepEqual(filteredBoth.map((i) => i.id), ["diag-1", "sketch-1"]);

		assert.deepEqual(collectVisualItems(task, attempt, { attachmentIds: [] }), []);
		assert.deepEqual(collectVisualItems(task, attempt, { diagramIds: [] }), []);
	});

	test("resolves routing across none, native_tool_images, vision_slot_summary, Antigravity fallback, and missing vision slot/key", () => {
		const catalog = makeCatalog();
		const defaultSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: defaultModelOverrides(),
		};

		const multimodalCoach = requireResolvedModelForRole("coach", defaultSettings, catalog);

		assert.equal(resolveVisionRoutingPlan(multimodalCoach, defaultSettings, catalog, false).mode, "none");

		const nativePlan = resolveVisionRoutingPlan(multimodalCoach, defaultSettings, catalog, true);
		assert.equal(nativePlan.mode, "native_tool_images");

		const sameOverrideSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				vision: { provider: "anthropic", id: "claude-opus-4-6" },
			},
		};
		assert.equal(
			resolveVisionRoutingPlan(multimodalCoach, sameOverrideSettings, catalog, true).mode,
			"native_tool_images",
		);

		const sameModelSameThinkingSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				vision: { provider: "anthropic", id: "claude-opus-4-6", thinkingLevel: "high" },
			},
		};
		assert.equal(
			resolveVisionRoutingPlan(multimodalCoach, sameModelSameThinkingSettings, catalog, true).mode,
			"native_tool_images",
		);

		const sameModelDistinctThinkingSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				vision: { provider: "anthropic", id: "claude-opus-4-6", thinkingLevel: "low" },
			},
		};
		const distinctThinkingPlan = resolveVisionRoutingPlan(
			multimodalCoach,
			sameModelDistinctThinkingSettings,
			catalog,
			true,
		);
		assert.equal(distinctThinkingPlan.mode, "vision_slot_summary");
		if (distinctThinkingPlan.mode === "vision_slot_summary") {
			assert.deepEqual(distinctThinkingPlan.visionModel.spec, {
				provider: "anthropic",
				id: "claude-opus-4-6",
				thinkingLevel: "low",
			});
		}

		const distinctVisionSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				vision: { provider: "openai", id: "gpt-4.1-vision" },
			},
		};
		const overridePlan = resolveVisionRoutingPlan(
			multimodalCoach,
			distinctVisionSettings,
			catalog,
			true,
		);
		assert.equal(overridePlan.mode, "vision_slot_summary");
		if (overridePlan.mode === "vision_slot_summary") {
			assert.deepEqual(overridePlan.visionModel.spec, {
				provider: "openai",
				id: "gpt-4.1-vision",
			});
		}

		const textCoachSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
			},
		};
		const textOnlyCoach = requireResolvedModelForRole("coach", textCoachSettings, catalog);
		const textCoachPlan = resolveVisionRoutingPlan(textOnlyCoach, textCoachSettings, catalog, true);
		assert.equal(textCoachPlan.mode, "vision_slot_summary");
		if (textCoachPlan.mode === "vision_slot_summary") {
			assert.deepEqual(textCoachPlan.visionModel.spec, {
				provider: "google",
				id: "gemini-2.5-pro",
			});
		}

		const agVisionSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				vision: { provider: "antigravity", id: "ag-multimodal" },
			},
		};
		const agWithMultimodalCoach = resolveVisionRoutingPlan(
			multimodalCoach,
			agVisionSettings,
			catalog,
			true,
		);
		assert.equal(agWithMultimodalCoach.mode, "native_tool_images");
		assert.match(agWithMultimodalCoach.reason, /Antigravity ACP/i);

		const agWithTextCoach = resolveVisionRoutingPlan(
			textOnlyCoach,
			{
				modelOverrides: {
					coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
					parser: null,
					vision: { provider: "antigravity", id: "ag-multimodal" },
				},
			},
			catalog,
			true,
		);
		assert.equal(agWithTextCoach.mode, "unavailable_fallback");
		assert.match(agWithTextCoach.reason, /Antigravity ACP/i);

		const missingVisionSlotCatalog = makeCatalog({
			slots: { ...catalog.slots, vision: null },
		});
		const noSlotPlan = resolveVisionRoutingPlan(
			textOnlyCoach,
			textCoachSettings,
			missingVisionSlotCatalog,
			true,
		);
		assert.equal(noSlotPlan.mode, "unavailable_fallback");
		assert.match(noSlotPlan.reason, /vision/i);

		const unkeyedVisionPlan = resolveVisionRoutingPlan(
			textOnlyCoach,
			{
				modelOverrides: {
					coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
					parser: null,
					vision: { provider: "mistral", id: "unkeyed-vision" },
				},
			},
			catalog,
			true,
		);
		assert.equal(unkeyedVisionPlan.mode, "unavailable_fallback");
		assert.match(unkeyedVisionPlan.reason, /credential|connection/i);
	});
});

describe("createVisionBridge().inspectVisuals", () => {
	test("delivers raw base64 native image blocks without data URI prefix, handles relative paths, and enforces count & byte caps", async () => {
		const bridge = createVisionBridge();
		const plan = { mode: "native_tool_images" as const, reason: "multimodal coach" };

		const mixedItems: VisualItem[] = [
			{
				id: "att-png",
				source: "attempt_attachment",
				kind: "sketch",
				mimeType: "image/png",
				src: PNG_URI,
				caption: "Triangle altitudes",
				subpartId: "part-1",
			},
			{
				id: "diag-rel",
				source: "task_diagram",
				kind: "diagram",
				mimeType: "image/png",
				src: "/assets/figure-1.png",
				caption: "Relative path figure",
			},
			{
				id: "att-jpg",
				source: "attempt_attachment",
				kind: "photo",
				mimeType: "image/jpeg",
				src: JPEG_URI,
				caption: "Handwritten algebra",
			},
		];

		const res = await bridge.inspectVisuals({ items: mixedItems, plan });
		assert.equal(res.mode, "native_tool_images");
		assert.deepEqual(res.inspectedIds, ["att-png", "att-jpg"]);
		assert.equal(res.warning, undefined);
		assert.match(res.summaryText, /Relative path figure/);
		assert.match(res.summaryText, /\/assets\/figure-1\.png/);

		const imageBlocks = res.toolContent.filter((b) => b.type === "image");
		assert.equal(imageBlocks.length, 2);
		assert.deepEqual(imageBlocks[0], { type: "image", data: PNG_RAW, mimeType: "image/png" });
		assert.deepEqual(imageBlocks[1], { type: "image", data: JPEG_RAW, mimeType: "image/jpeg" });
		for (const block of imageBlocks) {
			assert.equal(block.data.startsWith("data:"), false);
		}

		const relOnlyRes = await bridge.inspectVisuals({
			items: [mixedItems[1]!],
			plan: { mode: "none", reason: "No inline images" },
		});
		assert.equal(relOnlyRes.mode, "none");
		assert.deepEqual(relOnlyRes.inspectedIds, []);
		assert.match(relOnlyRes.summaryText, /Relative path figure/);

		const sixImages: VisualItem[] = Array.from({ length: MAX_VISUAL_IMAGES_PER_CALL + 2 }, (_, idx) => ({
			id: `img-${idx + 1}`,
			source: "attempt_attachment",
			kind: "sketch",
			mimeType: "image/png",
			src: PNG_URI,
			caption: `Sketch ${idx + 1}`,
		}));
		const cappedCountRes = await bridge.inspectVisuals({ items: sixImages, plan });
		assert.equal(cappedCountRes.mode, "native_tool_images");
		assert.equal(cappedCountRes.inspectedIds.length, MAX_VISUAL_IMAGES_PER_CALL);
		assert.deepEqual(cappedCountRes.inspectedIds, ["img-1", "img-2", "img-3", "img-4"]);
		assert.ok(cappedCountRes.warning);
		assert.match(cappedCountRes.summaryText, /img-5/);
		assert.match(cappedCountRes.summaryText, /img-6/);

		const perImageBytes = 1_800_000;
		assert.ok(perImageBytes * 3 <= MAX_VISUAL_BYTES_PER_CALL);
		assert.ok(perImageBytes * 4 > MAX_VISUAL_BYTES_PER_CALL);
		const heavyImages: VisualItem[] = [1, 2, 3, 4].map((idx) => ({
			id: `heavy-${idx}`,
			source: "attempt_attachment",
			kind: "photo",
			mimeType: "image/png",
			src: makeLargePngUri(perImageBytes, idx),
			caption: `Heavy photo ${idx}`,
		}));
		const cappedBytesRes = await bridge.inspectVisuals({ items: heavyImages, plan });
		assert.equal(cappedBytesRes.mode, "native_tool_images");
		assert.deepEqual(cappedBytesRes.inspectedIds, ["heavy-1", "heavy-2", "heavy-3"]);
		assert.ok(cappedBytesRes.warning);
		assert.match(cappedBytesRes.summaryText, /heavy-4/);
		assert.match(cappedBytesRes.summaryText, /bytes per call/);
	});

	test("transcribes via vision slot with raw base64 image blocks, caches by SHA-256, and respects LRU & cache clear", async () => {
		const catalog = makeCatalog();
		const textCoachSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
			},
		};
		const textCoach = requireResolvedModelForRole("coach", textCoachSettings, catalog);
		const plan = resolveVisionRoutingPlan(textCoach, textCoachSettings, catalog, true);
		assert.equal(plan.mode, "vision_slot_summary");

		const requests: PluginInferenceRequest[] = [];
		const inference: Pick<PluginInference, "complete"> = {
			async complete(request) {
				requests.push(request);
				return makeAssistantReply(`Transcription #${requests.length}: x^2 + y^2 = z^2`);
			},
		};

		const bridge = createVisionBridge({ maxCacheEntries: 2 });
		const items: VisualItem[] = [
			{
				id: "att-1",
				source: "attempt_attachment",
				kind: "photo",
				mimeType: "image/png",
				src: PNG_URI,
				caption: "Board work",
			},
		];

		const first = await bridge.inspectVisuals({
			items,
			plan,
			focusPrompt: "Read the equations",
			inference,
		});
		assert.equal(first.mode, "vision_slot_summary");
		assert.deepEqual(first.inspectedIds, ["att-1"]);
		assert.equal(first.warning, undefined);
		assert.match(first.summaryText, /Transcription #1: x\^2 \+ y\^2 = z\^2/);
		assert.equal(first.toolContent.length, 1);
		assert.equal(first.toolContent[0]?.type, "text");
		assert.equal(requests.length, 1);

		const sentReq = requests[0]!;
		assert.deepEqual(sentReq.model, { provider: "google", id: "gemini-2.5-pro" });
		assert.equal(sentReq.purpose, "user");
		assert.deepEqual(sentReq.options, { maxRetries: 0 });
		assert.ok(sentReq.context.systemPrompt && sentReq.context.systemPrompt.length > 20);
		assert.match(sentReq.context.systemPrompt, /\bTask\b/);
		assert.doesNotMatch(sentReq.context.systemPrompt, /\bproblem\b/i);
		const userMsg = sentReq.context.messages[0];
		assert.equal(userMsg?.role, "user");
		assert.ok(Array.isArray(userMsg.content));
		const sentImages = userMsg.content.filter((block) => block.type === "image");
		assert.equal(sentImages.length, 1);
		assert.deepEqual(sentImages[0], { type: "image", data: PNG_RAW, mimeType: "image/png" });

		const cached = await bridge.inspectVisuals({
			items,
			plan,
			focusPrompt: "Read the equations",
			inference,
		});
		assert.equal(requests.length, 1, "Identical inputs should hit SHA-256 cache");
		assert.equal(cached.summaryText, first.summaryText);

		const differentFocus = await bridge.inspectVisuals({
			items,
			plan,
			focusPrompt: "Check boundary labels",
			inference,
		});
		assert.equal(requests.length, 2, "Changing focusPrompt must miss cache");
		assert.match(differentFocus.summaryText, /Transcription #2/);

		const differentCaption = await bridge.inspectVisuals({
			items: [{ ...items[0]!, caption: "Updated board work" }],
			plan,
			focusPrompt: "Read the equations",
			inference,
		});
		assert.equal(requests.length, 3, "Changing caption must miss cache and evict oldest LRU entry");
		assert.match(differentCaption.summaryText, /Transcription #3/);

		await bridge.inspectVisuals({
			items,
			plan,
			focusPrompt: "Read the equations",
			inference,
		});
		assert.equal(requests.length, 4, "Evicted LRU entry must recompute");

		bridge.clearCache();
		await bridge.inspectVisuals({
			items,
			plan,
			focusPrompt: "Read the equations",
			inference,
		});
		assert.equal(requests.length, 5, "clearCache() must invalidate cached summaries");
	});

	test("degrades safely on vision error/empty replies/unavailable_fallback and propagates aborts", async () => {
		const catalog = makeCatalog();
		const textCoachSettings: Pick<OlympiadSettings, "modelOverrides"> = {
			modelOverrides: {
				...defaultModelOverrides(),
				coach: { provider: "deepseek", id: "deepseek-r1", thinkingLevel: "high" },
			},
		};
		const textCoach = requireResolvedModelForRole("coach", textCoachSettings, catalog);
		const plan = resolveVisionRoutingPlan(textCoach, textCoachSettings, catalog, true);
		assert.equal(plan.mode, "vision_slot_summary");

		const items: VisualItem[] = [
			{
				id: "att-err",
				source: "attempt_attachment",
				kind: "photo",
				mimeType: "image/jpeg",
				src: JPEG_URI,
				caption: "Important geometric lemma sketch",
			},
		];

		const bridge = createVisionBridge();

		const errorStopRes = await bridge.inspectVisuals({
			items,
			plan,
			inference: {
				async complete() {
					return makeAssistantReply("", "error", "Vision provider 503");
				},
			},
		});
		assert.equal(errorStopRes.mode, "unavailable_fallback");
		assert.deepEqual(errorStopRes.inspectedIds, []);
		assert.match(errorStopRes.warning ?? "", /Vision provider 503/);
		assert.match(errorStopRes.summaryText, /Important geometric lemma sketch/);

		const emptyTextRes = await bridge.inspectVisuals({
			items,
			plan,
			inference: {
				async complete() {
					return makeAssistantReply("   ", "stop");
				},
			},
		});
		assert.equal(emptyTextRes.mode, "unavailable_fallback");
		assert.match(emptyTextRes.warning ?? "", /empty transcription/i);
		assert.match(emptyTextRes.summaryText, /Important geometric lemma sketch/);

		const thrownRes = await bridge.inspectVisuals({
			items,
			plan,
			inference: {
				async complete() {
					throw new Error("Socket reset by peer");
				},
			},
		});
		assert.equal(thrownRes.mode, "unavailable_fallback");
		assert.match(thrownRes.warning ?? "", /Socket reset by peer/);
		assert.match(thrownRes.summaryText, /Important geometric lemma sketch/);

		const unavailableRes = await bridge.inspectVisuals({
			items,
			plan: { mode: "unavailable_fallback", reason: "Vision slot not configured." },
		});
		assert.equal(unavailableRes.mode, "unavailable_fallback");
		assert.equal(unavailableRes.warning, "Vision slot not configured.");
		assert.match(unavailableRes.summaryText, /Important geometric lemma sketch/);

		const preAborted = new AbortController();
		preAborted.abort();
		let calledOnPreAbort = false;
		await assert.rejects(
			() =>
				bridge.inspectVisuals({
					items,
					plan,
					signal: preAborted.signal,
					inference: {
						async complete() {
							calledOnPreAbort = true;
							return makeAssistantReply("should not run");
						},
					},
				}),
			(err: unknown) => err instanceof Error && err.name === "AbortError",
		);
		assert.equal(calledOnPreAbort, false);

		await assert.rejects(
			() =>
				bridge.inspectVisuals({
					items,
					plan,
					inference: {
						async complete() {
							return makeAssistantReply("", "aborted", "Cancelled");
						},
					},
				}),
			(err: unknown) => err instanceof Error && err.name === "AbortError",
		);
	});
});
