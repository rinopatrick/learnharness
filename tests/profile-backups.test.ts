import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-profile-backups-"));
process.env.LH_DATA_DIR = scratch;
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const {
	backupsDirectoryFor,
	createProfileBackup,
	deleteProfileBackup,
	listProfileBackups,
	maybeCreateScheduledProfileBackup,
	ProfileBackupError,
} = await import("../src/store/profile-backups.ts");
const {
	profileBackupDeleteResponse,
	profileBackupsGetResponse,
	profileBackupsPostResponse,
} = await import("../src/server/profile-backups.ts");
const { createPluginAgentRecordStore } = await import("../src/store/plugin-agent-records.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { createPluginHost } = await import("../src/server/plugin-host.ts");
const { getStorageHealthSnapshot, resetStorageHealthForTests } = await import("../src/store/storage-safety.ts");

function write(root: string, rel: string, content: string) {
	const full = path.join(root, ...rel.split("/"));
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, content, "utf8");
	return full;
}

function sha256(bytes: Buffer | string) {
	return createHash("sha256").update(bytes).digest("hex");
}

function freshDir(t: { after(fn: () => void): void }) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-backup-case-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

beforeEach(() => {
	resetStorageHealthForTests();
});

describe("host profile snapshot backups", () => {
	it("snapshots core and plugin data with SHA-256 verification while excluding secrets, plugin code, temp files, and symlinks", (t) => {
		const dir = freshDir(t);
		// Included core data
		write(dir, "settings.json", JSON.stringify({ version: 1 }));
		write(dir, "plugins-state.json", JSON.stringify({ version: 1, enabled: { flashcards: true } }));
		write(dir, "chats/chat_1.json", JSON.stringify({ id: "chat_1", messages: [] }));
		write(dir, "graph/nodes.jsonl", '{"id":"n1"}\n');
		// Included Core & Community plugin data
		write(dir, "core-plugin-data/flashcards/flashcards.json", '{"version":1,"decks":[]}');
		write(dir, "core-plugin-data/interactive-learning/double-slit.json", '{"version":1,"revision":1}');
		write(dir, "core-plugin-data/olympiad-studio/attempts.json", '{"version":1,"revision":1}');
		write(dir, "core-plugin-data/session-notes/chat_1.md", "# My notes");
		write(dir, "plugins/community-x/data/state.json", '{"saved":true}');

		// Strictly excluded secrets, code, runtime artifacts, and symlinks
		write(dir, "auth.json", '{"OPENAI_API_KEY":"sk-secret"}');
		write(dir, "auth.json.bak", '{"OPENAI_API_KEY":"sk-secret"}');
		write(dir, "chatgpt-credentials.json", '{"accessToken":"tok"}');
		write(dir, "github-copilot-credentials.json", '{"token":"tok"}');
		write(dir, "xai-credentials.json", '{"token":"tok"}');
		write(dir, ".env", "SECRET=1");
		write(dir, ".env.local", "SECRET=2");
		write(dir, ".lock", '{"pid":99999}');
		write(dir, "debug/trace.jsonl", "debug");
		write(dir, "settings.json.tmp", "partial");
		write(dir, "core-plugin-data/listening/credentials.json", '{"apiKey":"secret"}');
		write(dir, "core-plugin-data/listening/.credentials.json-11111111-2222-4333-8444-555555555555.tmp", '{"apiKey":"secret"}');
		write(dir, "core-plugin-data/coding-questions/runs/run_1/main.py", "print(1)");
		write(dir, "core-plugin-data/olympiad-studio/local-verifier-runs/verify-x/solution.cpp", "int main() {}");
		write(dir, "core-plugin-data/olympiad-studio/local-verifier-runs/verify-x/solution.exe", "temporary binary");
		write(dir, "plugins/community-x/data/credentials.json", '{"token":"secret"}');
		write(dir, "plugins/community-x/dist/backend.cjs", "exports.activate = () => {}");
		write(dir, "plugins/.catalog-stage-abc/manifest.json", "{}");

		const outside = freshDir(t);
		const outsideFile = write(outside, "escape.txt", "outside secret");
		try {
			fs.symlinkSync(outsideFile, path.join(dir, "chats", "linked.json"));
			fs.symlinkSync(outside, path.join(dir, "core-plugin-data", "linked-plugin"));
		} catch {
			// Symlink creation may require elevation on some Windows environments; skip only symlink setup if EPERM.
		}

		const summary = createProfileBackup({ dataDir: dir, trigger: "manual", appVersion: "0.9.0" });
		assert.equal(summary.trigger, "manual");
		assert.equal(summary.appVersion, "0.9.0");
		assert.equal(summary.includesPluginData, true);
		assert.equal(summary.verified, true);
		assert.equal(summary.fileCount, 9);

		const snapDir = path.join(backupsDirectoryFor(dir), summary.id);
		const manifest = JSON.parse(fs.readFileSync(path.join(snapDir, "manifest.json"), "utf8"));
		const paths = manifest.files.map((f: { path: string }) => f.path).sort();
		assert.deepEqual(paths, [
			"chats/chat_1.json",
			"core-plugin-data/flashcards/flashcards.json",
			"core-plugin-data/interactive-learning/double-slit.json",
			"core-plugin-data/olympiad-studio/attempts.json",
			"core-plugin-data/session-notes/chat_1.md",
			"graph/nodes.jsonl",
			"plugins-state.json",
			"plugins/community-x/data/state.json",
			"settings.json",
		]);
		for (const entry of manifest.files) {
			const backedUp = fs.readFileSync(path.join(snapDir, "files", ...entry.path.split("/")));
			assert.equal(sha256(backedUp), entry.sha256);
			assert.equal(backedUp.byteLength, entry.size);
		}

		// Tampering with a snapshot file flags verified=false on list
		const tampered = path.join(snapDir, "files", "settings.json");
		fs.writeFileSync(tampered, "tampered-different-length-bytes", "utf8");
		const listed = listProfileBackups(dir);
		assert.equal(listed.backups.length, 1);
		assert.equal(listed.backups[0]!.verified, false);
	});

	it("prunes oldest snapshots beyond retention limit (5) and honors 24h auto cadence", (t) => {
		const dir = freshDir(t);
		// Empty profile never creates an automatic snapshot
		assert.equal(maybeCreateScheduledProfileBackup({ dataDir: dir, force: true }), null);

		write(dir, "settings.json", '{"version":1}');
		const t0 = new Date("2026-12-01T00:00:00.000Z");
		// Skipped under NODE_ENV=test unless forced
		const prevNodeEnv = process.env.NODE_ENV;
		(process.env as Record<string, string | undefined>).NODE_ENV = "test";
		try {
			assert.equal(maybeCreateScheduledProfileBackup({ dataDir: dir, now: t0 }), null);
		} finally {
			(process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
		}

		const auto1 = maybeCreateScheduledProfileBackup({ dataDir: dir, force: true, now: t0, appVersion: "0.9.0" });
		assert.ok(auto1);
		assert.equal(auto1.trigger, "auto");
		// Within 24h: skipped
		const plus12h = new Date(t0.getTime() + 12 * 60 * 60 * 1000);
		assert.equal(maybeCreateScheduledProfileBackup({ dataDir: dir, force: true, now: plus12h }), null);
		// After 24h: creates another auto backup
		const plus25h = new Date(t0.getTime() + 25 * 60 * 60 * 1000);
		const auto2 = maybeCreateScheduledProfileBackup({ dataDir: dir, force: true, now: plus25h });
		assert.ok(auto2);

		// Create 5 more manual snapshots -> total 7 created, strictly 5 newest retained
		const ids = [auto1.id, auto2.id];
		for (let i = 1; i <= 5; i++) {
			const snap = createProfileBackup({
				dataDir: dir,
				trigger: "manual",
				now: new Date(plus25h.getTime() + i * 60_000),
			});
			ids.push(snap.id);
		}
		const listed = listProfileBackups(dir);
		assert.equal(listed.backups.length, 5);
		assert.deepEqual(listed.backups.map((b) => b.id), ids.slice(-5).reverse());
	});

	it("validates delete IDs strictly and serves HTTP endpoints with no-store headers", async () => {
		write(scratch, "settings.json", '{"version":1}');
		write(scratch, "core-plugin-data/flashcards/flashcards.json", '{"version":1}');

		const postRes = profileBackupsPostResponse();
		assert.equal(postRes.status, 201);
		assert.equal(postRes.headers.get("cache-control"), "no-store");
		const created = await postRes.json() as { backup: { id: string; includesPluginData: boolean }; backups: { id: string }[] };
		assert.equal(created.backup.includesPluginData, true);
		assert.equal(created.backups.length, 1);

		const getRes = profileBackupsGetResponse();
		assert.equal(getRes.status, 200);
		assert.equal(getRes.headers.get("cache-control"), "no-store");
		const snap = await getRes.json() as { backups: { id: string }[] };
		assert.equal(snap.backups[0]!.id, created.backup.id);

		// Invalid / traversal IDs rejected with 400
		for (const bad of ["../chats", "backup-bad", "", "settings.json"]) {
			assert.throws(() => deleteProfileBackup(bad, scratch), (e: unknown) => e instanceof ProfileBackupError && e.status === 400);
			assert.equal(profileBackupDeleteResponse(bad).status, 400);
		}
		// Valid shape but missing returns 404
		assert.equal(profileBackupDeleteResponse("backup-2026-01-01T00-00-00-000Z-deadbeef").status, 404);

		const delRes = profileBackupDeleteResponse(created.backup.id);
		assert.equal(delRes.status, 200);
		const afterDel = await delRes.json() as { backups: { id: string }[] };
		assert.equal(afterDel.backups.length, 0);
	});
});

describe("ADR 0001 plugin store rolling backups, quarantine, and health incidents", () => {
	it("recovers corrupt plugin agent records from rolling .bak and refuses future schema downgrade", (t) => {
		const dir = freshDir(t);
		const store = createPluginAgentRecordStore(dir);
		const base = {
			version: 1 as const,
			id: "agent_1",
			definitionId: "def_1",
			status: "idle" as const,
			messages: [{ role: "user" as const, content: "hello", timestamp: 1 }],
			pending: [],
			acceptedInputs: ["in_1"],
			createdAt: "2026-12-16T00:00:00.000Z",
			updatedAt: "2026-12-16T00:00:00.000Z",
		};
		store.save(base);
		assert.equal(fs.existsSync(path.join(dir, "agent_1.json.bak")), false);
		store.save({ ...base, acceptedInputs: ["in_1", "in_2"], updatedAt: "2026-12-16T00:01:00.000Z" });
		assert.equal(fs.existsSync(path.join(dir, "agent_1.json.bak")), true);

		// Corrupt primary -> recovers v1 snapshot from .bak and logs StorageHealthBanner incident
		fs.writeFileSync(path.join(dir, "agent_1.json"), "{broken", "utf8");
		const recovered = store.get("agent_1");
		assert.deepEqual(recovered?.acceptedInputs, ["in_1"]);
		assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("agent_1.json.corrupt-")));
		assert.ok(getStorageHealthSnapshot().incidents.some((i) => i.store === "plugin-agents" && i.kind === "restored_from_backup"));

		// Future schema version refuses without downgrading to .bak
		fs.writeFileSync(path.join(dir, "agent_1.json"), JSON.stringify({ ...base, version: 2 }), "utf8");
		assert.throws(() => store.get("agent_1"), /Unable to read plugin agent record/);
	});

	it("recovers corrupt plugin task records from rolling .bak and refuses future schema downgrade", (t) => {
		const dir = freshDir(t);
		const store = createPluginTaskRecordStore(dir);
		const base = {
			version: 1 as const,
			id: "task_1",
			definitionId: "worker_1",
			requestId: "req_1",
			prompt: "Run",
			input: null,
			purpose: "background" as const,
			model: { provider: "openai", id: "gpt-test" },
			createdAt: "2026-12-16T00:00:00.000Z",
			updatedAt: "2026-12-16T00:00:00.000Z",
			status: "queued" as const,
			turns: 0,
			messages: [{ role: "user" as const, content: "Run", timestamp: 1 }],
		};
		store.save(base);
		assert.equal(fs.existsSync(path.join(dir, "task_1.json.bak")), false);
		store.save({ ...base, status: "running", turns: 1, updatedAt: "2026-12-16T00:01:00.000Z" });
		assert.equal(fs.existsSync(path.join(dir, "task_1.json.bak")), true);

		fs.writeFileSync(path.join(dir, "task_1.json"), "{corrupt", "utf8");
		const recovered = store.get("task_1");
		assert.equal(recovered?.status, "queued");
		assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("task_1.json.corrupt-")));
		assert.ok(getStorageHealthSnapshot().incidents.some((i) => i.store === "plugin-tasks" && i.kind === "restored_from_backup"));

		// Future schema version refuses without downgrading to .bak
		fs.writeFileSync(path.join(dir, "task_1.json"), JSON.stringify({ ...base, version: 2 }), "utf8");
		assert.throws(() => store.get("task_1"), /Corrupt or unsupported plugin task record/);
	});

	it("writes rolling .bak for plugins-state.json while remaining strictly fail-closed with a storage health incident on corruption", async (t) => {
		const root = freshDir(t);
		const pluginsDir = path.join(root, "plugins");
		const distDir = path.join(pluginsDir, "sample", "dist");
		fs.mkdirSync(distDir, { recursive: true });
		fs.writeFileSync(path.join(distDir, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "sample", name: "Sample", version: "1.0.0", minAppVersion: "0.3.0" }));
		const statePath = path.join(root, "plugins-state.json");
		fs.writeFileSync(statePath, JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));

		const host = createPluginHost({
			directory: pluginsDir,
			appVersion: "0.9.0",
			createServices() { throw new Error("unused"); },
		});
		t.after(() => host.dispose());
		await host.initialize();
		await host.setEnabled("sample", true);
		assert.equal(fs.existsSync(`${statePath}.bak`), true);
		assert.deepEqual(JSON.parse(fs.readFileSync(`${statePath}.bak`, "utf8")).enabled, {});

		// Corrupting plugins-state.json must fail closed (never auto-restoring .bak) and record an incident
		fs.writeFileSync(statePath, "{corrupt", "utf8");
		const restarted = createPluginHost({
			directory: pluginsDir,
			appVersion: "0.9.0",
			createServices() { throw new Error("unused"); },
		});
		t.after(() => restarted.dispose());
		await assert.rejects(restarted.initialize());
		assert.equal(fs.readFileSync(statePath, "utf8"), "{corrupt");
		assert.ok(getStorageHealthSnapshot().incidents.some((i) => i.store === "plugins-state" && i.kind === "unreadable"));
	});
});
