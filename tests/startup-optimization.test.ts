import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-startup-opt-"));
process.env.LH_DATA_DIR = scratch;
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { hasPendingStartupRecovery } = await import("../src/server/startup-recovery-check.ts");
const { registerDeferredStartupTrigger, notifyFirstPaintBoot } = await import("../src/server/boot.ts");
const { buildProbeHandoffSteer } = await import("../src/core/contracts.ts");

describe("startup recovery preflight", () => {
	it("returns false when there are no unfinished jobs or owed probe handoffs", () => {
		const chat = chatStore.createChat("Idle session");
		const doneJob = jobStore.createJob({
			kind: "research",
			chatId: chat.id,
			toolCallId: "done-call-1",
			input: { question: "q", context: "c" },
		});
		jobStore.updateJob(doneJob.id, {
			status: "done",
			result: "ok",
			delivery: { kind: "result", status: "delivered" },
		});
		assert.equal(hasPendingStartupRecovery(), false);
	});

	it("returns true for an orphaned running job belonging to an existing chat", () => {
		const chat = chatStore.createChat("Running job session");
		const job = jobStore.createJob({
			kind: "research",
			chatId: chat.id,
			toolCallId: "run-call-1",
			input: { question: "q", context: "c" },
		});
		assert.equal(hasPendingStartupRecovery(), true);
		jobStore.updateJob(job.id, {
			status: "done",
			result: "done",
			delivery: { kind: "result", status: "delivered" },
		});
		assert.equal(hasPendingStartupRecovery(), false);
	});

	it("returns true for a completed job with pending delivery", () => {
		const chat = chatStore.createChat("Pending delivery session");
		const job = jobStore.createJob({
			kind: "research",
			chatId: chat.id,
			toolCallId: "pending-call-1",
			input: { question: "q", context: "c" },
		});
		jobStore.updateJob(job.id, {
			status: "done",
			result: "ready",
			delivery: { kind: "result", status: "pending" },
		});
		assert.equal(hasPendingStartupRecovery(), true);
		jobStore.updateJob(job.id, {
			delivery: { kind: "result", status: "delivered" },
		});
		assert.equal(hasPendingStartupRecovery(), false);
	});

	it("returns true for an unfinished probe handoff and false once delivered", () => {
		const chat = chatStore.createChat("Probe handoff session");
		chatStore.saveMessages(chat.id, [
			{ id: "m1", role: "user", content: "Teach me optics", timestamp: 1 },
			{
				id: "m2",
				role: "assistant",
				api: "openai-responses",
				provider: "openai",
				model: "gpt-test",
				content: [{ type: "toolCall", id: "pd_1", name: "probe_done", arguments: { summary: "ready" } }],
				stopReason: "toolUse",
				timestamp: 2,
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			},
			{
				id: "m3",
				role: "toolResult",
				toolCallId: "pd_1",
				toolName: "probe_done",
				content: [{ type: "text", text: "Probe complete." }],
				isError: false,
				timestamp: 3,
			},
		]);
		assert.equal(hasPendingStartupRecovery(), true);

		const steer = buildProbeHandoffSteer(chat.id);
		const existing = chatStore.getChat(chat.id)!;
		chatStore.saveMessages(chat.id, [...existing.messages, steer]);
		assert.equal(hasPendingStartupRecovery(), false);
	});
});

describe("first-paint deferred startup trigger", () => {
	it("invokes the registered callback once asynchronously on first paint", async () => {
		let calls = 0;
		const fired = new Promise<void>((resolve) => {
			registerDeferredStartupTrigger(() => {
				calls++;
				resolve();
			});
		});
		notifyFirstPaintBoot();
		assert.equal(calls, 0, "callback must yield until setImmediate");
		notifyFirstPaintBoot();
		await fired;
		await new Promise((r) => setImmediate(r));
		assert.equal(calls, 1, "callback must fire at most once");
	});
});
