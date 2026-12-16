/**
 * Lightweight first-paint server surface for root layout and Home SSR.
 * Keeps initial `/` rendering free of heavy runtime modules (`chat-handler`,
 * `plugins`, `pi-ai`, `openai`) that live behind the full `@/src/server` barrel.
 */

export { readSettings as readSettingsRecord } from "../store/settings.ts";
export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";

const DEFERRED_BOOT_KEY = Symbol.for("lh.deferred-startup-trigger");
type DeferredBootGlobal = typeof globalThis & { [DEFERRED_BOOT_KEY]?: () => void };

/** Register the one-shot callback instrumentation arms to kick off deferred
 *  background startup right after the first page render completes. */
export function registerDeferredStartupTrigger(trigger: () => void): void {
	(globalThis as DeferredBootGlobal)[DEFERRED_BOOT_KEY] = trigger;
}

/** Signal that initial Home SSR has finished so deferred background startup
 *  can begin on the next event-loop turn without competing with first paint. */
export function notifyFirstPaintBoot(): void {
	const g = globalThis as DeferredBootGlobal;
	const trigger = g[DEFERRED_BOOT_KEY];
	if (!trigger) return;
	g[DEFERRED_BOOT_KEY] = undefined;
	setImmediate(trigger);
}
