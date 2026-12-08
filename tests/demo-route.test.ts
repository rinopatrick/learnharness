import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { buildDemoCsp } from "../lib/demo-sandbox.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-demo-route-"));
process.env.LH_DATA_DIR = TMP_DATA;

type GetHandler = (req: Request, ctx: { params: Promise<{ chatId: string; messageId: string }> }) => Promise<Response>;

let GET: GetHandler;
let createChat: (title: string, kind?: "practice") => { id: string; title: string };
let saveMessages: (id: string, messages: unknown[]) => void;
let createJob: (init: { kind: "demo" | "visual" | "research" | "pdf"; chatId: string; toolCallId: string }) => { id: string };
let updateJob: (id: string, patch: Record<string, unknown>) => unknown;
let buildSubagentSteerFn: typeof import("../src/core/contracts.ts").buildSubagentSteer;

before(async () => {
	const route = await import("../app/demos/[chatId]/[messageId]/route.ts");
	GET = route.GET;
	const chats = await import("../src/server/chats.ts");
	createChat = chats.createChat;
	const { stores } = await import("../src/server/stores.ts");
	saveMessages = (id, messages) => stores.chatStore.saveMessages(id, messages as never);
	createJob = (init) => stores.jobStore.createJob(init);
	updateJob = (id, patch) => stores.jobStore.updateJob(id, patch as never);
	const contracts = await import("../src/core/contracts.ts");
	buildSubagentSteerFn = contracts.buildSubagentSteer;
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function callDemoRoute(chatId: string, messageId: string, host = "127.0.0.1:3000") {
	return GET(
		new Request(`http://${host}/demos/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}`, {
			headers: { Host: host },
		}),
		{ params: Promise.resolve({ chatId, messageId }) },
	);
}

describe("GET /demos/[chatId]/[messageId]", () => {
	it("serves the stored demo document with sandbox CSP, security headers, and injected bridge", async () => {
		const chat = createChat("Demo route session");
		const steer = buildSubagentSteerFn(
			{ id: "job_route_1", kind: "demo", toolCallId: "tc_1" },
			{ title: "Oscillator", html: "<!doctype html><html><body><canvas id='c'></canvas></body></html>", tested: true },
		);
		saveMessages(chat.id, [steer]);

		const res = await callDemoRoute(chat.id, steer.id);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
		assert.equal(res.headers.get("content-security-policy"), buildDemoCsp());
		assert.equal(res.headers.get("content-security-policy-report-only"), null);
		assert.equal(res.headers.get("x-content-type-options"), "nosniff");
		assert.equal(res.headers.get("referrer-policy"), "no-referrer");
		assert.equal(res.headers.get("cache-control"), "private, no-store");
		const body = await res.text();
		assert.match(body, /<canvas id='c'>/);
		assert.match(body, /demo-resize/);
		assert.match(body, /demo-error/);
		assert.ok(body.indexOf("demo-resize") < body.indexOf("</body>"));
	});

	it("serves a staged finished demo job via jobStore fallback before the wake turn settles", async () => {
		const chat = createChat("Staged demo job session");
		const job = createJob({ kind: "demo", chatId: chat.id, toolCallId: "tc_staged" });
		updateJob(job.id, {
			status: "done",
			result: { title: "Staged", html: "<div>staged demo</div>", tested: true },
		});

		const res = await callDemoRoute(chat.id, `steer_${job.id}`);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-security-policy"), buildDemoCsp());
		const body = await res.text();
		assert.match(body, /<div>staged demo<\/div>/);
		assert.match(body, /demo-resize/);
	});

	it("refuses cross-chat demo/job lookups with 404", async () => {
		const chatA = createChat("Owner chat");
		const chatB = createChat("Other chat");
		const steer = buildSubagentSteerFn(
			{ id: "job_owner", kind: "demo", toolCallId: "tc_owner" },
			{ title: "Owned", html: "<p>private demo</p>", tested: true },
		);
		saveMessages(chatA.id, [steer]);

		const jobB = createJob({ kind: "demo", chatId: chatB.id, toolCallId: "tc_b" });
		updateJob(jobB.id, {
			status: "done",
			result: { title: "B", html: "<p>b</p>", tested: true },
		});

		assert.equal((await callDemoRoute(chatB.id, steer.id)).status, 404);
		assert.equal((await callDemoRoute(chatA.id, `steer_${jobB.id}`)).status, 404);
	});

	it("404s missing chats, non-demo steers, failed empty demos, and invalid IDs without throwing", async () => {
		const chat = createChat("Edge cases");
		const visualSteer = buildSubagentSteerFn(
			{ id: "job_vis", kind: "visual", toolCallId: "tc_v" },
			{ svg: "<svg></svg>" },
		);
		const emptyDemoSteer = buildSubagentSteerFn(
			{ id: "job_empty", kind: "demo", toolCallId: "tc_e" },
			{ title: "Empty", html: "", tested: true, notes: "FAILED: boom" },
		);
		saveMessages(chat.id, [visualSteer, emptyDemoSteer]);

		assert.equal((await callDemoRoute("missing_chat", "steer_1")).status, 404);
		assert.equal((await callDemoRoute(chat.id, visualSteer.id)).status, 404);
		assert.equal((await callDemoRoute(chat.id, emptyDemoSteer.id)).status, 404);
		assert.equal((await callDemoRoute("../escape", "steer_1")).status, 404);
		assert.equal((await callDemoRoute(chat.id, "../escape")).status, 404);
	});

	it("403s disallowed Host headers (DNS rebinding guard)", async () => {
		const chat = createChat("Host guard");
		const steer = buildSubagentSteerFn(
			{ id: "job_host", kind: "demo", toolCallId: "tc_h" },
			{ title: "Host", html: "<p>ok</p>", tested: true },
		);
		saveMessages(chat.id, [steer]);

		const bad = await callDemoRoute(chat.id, steer.id, "evil.example:3000");
		assert.equal(bad.status, 403);
		assert.equal(bad.headers.get("cache-control"), "no-store");
		assert.equal(bad.headers.get("x-content-type-options"), "nosniff");

		const localhostSubdomain = await callDemoRoute(chat.id, steer.id, "app.localhost:3000");
		assert.equal(localhostSubdomain.status, 200);
	});
});
