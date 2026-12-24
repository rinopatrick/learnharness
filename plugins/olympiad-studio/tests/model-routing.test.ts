import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ModelCatalogResponse } from "learnharness-plugin-api";
import { defaultModelOverrides, defaultSettings } from "../src/domain.ts";
import {
	ModelRoutingError,
	OLYMPIAD_ROLE_DEFAULT_SLOTS,
	requireResolvedModelForRole,
	resolveAllModelRoles,
	resolveModelForRole,
} from "../src/model-routing.ts";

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
				id: "gpt-5-mini",
				name: "GPT-5 Mini",
				provider: "openai",
				reasoning: true,
				input: ["text"],
				supportedLevels: ["off", "minimal", "low", "medium"],
				cost: null,
				contextWindow: 128_000,
				maxTokens: 8192,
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
				maxTokens: 8192,
			},
			{
				id: "disconnected-model",
				name: "Disconnected Model",
				provider: "mistral",
				reasoning: false,
				input: ["text"],
				supportedLevels: ["off"],
				cost: null,
				contextWindow: 32_000,
				maxTokens: 4096,
			},
		],
		defaults: {
			model: { provider: "anthropic", id: "claude-opus-4-6" },
			thinkingLevel: "high",
		},
		rolePins: {
			researcher: { model: { provider: "openai", id: "gpt-5-mini" } },
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
		slots: {
			strong: {
				model: { provider: "anthropic", id: "claude-opus-4-6" },
				thinkingLevel: "high",
			},
			cheap: {
				model: { provider: "openai", id: "gpt-5-mini" },
				thinkingLevel: "low",
			},
			vision: {
				model: { provider: "google", id: "gemini-2.5-pro" },
			},
		},
		providers: [
			{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
			{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
			{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
			{ id: "mistral", envVar: "MISTRAL_API_KEY", keyPresent: false },
		],
		...overrides,
	};
}

describe("Olympiad Studio model-slot routing", () => {
	test("maps coach -> strong, parser -> cheap, and vision -> vision host slots by default", () => {
		assert.deepEqual(OLYMPIAD_ROLE_DEFAULT_SLOTS, {
			coach: "strong",
			parser: "cheap",
			vision: "vision",
		});

		const catalog = makeCatalog();
		const resolved = resolveAllModelRoles(defaultSettings(), catalog);

		assert.equal(resolved.coach.ok, true);
		if (resolved.coach.ok) {
			assert.equal(resolved.coach.source, "host_slot");
			assert.equal(resolved.coach.hostSlot, "strong");
			assert.deepEqual(resolved.coach.spec, {
				provider: "anthropic",
				id: "claude-opus-4-6",
				thinkingLevel: "high",
			});
		}

		assert.equal(resolved.parser.ok, true);
		if (resolved.parser.ok) {
			assert.equal(resolved.parser.source, "host_slot");
			assert.equal(resolved.parser.hostSlot, "cheap");
			assert.deepEqual(resolved.parser.spec, {
				provider: "openai",
				id: "gpt-5-mini",
				thinkingLevel: "low",
			});
		}

		assert.equal(resolved.vision.ok, true);
		if (resolved.vision.ok) {
			assert.equal(resolved.vision.source, "host_slot");
			assert.equal(resolved.vision.hostSlot, "vision");
			assert.deepEqual(resolved.vision.spec, {
				provider: "google",
				id: "gemini-2.5-pro",
			});
		}
	});

	test("applies explicit per-role plugin overrides without falling back to host slots when an override fails", () => {
		const catalog = makeCatalog();
		const settingsWithOverride = {
			modelOverrides: {
				...defaultModelOverrides(),
				parser: { provider: "google", id: "gemini-2.5-pro", thinkingLevel: "medium" as const },
			},
		};

		const parserRes = resolveModelForRole("parser", settingsWithOverride, catalog);
		assert.equal(parserRes.ok, true);
		if (parserRes.ok) {
			assert.equal(parserRes.source, "override");
			assert.equal(parserRes.hostSlot, "cheap");
			assert.deepEqual(parserRes.spec, {
				provider: "google",
				id: "gemini-2.5-pro",
				thinkingLevel: "medium",
			});
		}

		const coachRes = resolveModelForRole("coach", settingsWithOverride, catalog);
		assert.equal(coachRes.ok, true);
		if (coachRes.ok) {
			assert.equal(coachRes.source, "host_slot");
			assert.equal(coachRes.spec.id, "claude-opus-4-6");
		}

		const brokenOverrideSettings = {
			modelOverrides: {
				...defaultModelOverrides(),
				parser: { provider: "openai", id: "nonexistent-model" },
			},
		};
		const failedOverride = resolveModelForRole("parser", brokenOverrideSettings, catalog);
		assert.equal(failedOverride.ok, false);
		if (!failedOverride.ok) {
			assert.equal(failedOverride.source, "override");
			assert.equal(failedOverride.code, "model_not_in_catalog");
			assert.deepEqual(failedOverride.requested, { provider: "openai", id: "nonexistent-model" });
		}
	});

	test("refuses unconfigured slots with zero fallback to other slots, defaults, or rolePins", () => {
		const base = makeCatalog();
		const catalog = makeCatalog({
			slots: {
				strong: base.slots.strong,
				cheap: null,
				vision: base.slots.vision,
			},
		});

		const parserRes = resolveModelForRole("parser", defaultSettings(), catalog);
		assert.equal(parserRes.ok, false);
		if (!parserRes.ok) {
			assert.equal(parserRes.source, "host_slot");
			assert.equal(parserRes.hostSlot, "cheap");
			assert.equal(parserRes.code, "slot_unconfigured");
		}

		assert.throws(
			() => requireResolvedModelForRole("parser", defaultSettings(), catalog),
			(error: unknown) =>
				error instanceof ModelRoutingError &&
				error.code === "slot_unconfigured" &&
				error.role === "parser" &&
				error.hostSlot === "cheap",
		);
	});

	test("rejects missing provider keys, unsupported thinking levels, and non-image vision models", () => {
		const catalog = makeCatalog();

		const missingKey = resolveModelForRole(
			"parser",
			{
				modelOverrides: {
					...defaultModelOverrides(),
					parser: { provider: "mistral", id: "disconnected-model" },
				},
			},
			catalog,
		);
		assert.equal(missingKey.ok, false);
		if (!missingKey.ok) {
			assert.equal(missingKey.code, "provider_key_missing");
			assert.equal(missingKey.source, "override");
		}

		const badThinking = resolveModelForRole(
			"parser",
			{
				modelOverrides: {
					...defaultModelOverrides(),
					parser: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "xhigh" },
				},
			},
			catalog,
		);
		assert.equal(badThinking.ok, false);
		if (!badThinking.ok) {
			assert.equal(badThinking.code, "thinking_level_unsupported");
		}

		const textOnlyVision = resolveModelForRole(
			"vision",
			{
				modelOverrides: {
					...defaultModelOverrides(),
					vision: { provider: "openai", id: "gpt-5-mini" },
				},
			},
			catalog,
		);
		assert.equal(textOnlyVision.ok, false);
		if (!textOnlyVision.ok) {
			assert.equal(textOnlyVision.code, "vision_not_supported");
		}

		const slotTextOnlyVisionCatalog = makeCatalog({
			slots: {
				...catalog.slots,
				vision: { model: { provider: "openai", id: "gpt-5-mini" } },
			},
		});
		const slotVisionFailure = resolveModelForRole("vision", defaultSettings(), slotTextOnlyVisionCatalog);
		assert.equal(slotVisionFailure.ok, false);
		if (!slotVisionFailure.ok) {
			assert.equal(slotVisionFailure.code, "vision_not_supported");
			assert.equal(slotVisionFailure.source, "host_slot");
		}
	});

	test("reports provider_key_missing when real host catalog omits models for an unkeyed provider", () => {
		const base = makeCatalog();
		const realHostCatalog = makeCatalog({
			models: base.models.filter((entry) => entry.provider !== "mistral"),
			slots: {
				...base.slots,
				cheap: { model: { provider: "mistral", id: "mistral-large-latest" } },
			},
			providers: [
				{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true },
				{ id: "openai", envVar: "OPENAI_API_KEY", keyPresent: true },
				{ id: "google", envVar: "GEMINI_API_KEY", keyPresent: true },
				{ id: "mistral", envVar: "MISTRAL_API_KEY", keyPresent: false },
			],
		});

		const slotRes = resolveModelForRole("parser", defaultSettings(), realHostCatalog);
		assert.equal(slotRes.ok, false);
		if (!slotRes.ok) {
			assert.equal(slotRes.code, "provider_key_missing");
			assert.equal(slotRes.source, "host_slot");
		}

		const overrideRes = resolveModelForRole(
			"coach",
			{
				modelOverrides: {
					...defaultModelOverrides(),
					coach: { provider: "mistral", id: "mistral-large-latest" },
				},
			},
			realHostCatalog,
		);
		assert.equal(overrideRes.ok, false);
		if (!overrideRes.ok) {
			assert.equal(overrideRes.code, "provider_key_missing");
			assert.equal(overrideRes.source, "override");
		}
	});
});
