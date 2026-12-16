// The parent owns the temporary profile so Chromium has released its
// Windows file handles by the time cleanup runs.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import electron from "electron";

for (const name of ["desktop", "host"]) {
	const profile = mkdtempSync(join(tmpdir(), "lh-modules-" + name + "-"));
	const env = { ...process.env, LH_MODULE_TEST_PROFILE: profile };
	if (process.argv[2]) env.LH_MODULE_TEST_RESOURCES = resolve(process.argv[2]);
	delete env.ELECTRON_RUN_AS_NODE;
	try {
		const result = spawnSync(electron, [join(import.meta.dirname, name + ".cjs")], {
			env, windowsHide: true, stdio: "inherit", timeout: 120000,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(name + " check failed");
	} finally {
		rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
	}
}
