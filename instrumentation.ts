/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice.
 *
 * Keep `register()` fast so Next.js `prepare()` does not block first-paint `GET /`.
 * Safety-critical process guards and the data-directory lock run synchronously;
 * heavier subsystems (cached model catalog, plugins, and crash-recovery checks)
 * start immediately after first paint (or after a short fallback timer for
 * headless/API-only launches) while routes still initialize lazily on demand. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		// Node's 250 ms per-address default abandons slow IPv4 connects on DNS64 networks with no IPv6 route.
		(await import("node:net")).setDefaultAutoSelectFamilyAttemptTimeout(2000);
		const { installUnhandledRejectionGuard } = await import("./src/server/process-guards.ts");
		installUnhandledRejectionGuard();
		const { acquireServerDataLock } = await import("./src/server/storage-health.ts");
		acquireServerDataLock();

		const { registerDeferredStartupTrigger } = await import("./src/server/boot.ts");
		let started = false;
		let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

		const runDeferredBootstrap = () => {
			if (started) return;
			started = true;
			if (fallbackTimer) {
				clearTimeout(fallbackTimer);
				fallbackTimer = undefined;
			}
			void (async () => {
				try {
					const fs = await import("node:fs");
					const path = await import("node:path");
					const { PATHS } = await import("./config.ts");
					const catalogFile = path.join(/* turbopackIgnore: true */ PATHS.data, "model-catalog.json");
					if (fs.existsSync(/* turbopackIgnore: true */ catalogFile)) {
						const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
						initializeModelCatalog();
					}
				} catch (error) {
					console.error("[models] Deferred model catalog restore failed:", error);
				}

				try {
					const { initializePlugins } = await import("./src/server/plugins.ts");
					await initializePlugins();
				} catch (error) {
					console.error("[plugins] Initialization failed; plugin management will report the error:", error);
				}

				if (process.env.NODE_ENV !== "test") {
					try {
						const { hasPendingStartupRecovery } = await import("./src/server/startup-recovery-check.ts");
						if (hasPendingStartupRecovery()) {
							await import("./src/server/chat-handler.ts");
							const { recoverJobsAtStartup } = await import("./src/server/jobs.ts");
							recoverJobsAtStartup();
						}
					} catch (error) {
						console.error("[jobs] Startup job recovery failed:", error);
					}
					try {
						const { runScheduledProfileBackupIfDue } = await import("./src/server/profile-backups.ts");
						runScheduledProfileBackupIfDue();
					} catch (error) {
						console.error("[backups] Scheduled profile backup failed:", error);
					}
				}
			})();
		};

		registerDeferredStartupTrigger(runDeferredBootstrap);
		// Headless/API-only fallback: long enough never to interrupt cold first-paint
		// SSR, while still recovering jobs/plugins automatically if `/` is never hit.
		fallbackTimer = setTimeout(runDeferredBootstrap, 15_000);
		fallbackTimer.unref?.();
	}
}
