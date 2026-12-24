import type {
	PluginFrontendContext,
	PluginModelPickerProps,
	PluginModelValue,
	PluginSettingsRow,
	PluginSettingsSchema,
	PluginThinkingPickerProps,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	OLYMPIAD_MODEL_ROLES,
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	formatTierSoloBudgetError,
	isOlympiadThinkingLevel,
	isTrackId,
	isValidSoloMinutesForTier,
	type ModelOverridePin,
	type OlympiadModelOverrides,
	type OlympiadModelRole,
	type OlympiadSettings,
	type OlympiadThinkingLevel,
	type TierId,
	type TrackId,
} from "./domain.ts";
import {
	LOCAL_VERIFIER_NON_SANDBOX_NOTICE,
	MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
	MAX_LOCAL_VERIFIER_TIMEOUT_MS,
	MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
	MIN_LOCAL_VERIFIER_TIMEOUT_MS,
	defaultLocalVerifierSettings,
} from "./local-verifier.ts";
import { OLYMPIAD_ROLE_DEFAULT_SLOTS } from "./model-routing.ts";
import type {
	ModelRoutingStateOutput,
	StateMutationOutput,
	StudioState,
} from "./protocol.ts";
import {
	el,
	errorMessage,
	lifetime,
	mountRecoveryCard,
	widget,
	type StateObserver,
} from "./ui-helpers.ts";

export interface SettingsViewDeps {
	ctx: PluginFrontendContext;
	getSnapshot: () => StudioState | null;
	publish: (next: StudioState) => void;
	refresh: () => Promise<void>;
	observe: (observer: StateObserver, signal: AbortSignal) => void;
}

type HostThinkingLevel = NonNullable<PluginThinkingPickerProps["value"]>;

interface RoleMeta {
	readonly role: OlympiadModelRole;
	readonly title: string;
	readonly description: string;
}

const ROLE_META: readonly RoleMeta[] = [
	{
		role: "coach",
		title: "Coach & Critique model",
		description: "Used for proof critique, Socratic coaching, and deep Task evaluation.",
	},
	{
		role: "parser",
		title: "Task Parser & Metadata model",
		description: "Used by the async AI Parser Draft worker when importing tasks.",
	},
	{
		role: "vision",
		title: "Vision & Diagrams model",
		description: "Used for diagram and handwritten-work image understanding (requires image input support).",
	},
];

interface RoleUiNodes {
	readonly card: HTMLElement;
	readonly statusEl: HTMLElement;
	readonly toggleSlot: HTMLElement;
	readonly pickersContainer: HTMLElement;
	readonly modelSlot: HTMLElement;
	readonly thinkingSlot: HTMLElement;
	toggleHandle: PluginWidgetHandle<PluginSettingsSchema> | null;
	pickerScope: AbortController | null;
	modelHandle: PluginWidgetHandle<PluginModelPickerProps> | null;
	thinkingHandle: PluginWidgetHandle<PluginThinkingPickerProps> | null;
}

export function mountSettingsView(
	deps: SettingsViewDeps,
	container: HTMLElement,
	hostSignal: AbortSignal,
): () => void {
	const { ctx, getSnapshot, publish, refresh, observe } = deps;
	const scope = lifetime(hostSignal, ctx.signal);
	const signal = scope.signal;

	const root = el("div", "os-root os-settings");
	const recovery = mountRecoveryCard(
		ctx.ui,
		"Unable to load Olympiad Studio settings",
		() => refresh(),
		signal,
	);

	const errorEl = el("p", "os-error");
	errorEl.setAttribute("role", "alert");

	const body = el("div", "os-settings-body");
	body.hidden = true;

	const generalSection = el("section", "os-settings-section");
	const verifierNotice = el("p", "os-local-verifier-notice", LOCAL_VERIFIER_NON_SANDBOX_NOTICE);
	verifierNotice.setAttribute("role", "note");
	const settingsRowsHost = el("div", "os-settings-rows");
	generalSection.append(verifierNotice, settingsRowsHost);
	const modelSection = el("section", "os-settings-section os-model-settings");
	modelSection.append(
		el("h3", "os-settings-heading", "Model Role Overrides"),
		el(
			"p",
			"os-muted",
			"By default, Olympiad Studio follows LearnHarness host model slots (strong, cheap, vision). Enable an override below to pin a specific model for Olympiad Studio only without modifying host defaults.",
		),
	);

	const routingNote = el("p", "os-muted os-model-routing-note");
	routingNote.hidden = true;
	const modelRolesContainer = el("div", "os-model-roles");
	modelRolesContainer.hidden = true;

	const roleNodes = new Map<OlympiadModelRole, RoleUiNodes>();
	for (const meta of ROLE_META) {
		const slotName = OLYMPIAD_ROLE_DEFAULT_SLOTS[meta.role];
		const card = el("div", "os-model-role");
		card.dataset.osRole = meta.role;

		const header = el("div", "os-model-role-header");
		header.append(
			el("strong", "os-model-role-title", meta.title),
			el("span", "os-model-role-slot", `Default host slot: ${slotName}`),
		);
		const desc = el("p", "os-muted", meta.description);
		const statusEl = el("p", "os-model-status");
		const toggleSlot = el("div", "os-model-toggle-slot");
		const pickersContainer = el("div", "os-model-pickers");
		pickersContainer.hidden = true;

		const modelField = el("div", "os-model-picker-field");
		modelField.append(el("span", "os-label", "Override model"));
		const modelSlot = el("div", "os-model-picker-slot");
		modelField.append(modelSlot);

		const thinkingField = el("div", "os-model-picker-field");
		thinkingField.append(el("span", "os-label", "Thinking level"));
		const thinkingSlot = el("div", "os-thinking-picker-slot");
		thinkingField.append(thinkingSlot);

		pickersContainer.append(modelField, thinkingField);
		card.append(header, desc, statusEl, toggleSlot, pickersContainer);
		modelRolesContainer.append(card);

		roleNodes.set(meta.role, {
			card,
			statusEl,
			toggleSlot,
			pickersContainer,
			modelSlot,
			thinkingSlot,
			toggleHandle: null,
			pickerScope: null,
			modelHandle: null,
			thinkingHandle: null,
		});
	}

	modelSection.append(routingNote, modelRolesContainer);
	body.append(generalSection, modelSection);

	root.append(recovery.element, errorEl, body);
	container.append(root);

	let rowsHandle: PluginWidgetHandle<PluginSettingsSchema> | null = null;
	let currentState: StudioState | null = null;
	let routingState: ModelRoutingStateOutput | null = null;
	let routingAttempted = false;
	let routingRefreshing = false;
	let routingFetchSeq = 0;
	let lastSettingsRevForRouting = -1;
	let hadLoadError = false;
	const overrideDraft = new Set<OlympiadModelRole>();

	const disposeRolePickers = (role: OlympiadModelRole): void => {
		const nodes = roleNodes.get(role);
		if (!nodes) return;
		if (nodes.pickerScope) {
			nodes.pickerScope.abort();
			nodes.pickerScope = null;
		}
		nodes.modelHandle = null;
		nodes.thinkingHandle = null;
		nodes.modelSlot.replaceChildren();
		nodes.thinkingSlot.replaceChildren();
		nodes.pickersContainer.hidden = true;
	};

	const save = async (patch: {
		defaultTrack?: TrackId;
		tierSoloMinutes?: Partial<Record<TierId, number>>;
		modelOverrides?: Partial<OlympiadModelOverrides>;
		localVerifier?: Partial<OlympiadSettings["localVerifier"]>;
	}): Promise<void> => {
		const latest = getSnapshot();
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
				step: def.stepMinutes,
				validate: (value) =>
					isValidSoloMinutesForTier(tier, value) ? undefined : formatTierSoloBudgetError(tier),
				onChange: async (value) => {
					await save({ tierSoloMinutes: { [tier]: Number(value) } });
				},
			});
		}

		const verifier = settings.localVerifier ?? defaultLocalVerifierSettings();
		const verifierDisabled = !verifier.enabled;
		rows.push(
			{
				key: "localVerifier.enabled",
				label: "AI Local Verifier",
				description: LOCAL_VERIFIER_NON_SANDBOX_NOTICE,
				type: "toggle",
				value: verifier.enabled,
				onChange: async (enabled) => {
					await save({ localVerifier: { enabled } });
				},
			},
			{
				key: "localVerifier.approvalMode",
				label: "Local verifier approval mode",
				description: "Confirm pauses before every run. Auto runs approved scripts immediately.",
				type: "dropdown",
				value: verifier.approvalMode,
				disabled: verifierDisabled,
				options: [
					{ value: "confirm", label: "Confirm" },
					{ value: "auto", label: "Auto" },
				],
				onChange: async (value) => {
					if (value !== "confirm" && value !== "auto") {
						throw new Error('Approval mode must be "confirm" or "auto".');
					}
					await save({ localVerifier: { approvalMode: value } });
				},
			},
			{
				key: "localVerifier.pythonExecutable",
				label: "Python executable",
				type: "text",
				value: verifier.pythonExecutable,
				disabled: verifierDisabled,
				onChange: async (value) => {
					await save({ localVerifier: { pythonExecutable: value } });
				},
			},
			{
				key: "localVerifier.gppExecutable",
				label: "g++ executable",
				type: "text",
				value: verifier.gppExecutable,
				disabled: verifierDisabled,
				onChange: async (value) => {
					await save({ localVerifier: { gppExecutable: value } });
				},
			},
			{
				key: "localVerifier.timeoutMs",
				label: "Local verifier timeout (ms)",
				type: "number",
				value: verifier.timeoutMs,
				min: MIN_LOCAL_VERIFIER_TIMEOUT_MS,
				max: MAX_LOCAL_VERIFIER_TIMEOUT_MS,
				step: 1000,
				disabled: verifierDisabled,
				onChange: async (value) => {
					await save({ localVerifier: { timeoutMs: Number(value) } });
				},
			},
			{
				key: "localVerifier.stdoutCapBytes",
				label: "Stdout cap (bytes)",
				type: "number",
				value: verifier.stdoutCapBytes,
				min: MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
				max: MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
				step: 1024,
				disabled: verifierDisabled,
				onChange: async (value) => {
					await save({ localVerifier: { stdoutCapBytes: Number(value) } });
				},
			},
			{
				key: "localVerifier.stderrCapBytes",
				label: "Stderr cap (bytes)",
				type: "number",
				value: verifier.stderrCapBytes,
				min: MIN_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
				max: MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES,
				step: 1024,
				disabled: verifierDisabled,
				onChange: async (value) => {
					await save({ localVerifier: { stderrCapBytes: Number(value) } });
				},
			},
		);

		return rows;
	}

	function buildRoleFollowRow(role: OlympiadModelRole, follow: boolean): PluginSettingsRow[] {
		const slotName = OLYMPIAD_ROLE_DEFAULT_SLOTS[role];
		const meta = ROLE_META.find((item) => item.role === role);
		return [
			{
				key: `modelOverrides.${role}.follow`,
				label: `Follow ${slotName} slot`,
				description: meta
					? `Automatically use LearnHarness's "${slotName}" host slot for ${meta.title}.`
					: `Follow host "${slotName}" slot.`,
				type: "toggle",
				value: follow,
				onChange: async (nextFollow) => {
					const latest = getSnapshot();
					if (!latest) return;
					if (nextFollow) {
						overrideDraft.delete(role);
						const existingOverride = latest.settings.modelOverrides?.[role] ?? null;
						if (existingOverride !== null) {
							try {
								await save({ modelOverrides: { [role]: null } });
							} catch (cause) {
								renderModelRoles();
								throw cause;
							}
						} else {
							errorEl.textContent = "";
							renderModelRoles();
						}
						return;
					}

					const slotSummary = routingState?.slots[slotName] ?? null;
					const resolved = routingState?.resolved[role];
					if (slotSummary && resolved?.ok) {
						const initialPin: ModelOverridePin = {
							provider: slotSummary.provider,
							id: slotSummary.id,
							...(slotSummary.thinkingLevel !== undefined
								? { thinkingLevel: slotSummary.thinkingLevel }
								: {}),
						};
						try {
							await save({ modelOverrides: { [role]: initialPin } });
						} catch (cause) {
							renderModelRoles();
							throw cause;
						}
					} else {
						overrideDraft.add(role);
						errorEl.textContent = "";
						renderModelRoles();
					}
				},
			},
		];
	}

	function ensureRoleToggleHandles(settings: OlympiadSettings): void {
		for (const role of OLYMPIAD_MODEL_ROLES) {
			const nodes = roleNodes.get(role);
			if (!nodes) continue;
			const pin = settings.modelOverrides?.[role] ?? null;
			const follow = pin === null && !overrideDraft.has(role);
			const rows = buildRoleFollowRow(role, follow);
			if (!nodes.toggleHandle) {
				nodes.toggleHandle = widget(
					ctx.ui.mountSettingsRows(nodes.toggleSlot, { rows }, { signal }),
					signal,
				);
			} else {
				nodes.toggleHandle.update({ rows });
			}
		}
	}

	function formatRoleStatus(
		role: OlympiadModelRole,
		pin: ModelOverridePin | null,
		routing: ModelRoutingStateOutput | null,
	): { text: string; warn: boolean } {
		const slotName = OLYMPIAD_ROLE_DEFAULT_SLOTS[role];
		if (routingRefreshing) {
			if (pin !== null) {
				const thinking = pin.thinkingLevel ? ` · Thinking level: ${pin.thinkingLevel}` : "";
				return {
					text: `Override active: ${pin.provider}/${pin.id}${thinking} · Refreshing status...`,
					warn: false,
				};
			}
			return {
				text: `Refreshing host "${slotName}" slot status...`,
				warn: false,
			};
		}
		const resolved = routing?.resolved[role];
		if (pin !== null) {
			if (resolved && !resolved.ok) {
				return { text: resolved.message, warn: true };
			}
			const thinking = pin.thinkingLevel ? ` · Thinking level: ${pin.thinkingLevel}` : "";
			return {
				text: `Override active: ${pin.provider}/${pin.id}${thinking}`,
				warn: false,
			};
		}
		if (overrideDraft.has(role)) {
			return {
				text: `Choose a model below to save an override for "${role}" (host "${slotName}" slot is not ready).`,
				warn: true,
			};
		}
		if (resolved?.ok) {
			const thinking = resolved.spec.thinkingLevel
				? ` · Thinking level: ${resolved.spec.thinkingLevel}`
				: "";
			return {
				text: `Following host "${slotName}" slot: ${resolved.spec.provider}/${resolved.spec.id}${thinking}`,
				warn: false,
			};
		}
		if (resolved && !resolved.ok) {
			return { text: resolved.message, warn: true };
		}
		return { text: `Following host "${slotName}" slot.`, warn: false };
	}

	function renderModelRoles(): void {
		if (signal.aborted || !currentState) return;
		const settings = currentState.settings;
		ensureRoleToggleHandles(settings);

		if (!routingState) {
			modelRolesContainer.hidden = true;
			for (const role of OLYMPIAD_MODEL_ROLES) {
				disposeRolePickers(role);
			}
			return;
		}

		routingNote.hidden = true;
		routingNote.textContent = "";
		modelRolesContainer.hidden = false;

		const supportsModelPicker = typeof ctx.ui.mountModelPicker === "function";
		const supportsThinkingPicker = typeof ctx.ui.mountThinkingPicker === "function";

		for (const role of OLYMPIAD_MODEL_ROLES) {
			const nodes = roleNodes.get(role);
			if (!nodes) continue;
			const pin = settings.modelOverrides?.[role] ?? null;
			if (pin !== null) {
				overrideDraft.delete(role);
			}
			const showOverrideControls = pin !== null || overrideDraft.has(role);

			const status = formatRoleStatus(role, pin, routingState);
			nodes.statusEl.textContent = status.text;
			nodes.statusEl.className = status.warn ? "os-model-status os-model-status-warn" : "os-model-status";

			if (!showOverrideControls) {
				disposeRolePickers(role);
				continue;
			}

			nodes.pickersContainer.hidden = false;
			const currentModel: PluginModelValue | undefined = pin
				? { provider: pin.provider, id: pin.id }
				: undefined;
			const currentThinking = pin?.thinkingLevel as HostThinkingLevel | undefined;

			const onModelChange = async (nextModel: PluginModelValue): Promise<void> => {
				const latest = getSnapshot();
				const existingPin = latest?.settings.modelOverrides?.[role] ?? null;
				const catalogEntry = routingState?.models.find(
					(entry) => entry.provider === nextModel.provider && entry.id === nextModel.id,
				);
				let preservedThinking: OlympiadThinkingLevel | undefined;
				if (
					existingPin?.thinkingLevel !== undefined &&
					catalogEntry?.supportedLevels.includes(existingPin.thinkingLevel)
				) {
					preservedThinking = existingPin.thinkingLevel;
				}
				const nextPin: ModelOverridePin = {
					provider: nextModel.provider,
					id: nextModel.id,
					...(preservedThinking !== undefined ? { thinkingLevel: preservedThinking } : {}),
				};
				try {
					await save({ modelOverrides: { [role]: nextPin } });
					overrideDraft.delete(role);
				} catch (cause) {
					renderModelRoles();
					throw cause;
				}
			};

			const onThinkingChange = async (nextThinking: HostThinkingLevel): Promise<void> => {
				const latest = getSnapshot();
				const existingPin = latest?.settings.modelOverrides?.[role] ?? null;
				if (!existingPin) {
					const err = new Error(`Select a model for "${role}" before choosing a thinking level.`);
					if (!signal.aborted) errorEl.textContent = err.message;
					renderModelRoles();
					throw err;
				}
				if (!isOlympiadThinkingLevel(nextThinking)) {
					const err = new Error(`Unsupported thinking level "${String(nextThinking)}".`);
					if (!signal.aborted) errorEl.textContent = err.message;
					renderModelRoles();
					throw err;
				}
				try {
					await save({
						modelOverrides: {
							[role]: {
								provider: existingPin.provider,
								id: existingPin.id,
								thinkingLevel: nextThinking,
							},
						},
					});
				} catch (cause) {
					renderModelRoles();
					throw cause;
				}
			};

			if (!nodes.pickerScope) {
				nodes.pickerScope = lifetime(signal);
			}
			const pickerSignal = nodes.pickerScope.signal;

			if (supportsModelPicker) {
				if (!nodes.modelHandle) {
					nodes.modelHandle = widget(
						ctx.ui.mountModelPicker(
							nodes.modelSlot,
							{
								value: currentModel,
								onChange: onModelChange,
							},
							{ signal: pickerSignal },
						),
						pickerSignal,
					);
				} else {
					nodes.modelHandle.update({
						value: currentModel,
						onChange: onModelChange,
					});
				}
			}

			if (supportsThinkingPicker) {
				if (!nodes.thinkingHandle) {
					nodes.thinkingHandle = widget(
						ctx.ui.mountThinkingPicker(
							nodes.thinkingSlot,
							{
								model: currentModel,
								value: currentThinking,
								onChange: onThinkingChange,
								disabled: currentModel === undefined,
							},
							{ signal: pickerSignal },
						),
						pickerSignal,
					);
				} else {
					nodes.thinkingHandle.update({
						model: currentModel,
						value: currentThinking,
						onChange: onThinkingChange,
						disabled: currentModel === undefined,
					});
				}
			}
		}
	}

	function refreshRouting(): void {
		if (signal.aborted) return;
		const seq = ++routingFetchSeq;
		routingAttempted = true;
		routingRefreshing = true;
		if (routingState !== null) {
			renderModelRoles();
		}
		void ctx
			.call<ModelRoutingStateOutput>("get-model-routing")
			.then((result) => {
				if (signal.aborted || seq !== routingFetchSeq) return;
				routingRefreshing = false;
				routingState = result;
				renderModelRoles();
			})
			.catch(() => {
				if (signal.aborted || seq !== routingFetchSeq) return;
				routingRefreshing = false;
				routingState = null;
				routingNote.textContent =
					"Host model catalog is unavailable right now. Olympiad Studio roles follow host slots (strong, cheap, vision) by default.";
				routingNote.hidden = false;
				modelRolesContainer.hidden = true;
				for (const role of OLYMPIAD_MODEL_ROLES) {
					disposeRolePickers(role);
				}
			});
	}

	observe((state, loadError) => {
		if (signal.aborted) return;
		if (loadError !== null || !state) {
			currentState = null;
			hadLoadError = true;
			routingAttempted = false;
			body.hidden = true;
			errorEl.textContent = "";
			recovery.show(loadError ?? "Unable to load Olympiad Studio settings.");
			return;
		}
		currentState = state;
		recovery.hide();
		body.hidden = false;
		if (hadLoadError) {
			hadLoadError = false;
			errorEl.textContent = "";
		}

		const rows = buildSettingsRows(state.settings);
		if (!rowsHandle) {
			rowsHandle = widget(ctx.ui.mountSettingsRows(settingsRowsHost, { rows }, { signal }), signal);
		} else {
			rowsHandle.update({ rows });
		}

		ensureRoleToggleHandles(state.settings);

		const needsRoutingRefresh =
			!routingAttempted || state.revisions.settings !== lastSettingsRevForRouting;
		if (needsRoutingRefresh) {
			lastSettingsRevForRouting = state.revisions.settings;
			refreshRouting();
		} else if (routingState !== null) {
			renderModelRoles();
		}
	}, signal);

	return () => {
		scope.abort();
		for (const role of OLYMPIAD_MODEL_ROLES) {
			disposeRolePickers(role);
		}
		root.remove();
	};
}
