import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import type { AssistantMessage, JsonObject, TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { sanitizePluginSvg } from "../lib/sanitize-plugin-svg.ts";
import type { IphoAttemptCritiqueRecord } from "../plugins/olympiad-studio/src/critique.ts";
import {
	actionsIcon,
	checkIcon,
	hintIcon,
	lockIcon,
	olympiadStudioIcon,
	pauseIcon,
	penIcon,
	playIcon,
	plusIcon,
	uploadIcon,
} from "../plugins/olympiad-studio/src/icon.ts";
import { buildCorePlugins, readCoreCatalog, validateCorePackages } from "../scripts/build-core-plugins.mjs";
import type { PiEngine } from "../src/agent/models.ts";
import { createPluginAgentService } from "../src/agent/plugin-agents.ts";
import type { ModelCatalogResponse } from "../src/core/contracts/models.ts";
import { createPluginHost, type PluginHostDependencies } from "../src/server/plugin-host.ts";
import { createPluginInference, type PluginInferenceDeps } from "../src/server/plugin-inference.ts";
import { createPluginAgentRecordStore } from "../src/store/plugin-agent-records.ts";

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

for (const id of ["session-notes", "olympiad-studio"] as const) {
	test(`Core ${id} is staged at 0.9.0, not before the app version bump`, () => fixture(root => {
		assert.ok(readCoreCatalog(path.resolve(import.meta.dirname, "..")).includes(id));
		const manifest = fs.readFileSync(new URL(`../plugins/${id}/manifest.json`, import.meta.url), "utf8");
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
}

test("Core Olympiad Studio builds, stages, boots disabled, isolates data, enforces asset boundaries, and persists across restart", async t => {
	const repoRoot = path.resolve(import.meta.dirname, "..");
	const pluginDir = path.join(repoRoot, "plugins", "olympiad-studio");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-olympiad-core-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const tempDist = path.join(root, "plugins", "olympiad-studio", "dist");
	const built = spawnSync(process.execPath, [path.join(pluginDir, "scripts", "build.mjs"), tempDist], {
		cwd: pluginDir,
		encoding: "utf8",
	});
	assert.equal(built.status, 0, String(built.stderr));

	for (const svg of [
		olympiadStudioIcon,
		plusIcon,
		actionsIcon,
		lockIcon,
		uploadIcon,
		playIcon,
		pauseIcon,
		penIcon,
		checkIcon,
		hintIcon,
	]) {
		const clean = sanitizePluginSvg(svg);
		assert.ok(clean?.startsWith("<svg"), "Olympiad Studio SVG icons must pass host sanitization");
	}

	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(["olympiad-studio"]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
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
				workers: { register: () => () => {}, list: () => [], dispose() {} },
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

test("Core Olympiad Studio runs Search Coach end-to-end on real host createPluginAgentService + createPluginInference with native image blocks, maxTurns toolUse fail-closed handling, and zero core Practice contributions", async t => {
	const repoRoot = path.resolve(import.meta.dirname, "..");
	const pluginDir = path.join(repoRoot, "plugins", "olympiad-studio");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-olympiad-real-agent-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));

	const tempDist = path.join(root, "plugins", "olympiad-studio", "dist");
	const built = spawnSync(process.execPath, [path.join(pluginDir, "scripts", "build.mjs"), tempDist], {
		cwd: pluginDir,
		encoding: "utf8",
	});
	assert.equal(built.status, 0, String(built.stderr));

	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(["olympiad-studio"]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
	buildCorePlugins(root, { run() {} });
	const staged = path.join(root, "core-plugins");
	validateCorePackages(root, staged);

	const PNG_RAW =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
	const JPEG_RAW = "/9j/4AAQSkZJ";
	const SECRET_SOLUTION = "HOST_REAL_LOOP_SECRET_REFERENCE_991188";

	const catalog: ModelCatalogResponse = {
		models: [
			{
				id: "claude-opus-4-6",
				name: "Claude Opus 4.6",
				provider: "anthropic",
				reasoning: true,
				input: ["text", "image"],
				supportedLevels: ["off", "low", "medium", "high"],
				cost: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
				contextWindow: 200_000,
				maxTokens: 16_384,
			},
		],
		defaults: { model: { provider: "anthropic", id: "claude-opus-4-6" }, thinkingLevel: "high" },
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
			cheap: null,
			vision: null,
		},
		providers: [{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", keyPresent: true }],
	};

	const usage = {
		input: 10,
		output: 5,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 15,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const makeMessage = (
		content: AssistantMessage["content"],
		stopReason: AssistantMessage["stopReason"] = "stop",
	): AssistantMessage => ({
		role: "assistant",
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-opus-4-6",
		content,
		usage,
		stopReason,
		timestamp: Date.now(),
	});
	const makeToolCall = (id: string, name: string, args: JsonObject) => ({
		type: "toolCall" as const,
		id,
		name,
		arguments: args,
	});

	type ScriptFn = (context: TranscriptContext) => AssistantMessage;
	const scripts: ScriptFn[] = [];
	const seenContexts: TranscriptContext[] = [];

	const fakeInferenceDeps: PluginInferenceDeps = {
		catalog: () => structuredClone(catalog),
		providerKeyPresent: (provider) => provider === "anthropic",
		engineForSpec: (spec): PiEngine => ({
			model: {
				api: "anthropic-messages",
				provider: spec.provider,
				id: spec.id,
				name: "Claude Opus 4.6",
				baseUrl: "https://offline.test",
				reasoning: true,
				input: ["text", "image"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 200_000,
				maxTokens: 16_384,
			},
			level: spec.thinkingLevel ?? "off",
			streamFn: (_model, context) => {
				seenContexts.push(structuredClone(context));
				const stream = new AssistantMessageEventStream();
				const nextScript = scripts.shift();
				assert.ok(nextScript, "Unexpected inference call in real host test");
				void Promise.resolve().then(() => {
					const message = nextScript(context);
					stream.push({ type: "start", partial: message });
					if (message.stopReason === "error" || message.stopReason === "aborted") {
						stream.push({ type: "error", reason: message.stopReason, error: message });
					} else {
						stream.push({
							type: "done",
							reason: message.stopReason as "stop" | "length" | "toolUse" | "deferred",
							message,
						});
					}
					stream.end();
				});
				return stream;
			},
		}),
	};

	const emptyGraph = Object.freeze({
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	});

	const coreDataDir = path.join(root, "data", "core-plugin-data");
	const host = createPluginHost({
		directory: path.join(root, "data", "plugins"),
		core: { directory: staged, dataDirectory: coreDataDir, ids: ["olympiad-studio"] },
		appVersion: "0.9.0",
		createServices({ dataDirectory, signal }) {
			const inference = createPluginInference({ signal, dataDirectory }, fakeInferenceDeps);
			const agents = createPluginAgentService({
				store: createPluginAgentRecordStore(path.join(dataDirectory, "agents")),
				engineFor: inference.engineFor,
				onUsage: inference.onUsage,
				signal,
			});
			return {
				learning: {
					directory: path.join(root, "data"),
					listSessions: () => [],
					getSession: () => null,
					graph: () => emptyGraph,
					readGraphFile() {
						throw new Error("readGraphFile not expected");
					},
				},
				inference: inference.inference,
				agents,
				workers: { register: () => () => {}, list: () => [], dispose: async () => {} } as never,
				createBackgroundTool() {
					throw new Error("background tools forbidden");
				},
			};
		},
	});
	t.after(() => host.dispose());

	await host.initialize();
	await host.setEnabled("olympiad-studio", true);

	for (const agentKind of ["practice", "teacher", "prober"] as const) {
		const contrib = host.agentContributions({ chatId: "core-isolation-check", agent: agentKind }, []);
		assert.deepEqual(contrib.instructions, [], `Olympiad Studio must not inject ${agentKind} instructions`);
		assert.deepEqual(contrib.tools, [], `Olympiad Studio must not inject ${agentKind} tools`);
		assert.equal(contrib.problemTypes?.length ?? 0, 0);
		assert.equal(contrib.questionTypes?.length ?? 0, 0);
	}

	const s0 = (await host.call("olympiad-studio", "get-state")) as {
		revisions: { tasks: number; attempts: number };
	};
	const created = (await host.call("olympiad-studio", "create-task", {
		trackId: "IPhO",
		tier: "T4",
		title: "Real Host Prism Optics",
		statement: "Analyze the ray passing through the prism.",
		subparts: [
			{ id: "entry", label: "A.1", prompt: "Find the entry angle.", maxPoints: 2 },
			{ id: "exit", label: "A.2", prompt: "Find the exit angle.", maxPoints: 3 },
		],
		diagrams: [
			{
				id: "diag-host-1",
				src: `data:image/png;base64,${PNG_RAW}`,
				mimeType: "image/png",
				caption: "Prism cross-section",
			},
		],
		sourceKind: "curated_external",
		originFormat: "markdown",
		soloMinutes: 90,
		spoilerVault: { referenceSolution: SECRET_SOLUTION },
		expectedRevision: s0.revisions.tasks,
	})) as { task: { id: string }; state: { revisions: { attempts: number } } };

	const started = (await host.call("olympiad-studio", "start-attempt", {
		taskId: created.task.id,
		expectedRevision: created.state.revisions.attempts,
	})) as { attempt: { id: string }; state: { revisions: { attempts: number } } };
	const attemptId = started.attempt.id;
	let rev = started.state.revisions.attempts;

	const photo = (await host.call("olympiad-studio", "add-attempt-attachment", {
		attemptId,
		kind: "photo",
		src: `data:image/jpeg;base64,${JPEG_RAW}`,
		mimeType: "image/jpeg",
		caption: "Handwritten Snell derivation",
		expectedRevision: rev,
	})) as { attachment: { id: string }; state: { revisions: { attempts: number } } };
	rev = photo.state.revisions.attempts;

	await assert.rejects(
		() => host.call("olympiad-studio", "request-staged-hint", { attemptId, expectedRevision: rev }),
		/Log at least one observation/i,
	);
	assert.equal(seenContexts.length, 0, "Friction gate must reject before calling real host agent loop");

	const obs1 = (await host.call("olympiad-studio", "add-attempt-observation", {
		attemptId,
		kind: "observation",
		text: "Wrote Snell's law at both faces in my attached photo.",
		expectedRevision: rev,
	})) as { state: { revisions: { attempts: number } } };
	rev = obs1.state.revisions.attempts;

	scripts.push(
		() =>
			makeMessage(
				[
					makeToolCall("tc_grounding", "read_task_grounding", { attemptId }),
					makeToolCall("tc_work", "read_learner_work", { attemptId }),
					makeToolCall("tc_vis", "inspect_visual_attachments", { attemptId }),
				],
				"toolUse",
			),
		(context) => {
			const toolResults = context.messages.filter((m) => m.role === "toolResult");
			assert.equal(toolResults.length, 3, "Real agent loop must execute all 3 server tools");
			const groundingResult = toolResults.find((m) => m.toolName === "read_task_grounding");
			assert.ok(
				groundingResult && JSON.stringify(groundingResult.content).includes(SECRET_SOLUTION),
				"read_task_grounding must supply confidential vault inside server tool result",
			);
			const visResult = toolResults.find((m) => m.toolName === "inspect_visual_attachments");
			assert.ok(visResult);
			const imageBlocks = visResult.content.filter((b) => b.type === "image");
			assert.equal(imageBlocks.length, 2, "inspect_visual_attachments must return both native image blocks");
			assert.deepEqual(imageBlocks[0], { type: "image", data: PNG_RAW, mimeType: "image/png" });
			assert.deepEqual(imageBlocks[1], { type: "image", data: JPEG_RAW, mimeType: "image/jpeg" });
			return makeMessage([
				{
					type: "text",
					text: "Notice how the internal refraction angles relate to the apex angle in your diagram.",
				},
			]);
		},
	);

	const h1 = (await host.call("olympiad-studio", "request-staged-hint", {
		attemptId,
		expectedRevision: rev,
	})) as {
		hint: {
			rung: string;
			text: string;
			visionMode: string;
			inspectedAttachmentIds: string[];
		};
		task: { spoilerLock: { state: string }; solutionViewedAt: string | null };
		state: { revisions: { attempts: number } };
	};
	rev = h1.state.revisions.attempts;

	assert.equal(h1.hint.rung, "H1");
	assert.equal(h1.hint.visionMode, "native_tool_images");
	assert.deepEqual(h1.hint.inspectedAttachmentIds, ["diag-host-1", photo.attachment.id]);
	assert.equal(h1.task.spoilerLock.state, "locked");
	assert.equal(h1.task.solutionViewedAt, null);
	assert.equal(JSON.stringify(h1).includes(SECRET_SOLUTION), false);

	const agentFiles = fs.readdirSync(path.join(coreDataDir, "olympiad-studio", "agents"));
	assert.ok(agentFiles.length >= 1, "Real PluginAgentRecordStore must persist Search Coach session on disk");

	const obs2 = (await host.call("olympiad-studio", "add-attempt-observation", {
		attemptId,
		kind: "hypothesis",
		text: "Testing symmetry at minimum deviation.",
		expectedRevision: rev,
	})) as { state: { revisions: { attempts: number } } };
	rev = obs2.state.revisions.attempts;

	for (let turn = 0; turn < 6; turn++) {
		scripts.push(() =>
			makeMessage(
				[
					{ type: "text", text: `Narration on toolUse turn ${turn + 1} that must never be committed.` },
					makeToolCall(`tc_loop_${turn}`, "read_learner_work", { attemptId }),
				],
				"toolUse",
			),
		);
	}

	await assert.rejects(
		() => host.call("olympiad-studio", "request-staged-hint", { attemptId, expectedRevision: rev }),
		/without producing a text response/i,
	);
	assert.equal(scripts.length, 0, "Real host loop must run all 6 maxTurns then stop after toolResult");

	const afterFailedH2 = (await host.call("olympiad-studio", "get-attempt", { attemptId })) as {
		attempt: { hints: Array<{ rung: string }> };
	};
	assert.equal(afterFailedH2.attempt.hints.length, 1, "maxTurns toolUse narration must fail closed without committing H2");

	scripts.push(
		() => makeMessage([
			makeToolCall("grade_grounding", "read_task_grounding", { attemptId }),
			makeToolCall("grade_work", "read_learner_work", { attemptId }),
			makeToolCall("grade_photos", "inspect_visual_attachments", { attemptId }),
		], "toolUse"),
		() => makeMessage([{ type: "text", text: JSON.stringify({
			summary: "The second step follows from the first despite a sign slip.",
			subpartScores: [
				{ subpartId: "entry", awardedPoints: 1, status: "partial", feedback: "Check the sign of the angle." },
				{
					subpartId: "exit", awardedPoints: 3, status: "ecf_credited", feedback: "Correct use of Snell's law.",
					ecf: {
						applied: true, sourceSubpartId: "entry", earlierSlip: "Reversed the sign of the entry angle.",
						downstreamCreditPoints: 3, rationale: "The ray tracing is consistent with that angle.",
					},
				},
			],
			suggestedErrorTags: ["algebra_dimensional_slip"],
		}) }]),
	);
	const graded = await host.call("olympiad-studio", "submit-attempt-critique", {
		attemptId, expectedRevision: rev,
		scratchpad: "I traced the ray with a signed angle.",
		subpartAnswers: [{ subpartId: "entry", finalAnswer: "-15 degrees" }],
	}) as {
		critique: IphoAttemptCritiqueRecord;
		attempt: { stage: string };
		task: { spoilerLock: { state: string } };
		state: { revisions: { attempts: number; reattempts: number } };
	};
	const gradingMessages = seenContexts.at(-1)!.messages;
	assert.doesNotMatch(JSON.stringify(gradingMessages), /Narration on toolUse turn/);
	const results = gradingMessages.filter(m => m.role === "toolResult");
	const work = results.find(m => m.toolName === "read_learner_work");
	assert.match(JSON.stringify(work?.content), /signed angle/);
	assert.match(JSON.stringify(work?.content), /-15 degrees/);
	const reference = results.find(m => m.toolName === "read_task_grounding");
	assert.ok(JSON.stringify(reference?.content).includes(SECRET_SOLUTION));
	const images = results.find(m => m.toolName === "inspect_visual_attachments");
	assert.deepEqual(images?.content.filter(b => b.type === "image").map(b => b.data), [PNG_RAW, JPEG_RAW]);
	assert.equal(graded.task.spoilerLock.state, "locked");
	assert.equal(JSON.stringify(graded).includes(SECRET_SOLUTION), false);
	assert.equal(graded.attempt.stage, "postmortem");
	assert.equal(graded.critique.totalScore, 4);
	assert.equal(graded.critique.maxScore, 5);
	assert.equal(graded.critique.subpartScores[1]?.ecf?.sourceSubpartId, "entry");
	assert.equal(graded.critique.ecfCreditTotal, 3);
	assert.ok(graded.critique.uncertaintyNotices.some(n => n.code === "local_verifier_disabled"));

	const callsAfterGrading = seenContexts.length;
	const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
	await host.call("olympiad-studio", "save-attempt-postmortem", {
		attemptId, expectedAttemptsRevision: graded.state.revisions.attempts,
		expectedReattemptsRevision: graded.state.revisions.reattempts,
		errorTags: ["algebra_dimensional_slip"], finalize: true, scheduleReattempt: { dueDate },
	});
	await host.setEnabled("olympiad-studio", false);
	await host.setEnabled("olympiad-studio", true);
	const restored = await host.call("olympiad-studio", "get-state") as {
		attempts: { stage: string; critique: IphoAttemptCritiqueRecord; postmortem: { errorTags: string[] } }[];
		reattempts: { sourceAttemptId: string; dueDate: string }[];
	};
	assert.equal(restored.attempts[0]?.stage, "completed");
	assert.deepEqual(restored.attempts[0]?.critique, graded.critique);
	assert.deepEqual(restored.attempts[0]?.postmortem.errorTags, ["algebra_dimensional_slip"]);
	assert.equal(restored.reattempts[0]?.sourceAttemptId, attemptId);
	assert.equal(restored.reattempts[0]?.dueDate, dueDate);
	assert.equal(seenContexts.length, callsAfterGrading);
	assert.equal(JSON.stringify(restored).includes(SECRET_SOLUTION), false);
});
