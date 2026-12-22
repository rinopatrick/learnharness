import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { sanitizePluginSvg } from "../lib/sanitize-plugin-svg.ts";
import { actionsIcon, olympiadStudioIcon, plusIcon } from "../plugins/olympiad-studio/src/icon.ts";
import { buildCorePlugins, readCoreCatalog, validateCorePackages } from "../scripts/build-core-plugins.mjs";
import { createPluginHost, type PluginHostDependencies } from "../src/server/plugin-host.ts";

function fixture(run: (root: string, calls: string[]) => void) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-core-build-"));
	try {
		fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(["one", "two"]));
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.4.1" }));
		for (const id of ["one", "two", "ui-showcase"]) {
			const code = path.join(root, "plugins", id, "dist"); fs.mkdirSync(path.join(code, "assets"), { recursive: true });
			fs.writeFileSync(path.join(code, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js" }));
			fs.writeFileSync(path.join(code, "main.js"), "export const bundled = true;");
			fs.writeFileSync(path.join(code, "assets", "font.woff"), "font"); fs.writeFileSync(path.join(code, "LICENSE"), "license");
		}
		run(root, []);
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("builds only catalog packages deterministically; stages complete distributions, replacing stale extras", () => fixture((root, calls) => {
	fs.mkdirSync(path.join(root, "core-plugins", "stale"), { recursive: true });
	fs.chmodSync(path.join(root, "plugins", "one", "dist"), 0o700);
	fs.chmodSync(path.join(root, "plugins", "one", "dist", "main.js"), 0o600);
	buildCorePlugins(root, { run: (_args: string[], cwd: string) => { calls.push(path.basename(cwd)); } });
	assert.deepEqual(calls, ["one", "two"]);
	const out = path.join(root, "core-plugins"); assert.deepEqual(fs.readdirSync(out), ["one", "two"]);
	assert.equal(fs.readFileSync(path.join(out, "one", "LICENSE"), "utf8"), "license");
	assert.equal(fs.readFileSync(path.join(out, "two", "assets", "font.woff"), "utf8"), "font");
	validateCorePackages(root, out);
	if (process.platform !== "win32") {
		assert.equal(fs.statSync(out).mode & 0o777, 0o755, "mkdtemp's private mode must not ship as app code");
		assert.equal(fs.statSync(path.join(out, "one")).mode & 0o777, 0o755);
		assert.equal(fs.statSync(path.join(out, "one", "main.js")).mode & 0o777, 0o644);
	}
	assert.equal(fs.existsSync(path.join(root, "data")), false);
}));

test("failed builds/validation leave the previous staged tree intact", () => fixture((root) => {
	const out = path.join(root, "core-plugins"); fs.mkdirSync(out); fs.writeFileSync(path.join(out, "previous"), "keep");
	assert.throws(() => buildCorePlugins(root, { run: () => { throw Error("build failed"); } }), /build failed/);
	assert.equal(fs.readFileSync(path.join(out, "previous"), "utf8"), "keep");
	fs.rmSync(path.join(root, "plugins", "two", "dist", "main.js"));
	assert.throws(() => buildCorePlugins(root, { run() {} }), /main\.js/);
	assert.equal(fs.readFileSync(path.join(out, "previous"), "utf8"), "keep");
}));

test("staging rejects data, credentials, source/tooling and symlinks instead of copying them", () => {
	for (const entry of ["data/private.json", "auth.json", ".env", "tests/test.js", "node_modules/x/index.js", "src/main.ts", "linked"]) fixture(root => {
		const code = path.join(root, "plugins", "one", "dist"); const file = path.join(code, entry);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (entry === "linked") fs.symlinkSync(path.join(code, "main.js"), file); else fs.writeFileSync(file, "private");
		assert.throws(() => buildCorePlugins(root, { run() {} }), /Unsafe|Refusing/);
		assert.equal(fs.existsSync(path.join(root, "core-plugins")), false);
	});
});

test("payload validation requires the exact catalog and compatible manifests", () => fixture(root => {
	buildCorePlugins(root, { run() {} }); const out = path.join(root, "core-plugins");
	fs.mkdirSync(path.join(out, "ui-showcase")); assert.throws(() => validateCorePackages(root, out), /catalog/);
	fs.rmSync(path.join(out, "ui-showcase"), { recursive: true });
	fs.rmSync(path.join(out, "one", "manifest.json")); assert.throws(() => validateCorePackages(root, out), /manifest/);
}));

test("Core Session Notes is staged at 0.9.0, not before the app version bump", () => fixture(root => {
	const id = "session-notes";
	assert.ok(readCoreCatalog(path.resolve(import.meta.dirname, "..")).includes(id));
	const manifest = fs.readFileSync(new URL("../plugins/session-notes/manifest.json", import.meta.url), "utf8");
	const { main, backend, styles } = JSON.parse(manifest);
	const code = path.join(root, "plugins", id, "dist");
	fs.mkdirSync(code, { recursive: true });
	fs.writeFileSync(path.join(code, "manifest.json"), manifest);
	for (const entry of [main, backend, styles]) fs.writeFileSync(path.join(code, entry), "fixture asset");
	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify([id]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.8.0" }));
	assert.throws(() => buildCorePlugins(root, { run() {} }), /Requires LearnHarness 0\.9\.0/);
	assert.equal(fs.existsSync(path.join(root, "core-plugins")), false);
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
	buildCorePlugins(root, { run() {} });
	assert.equal(fs.readFileSync(path.join(root, "core-plugins", id, "manifest.json"), "utf8"), manifest);
}));

test("Core Olympiad Studio is staged at 0.9.0, not before the app version bump", () => fixture(root => {
	const id = "olympiad-studio";
	assert.ok(readCoreCatalog(path.resolve(import.meta.dirname, "..")).includes(id));
	const manifest = fs.readFileSync(new URL("../plugins/olympiad-studio/manifest.json", import.meta.url), "utf8");
	const { main, backend, styles } = JSON.parse(manifest);
	const code = path.join(root, "plugins", id, "dist");
	fs.mkdirSync(code, { recursive: true });
	fs.writeFileSync(path.join(code, "manifest.json"), manifest);
	for (const entry of [main, backend, styles]) fs.writeFileSync(path.join(code, entry), "fixture asset");
	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify([id]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.8.0" }));
	assert.throws(() => buildCorePlugins(root, { run() {} }), /Requires LearnHarness 0\.9\.0/);
	assert.equal(fs.existsSync(path.join(root, "core-plugins")), false);
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
	buildCorePlugins(root, { run() {} });
	assert.equal(fs.readFileSync(path.join(root, "core-plugins", id, "manifest.json"), "utf8"), manifest);
}));

test("Core Olympiad Studio builds, stages, boots disabled, isolates data, enforces asset boundaries, and persists across restart", async t => {
	const repoRoot = path.resolve(import.meta.dirname, "..");
	const pluginDir = path.join(repoRoot, "plugins", "olympiad-studio");
	const built = spawnSync(process.execPath, [path.join(pluginDir, "scripts", "build.mjs")], {
		cwd: pluginDir,
		encoding: "utf8",
	});
	assert.equal(built.status, 0, String(built.stderr));

	for (const svg of [olympiadStudioIcon, plusIcon, actionsIcon]) {
		const clean = sanitizePluginSvg(svg);
		assert.ok(clean?.startsWith("<svg"), "Olympiad Studio SVG icons must pass host sanitization");
	}

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-olympiad-core-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(["olympiad-studio"]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
	fs.cpSync(path.join(pluginDir, "dist"), path.join(root, "plugins", "olympiad-studio", "dist"), { recursive: true });
	buildCorePlugins(root, { run() {} });
	const staged = path.join(root, "core-plugins");
	validateCorePackages(root, staged);

	const graph = Object.freeze({
		nodes: [
			{
				id: "n_vieta",
				name: "Vieta's Formulas",
				statement: "Vieta formula relates polynomial roots to coefficients.",
				aliases: [],
				createdAt: "2026-12-22T00:00:00.000Z",
				provenance: [{ chatId: "chat-1", messageId: "m1" }],
			},
		],
		propositions: [
			{
				id: "n_vieta",
				name: "Vieta's Formulas",
				statement: "Vieta formula relates polynomial roots to coefficients.",
				aliases: [],
				createdAt: "2026-12-22T00:00:00.000Z",
				provenance: [{ chatId: "chat-1", messageId: "m1" }],
			},
		],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [
			{
				id: "arg_1",
				premises: ["n_vieta"],
				conclusion: "n_vieta",
				provenance: [{ chatId: "chat-1", messageId: "m1" }],
				createdAt: "2026-12-22T00:00:00.000Z",
			},
		],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	});

	const coreDataDir = path.join(root, "data", "core-plugin-data");
	const deps: PluginHostDependencies = {
		directory: path.join(root, "data", "plugins"),
		core: { directory: staged, dataDirectory: coreDataDir, ids: ["olympiad-studio"] },
		appVersion: "0.9.0",
		createServices() {
			return {
				learning: {
					directory: path.join(root, "data"),
					listSessions: () => [],
					getSession: () => null,
					graph: () => graph,
					readGraphFile() {
						throw new Error("readGraphFile not expected");
					},
				},
				inference: {
					catalog() { throw new Error("model inference forbidden"); },
					stream() { throw new Error("model inference forbidden"); },
					complete() { throw new Error("model inference forbidden"); },
				},
				agents: { dispose() {} },
				workers: { dispose() {} },
				createBackgroundTool() { throw new Error("background tools forbidden"); },
			} as unknown as ReturnType<PluginHostDependencies["createServices"]>;
		},
	};

	const host = createPluginHost(deps);
	t.after(() => host.dispose());
	await host.initialize();
	const disabledInfo = host.list().find(p => p.id === "olympiad-studio");
	assert.deepEqual(
		disabledInfo && [disabledInfo.origin, disabledInfo.enabled, disabledInfo.status],
		["core", false, "disabled"],
	);
	assert.equal(fs.existsSync(coreDataDir), false, "disabled Core plugin must not create data directory");

	await host.setEnabled("olympiad-studio", true);
	assert.equal(host.list().find(p => p.id === "olympiad-studio")?.status, "active");
	const pluginDataDir = path.join(coreDataDir, "olympiad-studio");
	assert.deepEqual(
		fs.readdirSync(pluginDataDir).sort(),
		["attempts.json", "settings.json", "syllabus.json", "tasks.json"],
	);
	assert.equal(fs.existsSync(path.join(staged, "olympiad-studio", "data")), false);
	assert.throws(() => host.asset("olympiad-studio", ["backend.cjs"]));
	assert.throws(() => host.asset("olympiad-studio", ["data", "syllabus.json"]));
	assert.match(Buffer.from(host.asset("olympiad-studio", ["main.js"]).bytes).toString(), /olympiad-studio|Olympiad Studio/);
	assert.match(Buffer.from(host.asset("olympiad-studio", ["styles.css"]).bytes).toString(), /\.os-root/);

	const state = await host.call("olympiad-studio", "get-state") as {
		tracks: Array<{ id: string }>;
		tiers: Array<{ id: string }>;
		coverage: { IMO: Record<string, { directPropositionCount: number; directChainCount: number }> };
		revisions: { syllabus: number };
	};
	assert.deepEqual(state.tracks.map(track => track.id), ["IMO", "IPhO", "IOI", "IAIO"]);
	assert.deepEqual(state.tiers.map(tier => tier.id), ["T1", "T2", "T3", "T4", "T5"]);
	assert.equal(state.coverage.IMO["imo-alg-poly"]?.directPropositionCount, 1);
	assert.equal(state.coverage.IMO["imo-alg-poly"]?.directChainCount, 1);

	const added = await host.call("olympiad-studio", "add-node", {
		trackId: "IMO",
		parentId: null,
		title: "Persisted Through Host",
		tier: "T3",
		expectedRevision: state.revisions.syllabus,
	}) as { nodeId: string };
	assert.ok(added.nodeId.startsWith("node_"));

	await host.dispose();
	const restarted = createPluginHost(deps);
	t.after(() => restarted.dispose());
	await restarted.initialize();
	assert.equal(restarted.list().find(p => p.id === "olympiad-studio")?.status, "active");
	const reloaded = await restarted.call("olympiad-studio", "get-state") as {
		syllabi: { IMO: Array<{ id: string; title: string }> };
	};
	assert.ok(reloaded.syllabi.IMO.some(node => node.id === added.nodeId && node.title === "Persisted Through Host"));

	await restarted.setEnabled("olympiad-studio", false);
	await assert.rejects(() => restarted.call("olympiad-studio", "get-state"));
	assert.equal(fs.existsSync(path.join(pluginDataDir, "syllabus.json")), true, "disabling must preserve saved data");
});

test("all supported development/build entry points stage core packages", () => {
	const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.equal(pkg.scripts["plugins:build-core"], "node scripts/build-core-plugins.mjs");
	assert.equal(pkg.scripts["plugins:build-authoring"], "node scripts/build-plugin-authoring.mjs");
	for (const command of ["dev", "build"]) assert.match(pkg.scripts[command], /npm run plugins:build-core && npm run plugins:build-authoring && next /);
	assert.equal(pkg.scripts["desktop:dev"], "node scripts/desktop-dev.mjs");
	const desktopDevSource = fs.readFileSync(new URL("../scripts/desktop-dev.mjs", import.meta.url), "utf8");
	assert.match(desktopDevSource, /"npm run dev"/);
	assert.match(pkg.scripts["desktop:dist"], /npm run build/);
});
