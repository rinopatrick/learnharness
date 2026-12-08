import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import type { JobRecord } from "../src/core/contracts.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-job-store-cache-"));
const prevDataDir = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = TMP_DATA;

const { jobStore } = await import("../src/store/jobs.ts");
const JOBS_DIR = path.join(TMP_DATA, "jobs");

function clearJobsDir(): void {
	if (!fs.existsSync(JOBS_DIR)) return;
	for (const entry of fs.readdirSync(JOBS_DIR)) {
		fs.rmSync(path.join(JOBS_DIR, entry), { force: true, recursive: true });
	}
}

afterEach(() => {
	clearJobsDir();
});

after(() => {
	if (prevDataDir === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = prevDataDir;
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("jobStore hybrid (mtimeMs, size) cache", () => {
	it("avoids re-reading unchanged files on warm getJob, listJobs(chatId), and listJobs()", (t) => {
		const j1 = jobStore.createJob({ kind: "research", chatId: "chat_warm_1", toolCallId: "tc_1" });
		const j2 = jobStore.createJob({ kind: "demo", chatId: "chat_warm_2", toolCallId: "tc_2" });
		jobStore.updateJob(j2.id, { status: "done", activity: "finished" });

		// Cold list loads directory index; cached entries written locally don't even re-read.
		assert.equal(jobStore.listJobs().length, 2);

		const readSpy = t.mock.method(fs, "readFileSync");
		const openSpy = t.mock.method(fs, "openSync");
		const got = jobStore.getJob(j1.id);
		const scoped = jobStore.listJobs("chat_warm_1");
		const global = jobStore.listJobs();

		assert.equal(got?.id, j1.id);
		assert.equal(scoped.length, 1);
		assert.equal(global.length, 2);
		const jobReads = readSpy.mock.calls.filter((c) => String(c.arguments[0]).startsWith(JOBS_DIR));
		const jobOpens = openSpy.mock.calls.filter((c) => String(c.arguments[0]).startsWith(JOBS_DIR));
		assert.equal(jobReads.length, 0, "warm reads should serve from cache without readFileSync");
		assert.equal(jobOpens.length, 0, "warm reads should serve from cache without openSync");
	});

	it("isolates caller mutations on top-level and nested metadata across all APIs", () => {
		const created = jobStore.createJob({
			kind: "plugin",
			chatId: "chat_mut",
			toolCallId: "tc_mut",
			plugin: { pluginId: "plug_a", toolName: "tool_a", workerId: "worker_a", requestId: "req_a", taskId: "task_1" },
		});
		created.activity = "mutated-create";
		if (created.plugin) created.plugin.taskId = "mutated-task";

		const afterCreate = jobStore.getJob(created.id)!;
		assert.equal(afterCreate.activity, "starting");
		assert.equal(afterCreate.plugin?.taskId, "task_1");

		const updated = jobStore.updateJob(created.id, {
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "pending" },
			usage: {
				model: "openrouter:test/model",
				inputTokens: 100,
				outputTokens: 20,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				reasoningTokens: 0,
				calls: [{ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
				steps: 1,
			},
		})!;

		updated.activity = "mutated-update";
		updated.delivery!.status = "delivered";
		updated.usage!.inputTokens = 9999;
		updated.usage!.calls![0]!.inputTokens = 9999;

		const fromGet = jobStore.getJob(created.id)!;
		assert.equal(fromGet.activity, "finished");
		assert.equal(fromGet.delivery?.status, "pending");
		assert.equal(fromGet.usage?.inputTokens, 100);
		assert.equal(fromGet.usage?.calls?.[0]?.inputTokens, 100);

		fromGet.delivery!.status = "delivered";
		const fromScoped = jobStore.listJobs("chat_mut");
		assert.equal(fromScoped[0]?.delivery?.status, "pending");
		fromScoped[0]!.usage!.inputTokens = 777;

		const fromGlobal = jobStore.listJobs();
		assert.equal(fromGlobal[0]?.usage?.inputTokens, 100);
	});

	it("updates cache immediately on local createJob, updateJob, and deleteJobsForChat", () => {
		const a = jobStore.createJob({ kind: "research", chatId: "chat_local", toolCallId: "tc_a" });
		const b = jobStore.createJob({ kind: "pdf", chatId: "chat_other", toolCallId: "tc_b" });

		assert.equal(jobStore.listJobs("chat_local").length, 1);
		assert.equal(jobStore.listJobs().length, 2);

		jobStore.updateJob(a.id, { status: "done", activity: "done locally", updatedAt: "2099-01-01T00:00:00.000Z" });
		const global = jobStore.listJobs();
		assert.equal(global[0]?.id, a.id);
		assert.equal(global[0]?.activity, "done locally");

		assert.equal(jobStore.deleteJobsForChat("chat_local"), 1);
		assert.equal(jobStore.getJob(a.id), null);
		assert.equal(jobStore.listJobs("chat_local").length, 0);
		assert.deepEqual(jobStore.listJobs().map((j) => j.id), [b.id]);
	});

	it("detects external creation, child-process atomic writes, and external deletion", () => {
		const j = jobStore.createJob({ kind: "research", chatId: "chat_ext", toolCallId: "tc_ext" });
		assert.equal(jobStore.listJobs("chat_ext").length, 1);

		const file = path.join(JOBS_DIR, `${j.id}.json`);
		const extId = "job_external_created";
		const extFile = path.join(JOBS_DIR, `${extId}.json`);
		const script = `
			const fs = require("node:fs");
			const path = require("node:path");
			const file = ${JSON.stringify(file)};
			const extFile = ${JSON.stringify(extFile)};
			const record = JSON.parse(fs.readFileSync(file, "utf8"));
			record.activity = "atomic child update";
			record.status = "done";
			const tmp = file + ".tmp-child";
			fs.writeFileSync(tmp, JSON.stringify(record, null, "\\t"));
			fs.renameSync(tmp, file);
			const created = {
				id: ${JSON.stringify(extId)},
				kind: "demo",
				chatId: "chat_ext",
				toolCallId: "tc_ext_2",
				status: "running",
				activity: "created by child process",
				createdAt: "2026-10-01T00:00:00.000Z",
				updatedAt: "2099-01-02T00:00:00.000Z",
			};
			fs.writeFileSync(extFile, JSON.stringify(created, null, "\\t"));
		`;
		const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
		assert.equal(child.status, 0, child.stderr);

		const scoped = jobStore.listJobs("chat_ext");
		assert.equal(scoped.length, 2);
		assert.equal(scoped[0]?.id, extId);
		assert.equal(scoped.find((item) => item.id === j.id)?.activity, "atomic child update");

		fs.unlinkSync(extFile);
		assert.deepEqual(jobStore.listJobs("chat_ext").map((item) => item.id), [j.id]);
		assert.equal(jobStore.getJob(extId), null);
	});

	it("detects raw in-place fs.writeFileSync edits synchronously on getJob, listJobs(chatId), and active jobs in listJobs()", () => {
		const active = jobStore.createJob({ kind: "research", chatId: "chat_inplace", toolCallId: "tc_active" });
		const settled = jobStore.createJob({ kind: "research", chatId: "chat_inplace", toolCallId: "tc_settled" });
		jobStore.updateJob(settled.id, { status: "done", activity: "settled initial" });

		// Warm the directory cache and index.
		assert.equal(jobStore.listJobs().length, 2);

		// Raw in-place write on the settled job (does not bump directory mtime on Windows NTFS).
		const settledFile = path.join(JOBS_DIR, `${settled.id}.json`);
		const settledDisk = JSON.parse(fs.readFileSync(settledFile, "utf8")) as JobRecord;
		settledDisk.activity = "settled modified in-place externally with extra bytes";
		fs.writeFileSync(settledFile, JSON.stringify(settledDisk, null, "\t"));

		assert.equal(jobStore.getJob(settled.id)?.activity, settledDisk.activity);
		assert.equal(
			jobStore.listJobs("chat_inplace").find((j) => j.id === settled.id)?.activity,
			settledDisk.activity,
		);

		// Raw in-place write on the active job should also be visible on unscoped listJobs().
		const activeFile = path.join(JOBS_DIR, `${active.id}.json`);
		const activeDisk = JSON.parse(fs.readFileSync(activeFile, "utf8")) as JobRecord;
		activeDisk.activity = "active modified in-place externally with extra bytes";
		fs.writeFileSync(activeFile, JSON.stringify(activeDisk, null, "\t"));

		assert.equal(
			jobStore.listJobs().find((j) => j.id === active.id)?.activity,
			activeDisk.activity,
		);
	});

	it("skips corrupt and incomplete JSON files safely and recovers when fixed later", () => {
		const valid = jobStore.createJob({ kind: "research", chatId: "chat_ok", toolCallId: "tc_ok" });
		const corruptFile = path.join(JOBS_DIR, "job_corrupt.json");
		const incompleteFile = path.join(JOBS_DIR, "job_incomplete.json");
		fs.writeFileSync(corruptFile, "{not-valid-json");
		fs.writeFileSync(incompleteFile, JSON.stringify({ chatId: "chat_ok" }));

		assert.equal(jobStore.getJob("job_corrupt"), null);
		assert.deepEqual(jobStore.listJobs("chat_ok").map((j) => j.id), [valid.id]);
		assert.deepEqual(jobStore.listJobs().map((j) => j.id), [valid.id]);

		// Repairing the corrupt file later without directory mtime change (same file, new bytes) is picked up.
		const repaired: JobRecord = {
			id: "job_corrupt",
			kind: "demo",
			chatId: "chat_ok",
			toolCallId: "tc_repaired",
			status: "running",
			activity: "repaired on disk",
			createdAt: "2026-10-01T00:00:00.000Z",
			updatedAt: "2099-01-03T00:00:00.000Z",
		};
		fs.writeFileSync(corruptFile, JSON.stringify(repaired, null, "\t"));
		const listed = jobStore.listJobs("chat_ok");
		assert.deepEqual(listed.map((j) => j.id), ["job_corrupt", valid.id]);
	});
});
