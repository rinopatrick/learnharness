import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import type { Agent, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { LhMessage } from "../src/core/native-messages.ts";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-resilience-"));
const prevEnv = {
	LH_DATA_DIR: process.env.LH_DATA_DIR,
	LH_AUTH_FILE: process.env.LH_AUTH_FILE,
	HOME: process.env.HOME,
	USERPROFILE: process.env.USERPROFILE,
};
process.env.LH_DATA_DIR = path.join(tempRoot, "data");
process.env.LH_AUTH_FILE = path.join(tempRoot, "auth.json");
process.env.HOME = tempRoot;
process.env.USERPROFILE = tempRoot;
fs.mkdirSync(process.env.LH_DATA_DIR, { recursive: true });
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const {
	formatRejectionError,
	installUnhandledRejectionGuard,
	uninstallUnhandledRejectionGuard,
} = await import("../src/server/process-guards.ts");
const {
	DEFAULT_STREAM_STALL_TIMEOUT_MS,
	formatStreamStallTimeoutMessage,
	resolveStreamStallTimeoutMs,
	runPiTurn,
} = await import("../src/server/pi/ui-stream.ts");
const {
	discardChatDeliveries,
	recoverJobsAtStartup,
	resetStartupRecoveryForTest,
	setJobRespawn,
	setTurnRunner,
} = await import("../src/server/jobs.ts");
const { stores } = await import("../src/server/stores.ts");
const { endsInFailedTurn, failedResponseAtEnd, retryDrops } = await import("../src/core/input-events.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");

const createdChats: string[] = [];

function wireFrames(wire: string): Array<Record<string, unknown> | "[DONE]"> {
	return wire
		.split("\n\n")
		.filter(Boolean)
		.map((frame) => {
			const payload = frame.slice("data: ".length);
			return payload === "[DONE]" ? "[DONE]" : (JSON.parse(payload) as Record<string, unknown>);
		});
}

function assistantMsg(text: string, stopReason: "stop" | "aborted" | "error", errorMessage?: string): AgentMessage {
	return {
		role: "assistant",
		content: text ? [{ type: "text", text }] : [],
		api: "openai-completions",
		provider: "faux",
		model: "faux-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		...(errorMessage ? { errorMessage } : {}),
		timestamp: Date.now(),
	} as unknown as AgentMessage;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(predicate: () => boolean, timeoutMs = 6000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		assert.ok(Date.now() < deadline, "timed out waiting for async recovery condition");
		await delay(15);
	}
}

afterEach(() => {
	uninstallUnhandledRejectionGuard();
	resetStartupRecoveryForTest();
	for (const id of createdChats.splice(0)) {
		discardChatDeliveries(id);
		stores.jobStore.deleteJobsForChat(id);
		stores.chatStore.deleteChat(id);
	}
	setTurnRunner(async () => 500);
	setJobRespawn(() => {});
});

after(() => {
	uninstallUnhandledRejectionGuard();
	for (const [key, value] of Object.entries(prevEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("process unhandledRejection guard", () => {
	it("formats Errors safely and refuses to serialize secret-bearing non-Error objects", () => {
		const errText = formatRejectionError(new TypeError("network socket hung up"));
		assert.match(errText, /TypeError: network socket hung up/);

		const secretObj = { apiKey: "sk-live-secret-12345", token: "oauth-bearer-xyz" };
		const safeObjText = formatRejectionError(secretObj);
		assert.equal(safeObjText, "[non-Error rejection: [object Object]]");
		assert.equal(safeObjText.includes("sk-live-secret"), false);
		assert.equal(safeObjText.includes("oauth-bearer"), false);
	});

	it("skips under NODE_ENV=test by default, installs idempotently when forced, and cleans up", () => {
		uninstallUnhandledRejectionGuard();
		const before = process.listeners("unhandledRejection");
		assert.equal(installUnhandledRejectionGuard(), false);
		assert.equal(process.listeners("unhandledRejection").length, before.length);

		const logged: string[] = [];
		assert.equal(installUnhandledRejectionGuard({ force: true, log: (line) => logged.push(line) }), true);
		const afterFirst = process.listeners("unhandledRejection");
		assert.equal(afterFirst.length, before.length + 1);
		assert.equal(installUnhandledRejectionGuard({ force: true, log: (line) => logged.push(line) }), false);
		assert.equal(process.listeners("unhandledRejection").length, before.length + 1);

		const installed = afterFirst.find((fn) => !before.includes(fn));
		assert.ok(installed);
		installed(new Error("background task failed"), Promise.resolve());
		installed({ secret: "should-not-leak" }, Promise.resolve());
		assert.equal(logged.length, 2);
		assert.match(logged[0]!, /\[server\] Unhandled promise rejection: Error: background task failed/);
		assert.equal(logged[1]!, "[server] Unhandled promise rejection: [non-Error rejection: [object Object]]");
		assert.equal(logged[1]!.includes("should-not-leak"), false);

		uninstallUnhandledRejectionGuard();
		assert.equal(process.listeners("unhandledRejection").length, before.length);
	});
});

describe("startup job and probe-handoff recovery", () => {
	it("skips under NODE_ENV=test unless forced and executes idempotently once per process", () => {
		assert.equal(recoverJobsAtStartup(), false);
		assert.equal(recoverJobsAtStartup({ force: true }), true);

		const envRecord = process.env as Record<string, string | undefined>;
		const prevNodeEnv = envRecord.NODE_ENV;
		envRecord.NODE_ENV = "production";
		try {
			assert.equal(recoverJobsAtStartup(), false, "already recovered in this process");
		} finally {
			envRecord.NODE_ENV = prevNodeEnv;
		}
	});

	it("recovers orphaned running jobs, pending deliveries, and probe handoffs at boot without /api/jobs", async () => {
		// 1. Orphaned running builtin job (no live abort registration)
		const orphanChat = stores.chatStore.createChat("Orphaned job chat");
		createdChats.push(orphanChat.id);
		const orphanJob = stores.jobStore.createJob({
			kind: "research",
			chatId: orphanChat.id,
			toolCallId: "orphan-call-1",
			input: { question: "Recover me", context: "ctx" },
		});

		// 2. Done job with pending steer delivery
		const deliveryChat = stores.chatStore.createChat("Pending delivery chat");
		createdChats.push(deliveryChat.id);
		const pendingJob = stores.jobStore.createJob({
			kind: "research",
			chatId: deliveryChat.id,
			toolCallId: "pending-call-1",
		});
		stores.jobStore.updateJob(pendingJob.id, {
			status: "done",
			activity: "finished",
			result: { brief: "Finished before crash", sources: [] },
			delivery: { kind: "result", status: "pending" },
		});

		// 3. Chat with owed probe handoff (probe_done without handoff custom marker)
		const probeChat = stores.chatStore.createChat("Pending probe handoff chat");
		createdChats.push(probeChat.id);
		stores.chatStore.saveMessages(probeChat.id, [
			newUserMessage("Start lesson"),
			{
				id: "probe-call-msg",
				role: "assistant",
				content: [{ type: "toolCall", id: "probe-done-1", name: "probe_done", arguments: {} }],
				api: "openai-completions",
				provider: "faux",
				model: "faux",
				timestamp: 1,
			} as unknown as LhMessage,
			{
				id: "probe-res-msg",
				role: "toolResult",
				toolCallId: "probe-done-1",
				toolName: "probe_done",
				content: [{ type: "text", text: "Probe complete" }],
				isError: false,
				timestamp: 2,
			} as unknown as LhMessage,
		]);

		const respawned: string[] = [];
		const wakes: Array<{ chatId: string; customTypes: string[] }> = [];
		setJobRespawn((jobId) => respawned.push(jobId));
		setTurnRunner(async (chatId, input) => {
			assert.equal(input.type, "steers");
			wakes.push({
				chatId,
				customTypes: input.steers.map((s) => (s as { customType?: string }).customType ?? ""),
			});
			return 200;
		});

		assert.equal(recoverJobsAtStartup({ force: true }), true);
		assert.deepEqual(respawned, [orphanJob.id]);
		assert.equal(stores.jobStore.getJob(orphanJob.id)?.activity, "recovering: re-running");

		await until(() =>
			wakes.some((w) => w.chatId === deliveryChat.id) &&
			wakes.some((w) => w.chatId === probeChat.id),
		);
		const probeWake = wakes.find((w) => w.chatId === probeChat.id)!;
		assert.ok(probeWake.customTypes.includes("probe-handoff"));
		const deliveryWake = wakes.find((w) => w.chatId === deliveryChat.id)!;
		assert.ok(deliveryWake.customTypes.includes("subagent-steer"));
	});
});

describe("foreground stream stall watchdog", () => {
	it("resolves LH_STREAM_STALL_TIMEOUT_MS and formats Retry-friendly timeout messages", () => {
		assert.equal(resolveStreamStallTimeoutMs({}), DEFAULT_STREAM_STALL_TIMEOUT_MS);
		assert.equal(resolveStreamStallTimeoutMs({ LH_STREAM_STALL_TIMEOUT_MS: "0" }), undefined);
		assert.equal(resolveStreamStallTimeoutMs({ LH_STREAM_STALL_TIMEOUT_MS: " 45000 " }), 45_000);
		assert.equal(resolveStreamStallTimeoutMs({ LH_STREAM_STALL_TIMEOUT_MS: "-5" }), DEFAULT_STREAM_STALL_TIMEOUT_MS);
		assert.equal(resolveStreamStallTimeoutMs({ LH_STREAM_STALL_TIMEOUT_MS: "invalid" }), DEFAULT_STREAM_STALL_TIMEOUT_MS);

		assert.match(formatStreamStallTimeoutMessage(120_000), /no output for 2 minutes.*Click Retry/);
		assert.match(formatStreamStallTimeoutMessage(90_000), /no output for 90 seconds.*Click Retry/);
		assert.match(formatStreamStallTimeoutMessage(75), /no output for 75ms.*Click Retry/);
	});

	it("aborts a pre-first-token stalled turn as stopReason: error and preserves Retry eligibility", async () => {
		const listeners: Array<(event: AgentEvent) => void> = [];
		const emit = (event: AgentEvent) => {
			for (const listener of listeners) listener(event);
		};
		let releaseContinue!: () => void;
		let abortedCount = 0;

		const agent = {
			state: {
				model: { api: "openai-completions", provider: "faux", id: "faux-model" },
				messages: [] as AgentMessage[],
			},
			subscribe(listener: (event: AgentEvent) => void) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				emit({ type: "agent_start" });
				emit({ type: "turn_start" });
				await new Promise<void>((resolve) => { releaseContinue = resolve; });
				const aborted = assistantMsg("", "aborted", "Request was aborted");
				agent.state.messages.push(aborted);
				emit({ type: "message_end", message: aborted });
				emit({ type: "agent_end", messages: [...agent.state.messages] });
			},
			abort() {
				abortedCount++;
				releaseContinue();
			},
		} as unknown as Agent;

		let persistedMessages: AgentMessage[] = [];
		let persistedAborted: boolean | undefined;
		const handle = runPiTurn({
			agent,
			stallTimeoutMs: 50,
			stallGraceMs: 40,
			onFinish(messages, isAborted) {
				persistedMessages = messages;
				persistedAborted = isAborted;
			},
		});

		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(abortedCount, 1);
		assert.equal(persistedAborted, false);
		assert.equal(frames.at(-1), "[DONE]");

		const expectedMsg = formatStreamStallTimeoutMessage(50);
		const lastPersisted = persistedMessages.at(-1) as unknown as LhMessage & { stopReason?: string; errorMessage?: string };
		assert.equal(lastPersisted.role, "assistant");
		assert.equal(lastPersisted.stopReason, "error");
		assert.equal(lastPersisted.errorMessage, expectedMsg);

		const savedChat: LhMessage[] = [
			newUserMessage("Hello"),
			{ ...lastPersisted, id: "failed-stall-1" } as LhMessage,
		];
		assert.equal(failedResponseAtEnd(savedChat)?.errorMessage, expectedMsg);
		assert.equal(endsInFailedTurn(savedChat), true);
		assert.deepEqual([...retryDrops(savedChat)], ["failed-stall-1"]);
	});

	it("resets on active stream chunks and triggers only after inactivity window elapses", async () => {
		const listeners: Array<(event: AgentEvent) => void> = [];
		const emit = (event: AgentEvent) => {
			for (const listener of listeners) listener(event);
		};
		let releaseContinue!: () => void;
		let abortedAt = 0;

		const agent = {
			state: {
				model: { api: "openai-completions", provider: "faux", id: "faux-model" },
				messages: [] as AgentMessage[],
			},
			subscribe(listener: (event: AgentEvent) => void) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				emit({ type: "agent_start" });
				emit({ type: "turn_start" });
				const partial = assistantMsg("Partial ", "stop");
				emit({ type: "message_start", message: partial });
				for (let i = 0; i < 4; i++) {
					await delay(35);
					emit({ type: "message_update", message: assistantMsg(`Partial ${i}`, "stop"), assistantMessageEvent: { type: "text_delta" } as never });
				}
				// Now stall indefinitely after 140ms of healthy activity (> 100ms timeout if not reset!).
				await new Promise<void>((resolve) => { releaseContinue = resolve; });
				const aborted = assistantMsg("Partial 3", "aborted", "Request was aborted");
				agent.state.messages.push(aborted);
				emit({ type: "message_end", message: aborted });
				emit({ type: "agent_end", messages: [...agent.state.messages] });
			},
			abort() {
				abortedAt = Date.now();
				releaseContinue();
			},
		} as unknown as Agent;

		const startedAt = Date.now();
		let persisted: AgentMessage[] = [];
		const handle = runPiTurn({
			agent,
			stallTimeoutMs: 100,
			stallGraceMs: 40,
			updateFlushMs: 5,
			onFinish(messages) {
				persisted = messages;
			},
		});

		await new Response(handle.subscribe()).text();
		assert.ok(abortedAt - startedAt >= 200, "stream stayed alive across active chunks before stalling");
		const last = persisted.at(-1) as { stopReason?: string; errorMessage?: string; content?: Array<{ text?: string }> };
		assert.equal(last.stopReason, "error");
		assert.equal(last.errorMessage, formatStreamStallTimeoutMessage(100));
		assert.equal(last.content?.[0]?.text, "Partial 3");
	});

	it("pauses watchdog while tool execution is active", async () => {
		const listeners: Array<(event: AgentEvent) => void> = [];
		const emit = (event: AgentEvent) => {
			for (const listener of listeners) listener(event);
		};
		let abortCalls = 0;

		const agent = {
			state: {
				model: { api: "openai-completions", provider: "faux", id: "faux-model" },
				messages: [] as AgentMessage[],
			},
			subscribe(listener: (event: AgentEvent) => void) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				emit({ type: "agent_start" });
				emit({ type: "turn_start" });
				emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "quiz", args: {} });
				await delay(160); // > 3x stallTimeoutMs (50ms)
				emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "quiz", result: { content: [], details: {} }, isError: false });
				const ok = assistantMsg("Done after tool", "stop");
				agent.state.messages.push(ok);
				emit({ type: "message_end", message: ok });
				emit({ type: "agent_end", messages: [...agent.state.messages] });
			},
			abort() {
				abortCalls++;
			},
		} as unknown as Agent;

		let persisted: AgentMessage[] = [];
		let abortedFlag: boolean | undefined;
		const handle = runPiTurn({
			agent,
			stallTimeoutMs: 50,
			onFinish(messages, isAborted) {
				persisted = messages;
				abortedFlag = isAborted;
			},
		});

		await new Response(handle.subscribe()).text();
		assert.equal(abortCalls, 0);
		assert.equal(abortedFlag, false);
		const last = persisted.at(-1) as { stopReason?: string; content?: Array<{ text?: string }> };
		assert.equal(last.stopReason, "stop");
		assert.equal(last.content?.[0]?.text, "Done after tool");
	});

	it("forces clean settlement if a hung provider ignores AbortSignal", async () => {
		const listeners: Array<(event: AgentEvent) => void> = [];
		const emit = (event: AgentEvent) => {
			for (const listener of listeners) listener(event);
		};
		let abortCalls = 0;

		const agent = {
			state: {
				model: { api: "openai-completions", provider: "faux", id: "faux-model" },
				messages: [] as AgentMessage[],
			},
			subscribe(listener: (event: AgentEvent) => void) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				emit({ type: "agent_start" });
				emit({ type: "turn_start" });
				// Provider ignores abort and never resolves.
				await new Promise<void>(() => {});
			},
			abort() {
				abortCalls++;
			},
		} as unknown as Agent;

		let persisted: AgentMessage[] = [];
		let abortedFlag: boolean | undefined;
		const handle = runPiTurn({
			agent,
			stallTimeoutMs: 40,
			stallGraceMs: 40,
			onFinish(messages, isAborted) {
				persisted = messages;
				abortedFlag = isAborted;
			},
		});

		const frames = wireFrames(await new Response(handle.subscribe()).text());
		assert.equal(abortCalls, 1);
		assert.equal(abortedFlag, false);
		assert.equal(frames.at(-1), "[DONE]");
		const messageEnd = frames.find((f) => f !== "[DONE]" && f.type === "message_end") as { message?: { stopReason?: string; errorMessage?: string } } | undefined;
		assert.equal(messageEnd?.message?.stopReason, "error");
		assert.equal(messageEnd?.message?.errorMessage, formatStreamStallTimeoutMessage(40));

		const last = persisted.at(-1) as { stopReason?: string; errorMessage?: string };
		assert.equal(last.stopReason, "error");
		assert.equal(last.errorMessage, formatStreamStallTimeoutMessage(40));
	});

	it("keeps manual handle.abort() as deliberate stopReason: aborted", async () => {
		const listeners: Array<(event: AgentEvent) => void> = [];
		const emit = (event: AgentEvent) => {
			for (const listener of listeners) listener(event);
		};
		let releaseContinue!: () => void;

		const agent = {
			state: {
				model: { api: "openai-completions", provider: "faux", id: "faux-model" },
				messages: [] as AgentMessage[],
			},
			subscribe(listener: (event: AgentEvent) => void) {
				listeners.push(listener);
				return () => {};
			},
			async continue() {
				emit({ type: "agent_start" });
				emit({ type: "turn_start" });
				await new Promise<void>((resolve) => { releaseContinue = resolve; });
				const aborted = assistantMsg("", "aborted", "Request was aborted");
				agent.state.messages.push(aborted);
				emit({ type: "message_end", message: aborted });
				emit({ type: "agent_end", messages: [...agent.state.messages] });
			},
			abort() {
				releaseContinue();
			},
		} as unknown as Agent;

		let persisted: AgentMessage[] = [];
		let abortedFlag: boolean | undefined;
		const handle = runPiTurn({
			agent,
			stallTimeoutMs: 5_000,
			onFinish(messages, isAborted) {
				persisted = messages;
				abortedFlag = isAborted;
			},
		});

		setTimeout(() => handle.abort(), 20);
		await new Response(handle.subscribe()).text();
		assert.equal(abortedFlag, true);
		const last = persisted.at(-1) as { stopReason?: string };
		assert.equal(last.stopReason, "aborted");
	});
});
