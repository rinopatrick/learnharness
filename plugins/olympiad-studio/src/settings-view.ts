import type {
	PluginFrontendContext,
	PluginSettingsRow,
	PluginSettingsSchema,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	formatTierSoloBudgetError,
	isTrackId,
	isValidSoloMinutesForTier,
	type OlympiadSettings,
	type TierId,
	type TrackId,
} from "./domain.ts";
import type { StateMutationOutput, StudioState } from "./protocol.ts";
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

	root.append(recovery.element, errorEl, body);
	container.append(root);

	let rowsHandle: PluginWidgetHandle<PluginSettingsSchema> | null = null;

	const save = async (patch: {
		defaultTrack?: TrackId;
		tierSoloMinutes?: Partial<Record<TierId, number>>;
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

		return rows;
	}

	observe((state, loadError) => {
		if (signal.aborted) return;
		if (loadError !== null || !state) {
			body.hidden = true;
			errorEl.textContent = "";
			recovery.show(loadError ?? "Unable to load Olympiad Studio settings.");
			return;
		}
		recovery.hide();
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
