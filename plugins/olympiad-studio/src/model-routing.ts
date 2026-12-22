import type { ModelCatalogResponse, PluginModelSpec } from "learnharness-plugin-api";
import {
	OLYMPIAD_MODEL_ROLES,
	type OlympiadModelRole,
	type OlympiadSettings,
	type OlympiadThinkingLevel,
} from "./domain.ts";

export type HostModelSlotName = keyof ModelCatalogResponse["slots"];
export type HostModelCatalogEntry = ModelCatalogResponse["models"][number];

export const OLYMPIAD_ROLE_DEFAULT_SLOTS: Readonly<Record<OlympiadModelRole, HostModelSlotName>> =
	Object.freeze({
		coach: "strong",
		parser: "cheap",
		vision: "vision",
	});

export type ModelResolutionSource = "override" | "host_slot";

export type ModelRoutingFailureCode =
	| "slot_unconfigured"
	| "model_not_in_catalog"
	| "provider_key_missing"
	| "vision_not_supported"
	| "thinking_level_unsupported";

export interface ModelResolutionRequested {
	readonly provider: string;
	readonly id: string;
	readonly thinkingLevel?: OlympiadThinkingLevel;
}

export interface ModelResolutionSuccess {
	readonly ok: true;
	readonly role: OlympiadModelRole;
	readonly hostSlot: HostModelSlotName;
	readonly source: ModelResolutionSource;
	readonly spec: PluginModelSpec;
	readonly entry: HostModelCatalogEntry;
}

export interface ModelResolutionFailure {
	readonly ok: false;
	readonly role: OlympiadModelRole;
	readonly hostSlot: HostModelSlotName;
	readonly source: ModelResolutionSource;
	readonly code: ModelRoutingFailureCode;
	readonly message: string;
	readonly requested?: ModelResolutionRequested;
}

export type ModelResolutionResult = ModelResolutionSuccess | ModelResolutionFailure;

export class ModelRoutingError extends Error {
	readonly role: OlympiadModelRole;
	readonly hostSlot: HostModelSlotName;
	readonly source: ModelResolutionSource;
	readonly code: ModelRoutingFailureCode;
	readonly requested?: ModelResolutionRequested;
	readonly resolution: ModelResolutionFailure;

	constructor(resolution: ModelResolutionFailure) {
		super(resolution.message);
		this.name = "ModelRoutingError";
		this.role = resolution.role;
		this.hostSlot = resolution.hostSlot;
		this.source = resolution.source;
		this.code = resolution.code;
		this.requested = resolution.requested;
		this.resolution = resolution;
	}
}

export function resolveModelForRole(
	role: OlympiadModelRole,
	settings: Pick<OlympiadSettings, "modelOverrides">,
	catalog: ModelCatalogResponse,
): ModelResolutionResult {
	const hostSlot = OLYMPIAD_ROLE_DEFAULT_SLOTS[role];
	const override = settings.modelOverrides?.[role] ?? null;

	let source: ModelResolutionSource;
	let requested: ModelResolutionRequested;

	if (override !== null) {
		source = "override";
		requested = {
			provider: override.provider,
			id: override.id,
			...(override.thinkingLevel !== undefined ? { thinkingLevel: override.thinkingLevel } : {}),
		};
	} else {
		source = "host_slot";
		const slot = catalog.slots?.[hostSlot] ?? null;
		if (!slot || !slot.model || !slot.model.provider || !slot.model.id) {
			return {
				ok: false,
				role,
				hostSlot,
				source,
				code: "slot_unconfigured",
				message: `Olympiad Studio "${role}" role uses host model slot "${hostSlot}", which is not configured. Configure the "${hostSlot}" slot in LearnHarness Settings or set an explicit "${role}" override in Olympiad Studio Settings.`,
			};
		}
		requested = {
			provider: slot.model.provider,
			id: slot.model.id,
			...(slot.thinkingLevel !== undefined
				? { thinkingLevel: slot.thinkingLevel as OlympiadThinkingLevel }
				: {}),
		};
	}

	const sourceLabel = source === "override" ? "plugin override" : `host "${hostSlot}" slot`;
	const entry = catalog.models.find(
		(candidate) => candidate.provider === requested.provider && candidate.id === requested.id,
	);
	if (!entry) {
		return {
			ok: false,
			role,
			hostSlot,
			source,
			code: "model_not_in_catalog",
			message: `Configured model "${requested.provider}/${requested.id}" for Olympiad Studio "${role}" (${sourceLabel}) is not present in the host model catalog.`,
			requested,
		};
	}

	const providerRow = catalog.providers.find((provider) => provider.id === requested.provider);
	if (!providerRow || providerRow.keyPresent !== true) {
		return {
			ok: false,
			role,
			hostSlot,
			source,
			code: "provider_key_missing",
			message: `Provider "${requested.provider}" for Olympiad Studio "${role}" (${requested.provider}/${requested.id}, ${sourceLabel}) does not have an active credential/connection.`,
			requested,
		};
	}

	if (role === "vision" && !entry.input.includes("image")) {
		return {
			ok: false,
			role,
			hostSlot,
			source,
			code: "vision_not_supported",
			message: `Model "${requested.provider}/${requested.id}" assigned to Olympiad Studio "vision" (${sourceLabel}) does not support image input.`,
			requested,
		};
	}

	if (requested.thinkingLevel !== undefined && !entry.supportedLevels.includes(requested.thinkingLevel)) {
		const supported = entry.supportedLevels.length > 0 ? entry.supportedLevels.join(", ") : "none";
		return {
			ok: false,
			role,
			hostSlot,
			source,
			code: "thinking_level_unsupported",
			message: `Thinking level "${requested.thinkingLevel}" is not supported by "${requested.provider}/${requested.id}" for Olympiad Studio "${role}" (${sourceLabel}). Supported levels: ${supported}.`,
			requested,
		};
	}

	const spec: PluginModelSpec = {
		provider: entry.provider,
		id: entry.id,
		...(requested.thinkingLevel !== undefined ? { thinkingLevel: requested.thinkingLevel } : {}),
	};

	return {
		ok: true,
		role,
		hostSlot,
		source,
		spec,
		entry,
	};
}

export function resolveAllModelRoles(
	settings: Pick<OlympiadSettings, "modelOverrides">,
	catalog: ModelCatalogResponse,
): Record<OlympiadModelRole, ModelResolutionResult> {
	return {
		coach: resolveModelForRole("coach", settings, catalog),
		parser: resolveModelForRole("parser", settings, catalog),
		vision: resolveModelForRole("vision", settings, catalog),
	};
}

export function requireResolvedModelForRole(
	role: OlympiadModelRole,
	settings: Pick<OlympiadSettings, "modelOverrides">,
	catalog: ModelCatalogResponse,
): ModelResolutionSuccess {
	const resolution = resolveModelForRole(role, settings, catalog);
	if (!resolution.ok) {
		throw new ModelRoutingError(resolution);
	}
	return resolution;
}

export { OLYMPIAD_MODEL_ROLES };
