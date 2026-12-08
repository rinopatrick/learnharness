import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";

// 1. Isolate ALL paths under a temporary directory BEFORE importing config/stores.
const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-perf-bench-"));
const dataDir = path.join(benchRoot, "data");
const authFile = path.join(benchRoot, "auth.json");
const prevEnv = {
	LH_DATA_DIR: process.env.LH_DATA_DIR,
	LH_AUTH_FILE: process.env.LH_AUTH_FILE,
	HOME: process.env.HOME,
	USERPROFILE: process.env.USERPROFILE,
	OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
};
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;
process.env.HOME = benchRoot;
process.env.USERPROFILE = benchRoot;
process.env.OPENROUTER_API_KEY = "bench-synthetic-key";
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(authFile, "{}");

import type {
	ChatRecord,
	CoverageEntry,
	ExtractionRunUsage,
	GraphChain,
	GraphNode,
	ImageSnapshot,
	JobRecord,
} from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const { CURRENT_CHAT_VERSION, CURRENT_GRAPH_FORMAT_VERSION } = await import("../src/core/contracts.ts");
const { getGraph } = await import("../src/core/graph.ts");
const { projectView } = await import("../src/core/view.ts");
const { DEFAULT_THEME } = await import("../src/core/themes.ts");
const { stores } = await import("../src/server/stores.ts");
const { graphCosts, graphView } = await import("../src/server/graph.ts");
const { recoverStaleJobs, setJobRespawn, setTurnRunner } = await import("../src/server/jobs.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { GET: getChatsRoute } = await import("../app/api/chats/route.ts");
const { Chat } = await import("../components/chat.tsx");
const { ActivityProvider } = await import("../components/activity-dock.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { PluginsProvider, createPluginWindowOwner } = await import("../components/plugins.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { SettingsDialogProvider } = await import("../components/settings/settings-dialog.tsx");
const { SidebarProvider } = await import("../components/sidebar.tsx");
const { installModalDom } = await import("../tests/modal-dom.ts");

// ─── Statistics helpers ──────────────────────────────────────────────────────

interface TimingStats {
	coldMs: number;
	medianMs: number;
	p95Ms: number;
	minMs: number;
	maxMs: number;
	samples: number[];
}

function summarize(samples: number[]): TimingStats {
	const coldMs = samples[0] ?? 0;
	const warm = samples.length > 1 ? samples.slice(1) : samples;
	const sorted = [...warm].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	const medianMs = sorted.length % 2 === 0
		? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
		: (sorted[mid] ?? 0);
	const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
	return {
		coldMs,
		medianMs,
		p95Ms: sorted[p95Idx] ?? 0,
		minMs: sorted[0] ?? 0,
		maxMs: sorted[sorted.length - 1] ?? 0,
		samples,
	};
}

function measureSync(runs: number, fn: () => void): TimingStats {
	const samples: number[] = [];
	for (let i = 0; i < runs; i++) {
		const start = performance.now();
		fn();
		samples.push(performance.now() - start);
	}
	return summarize(samples);
}

async function measureAsync(runs: number, fn: () => Promise<void>): Promise<TimingStats> {
	const samples: number[] = [];
	for (let i = 0; i < runs; i++) {
		const start = performance.now();
		await fn();
		samples.push(performance.now() - start);
	}
	return summarize(samples);
}

function fmtMs(value: number): string {
	return `${value.toFixed(2)} ms`;
}

function dirSizeBytes(dir: string): { files: number; bytes: number } {
	let files = 0;
	let bytes = 0;
	if (!fs.existsSync(dir)) return { files, bytes };
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			const sub = dirSizeBytes(full);
			files += sub.files;
			bytes += sub.bytes;
		} else if (entry.isFile()) {
			files++;
			bytes += fs.statSync(full).size;
		}
	}
	return { files, bytes };
}

// ─── Synthetic Data Generators ───────────────────────────────────────────────

function makeMessages(sessionIdx: number, count: number, rich = false): LhMessage[] {
	const messages: LhMessage[] = [];
	const baseTs = Date.UTC(2026, 9, 1) + sessionIdx * 60_000;
	for (let i = 0; i < count; i++) {
		const id = `m_${sessionIdx}_${i}`;
		const ts = baseTs + i * 1000;
		if (i % 4 === 0) {
			messages.push({
				id,
				role: "user",
				content: [{
					type: "text",
					text: rich
						? `Question ${i}: How does **amortized analysis** apply to dynamic arrays when resizing by $2\\times$?`
						: `Learner turn ${i} in session ${sessionIdx}: please explain concept ${i % 12}.`,
				}],
				timestamp: ts,
			} as LhMessage);
		} else if (i % 4 === 1) {
			const text = rich
				? [
					`### Step ${i}: Potential Method Overview`,
					"",
					`Let $\\Phi(D_i) = 2 \\cdot \\text{size}_i - \\text{cap}_i$. Then the amortized cost is:`,
					"",
					"$$\\hat{c}_i = c_i + \\Phi(D_i) - \\Phi(D_{i-1}) \\le 3$$",
					"",
					"```ts",
					`export function pushDynamic(buf: number[], val: number): number {`,
					`  return buf.push(val);`,
					`}`,
					"```",
					"",
					`- Expansion doubles capacity when full.`,
					`- Each element pays $1$ actual unit + $2$ credit units.`,
				].join("\n")
				: `Assistant explanation ${i} covering topic ${i % 12} with concrete intuition and a short recap.`;
			messages.push({
				id,
				role: "assistant",
				content: [
					...(rich && i % 8 === 1 ? [{ type: "thinking", thinking: `Checking invariants for step ${i} before presenting.` }] : []),
					{ type: "text", text },
					...(i % 12 === 1 ? [{
						type: "toolCall",
						id: `quiz_${sessionIdx}_${i}`,
						name: "quiz",
						arguments: {
							question: `What is the amortized O-bound of push #${i}?`,
							options: [{ label: "O(1)" }, { label: "O(n)" }],
							correctAnswer: "O(1)",
							explanation: "Doubling spreads O(n) copies over Omega(n) pushes.",
							type: "check",
							nodeId: `n_${String((sessionIdx * 10 + i) % 5000).padStart(6, "0")}`,
						},
					}] : []),
				],
				api: "openai-completions",
				provider: "openrouter",
				model: "z-ai/glm-5.3-flash",
				usage: {
					input: 450,
					output: 120,
					cacheRead: 200,
					cacheWrite: 0,
					totalTokens: 770,
					cost: { input: 0.0001, output: 0.0002, cacheRead: 0.00002, cacheWrite: 0, total: 0.00032 },
				},
				stopReason: i % 12 === 1 ? "toolUse" : "stop",
				timestamp: ts,
			} as unknown as LhMessage);
		} else if (i % 4 === 2 && i % 12 === 2) {
			messages.push({
				id,
				role: "toolResult",
				toolCallId: `quiz_${sessionIdx}_${i - 1}`,
				toolName: "quiz",
				content: [{ type: "text", text: "Correct: O(1)" }],
				details: {
					kind: "quiz",
					tool: "quiz",
					questionType: "check",
					questionText: `What is the amortized O-bound of push #${i - 1}?`,
					options: [{ index: 1, label: "O(1)" }, { index: 2, label: "O(n)" }],
					dontKnow: false,
					answers: [{ index: 1, label: "O(1)", value: "O(1)" }],
					thinking: "Doubling gives geometric sum.",
					confidence: 85,
					correct: true,
					correctIndices: [1],
					explanation: "Doubling spreads O(n) copies over Omega(n) pushes.",
					answeredAt: new Date(ts).toISOString(),
				},
				isError: false,
				timestamp: ts,
			} as unknown as LhMessage);
		} else {
			messages.push({
				id,
				role: "assistant",
				content: [{
					type: "text",
					text: rich
						? `Follow-up ${i}: Notice that $\\sum_{k=0}^{\\log_2 n} 2^k = 2n - 1$, confirming linear total work across $n$ insertions.`
						: `Follow-up note ${i} in session ${sessionIdx}.`,
				}],
				api: "openai-completions",
				provider: "openrouter",
				model: "z-ai/glm-5.3-flash",
				usage: {
					input: 500,
					output: 80,
					cacheRead: 300,
					cacheWrite: 0,
					totalTokens: 880,
					cost: { input: 0.0001, output: 0.00015, cacheRead: 0.00003, cacheWrite: 0, total: 0.00028 },
				},
				stopReason: "stop",
				timestamp: ts,
			} as unknown as LhMessage);
		}
	}
	return messages;
}

function makeSnapshotPool(): Array<{ id: string; snapshot: ImageSnapshot }> {
	const pool: Array<{ id: string; snapshot: ImageSnapshot }> = [];
	for (let i = 0; i < 6; i++) {
		// ~112 KB raw -> ~150 KB base64 payload each (~300–450 KB per 2–3 snapshots)
		const raw = Buffer.alloc(112_500, (i * 37 + 17) & 0xff);
		const data = raw.toString("base64");
		const id = createHash("sha256").update(raw).digest("hex");
		pool.push({
			id,
			snapshot: {
				mimeType: "image/png",
				data,
				width: 1024,
				height: 768,
			},
		});
	}
	return pool;
}

function makeExtractions(sessionIdx: number, count: number): ExtractionRunUsage[] {
	const out: ExtractionRunUsage[] = [];
	const base = Date.UTC(2026, 9, 5) + sessionIdx * 100_000;
	for (let i = 0; i < count; i++) {
		out.push({
			startedAt: base + i * 5000,
			at: new Date(base + i * 5000).toISOString(),
			durationMs: 1200 + i * 150,
			stats: { nodes: 4, chains: 2 },
			stages: {
				extractor: {
					model: "openrouter:z-ai/glm-5.3-flash",
					steps: [{ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 400, cacheWriteTokens: 0, reasoningTokens: 0 }],
				},
				auditor: {
					model: "openrouter:z-ai/glm-5.3-flash",
					steps: [{ inputTokens: 900, outputTokens: 180, cacheReadTokens: 200, cacheWriteTokens: 0, reasoningTokens: 0 }],
				},
			},
		});
	}
	return out;
}

function populateSyntheticProfile() {
	const chatsDir = path.join(dataDir, "chats");
	const graphDir = path.join(dataDir, "graph");
	const jobsDir = path.join(dataDir, "jobs");
	fs.mkdirSync(chatsDir, { recursive: true });
	fs.mkdirSync(graphDir, { recursive: true });
	fs.mkdirSync(jobsDir, { recursive: true });

	// Configure strong slot so handleChatRequest runs cleanly
	stores.settingsStore.writeSettings({
		models: {
			strong: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } },
		},
	});

	const snapshotPool = makeSnapshotPool();
	const chatIds: string[] = [];
	let imageChatId = "";
	let plainChatId = "";
	let longChatId = "";
	let longMessages: LhMessage[] = [];

	// 1. 300 sessions:
	// - Session 0: 40 messages WITHOUT imageSnapshots (for Benchmark 5a)
	// - Session 1: 40 messages WITH ~450 KB imageSnapshots (for Benchmark 5b)
	// - Sessions 2..60: 20..80 messages WITH 2-3 imageSnapshots (total 60 snapshot sessions)
	// - Sessions 61..298: 20..80 messages WITHOUT imageSnapshots
	// - Session 299: 200-message rich long session (for Benchmark 6)
	for (let i = 0; i < 300; i++) {
		const id = `chat_bench_${String(i).padStart(3, "0")}`;
		chatIds.push(id);
		const isLong = i === 299;
		const msgCount = isLong ? 200 : i === 0 || i === 1 ? 40 : 20 + ((i * 17) % 61);
		const messages = makeMessages(i, msgCount, isLong);
		if (isLong) {
			longChatId = id;
			longMessages = messages;
		}
		if (i === 0) plainChatId = id;
		if (i === 1) imageChatId = id;

		const hasImages = i >= 1 && i <= 60;
		let imageSnapshots: Record<string, ImageSnapshot> | undefined;
		if (hasImages) {
			const snapCount = i === 1 ? 3 : 2 + (i % 2); // 3 snapshots (~450 KB) on i=1, 2-3 on rest
			imageSnapshots = {};
			for (let k = 0; k < snapCount; k++) {
				const picked = snapshotPool[(i + k) % snapshotPool.length]!;
				imageSnapshots[picked.id] = picked.snapshot;
			}
		}

		const hasExtractions = i < 100;
		const createdAt = new Date(Date.UTC(2026, 9, 1) + i * 3_600_000).toISOString();
		const updatedAt = new Date(Date.UTC(2026, 9, 2) + i * 3_600_000).toISOString();
		const record: ChatRecord = {
			version: CURRENT_CHAT_VERSION,
			id,
			title: isLong ? "Long Transcript Benchmark Session" : `Synthetic Study Session ${i}`,
			createdAt,
			updatedAt,
			messages,
			...(imageSnapshots ? { imageSnapshots } : {}),
			...(hasExtractions ? { extractions: makeExtractions(i, 2 + (i % 3)) } : {}),
			settings: { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } },
		};
		fs.writeFileSync(path.join(chatsDir, `${id}.json`), JSON.stringify(record, null, "\t"), "utf-8");
	}

	// 2. Graph ledgers: 5,000 propositions (~6,500 lines), 2,500 chains, 300 checkpoints, 2,000 coverage
	fs.writeFileSync(
		path.join(graphDir, "format.json"),
		`${JSON.stringify({ version: CURRENT_GRAPH_FORMAT_VERSION }, null, "\t")}\n`,
		"utf-8",
	);

	const nodeLines: string[] = [];
	const nodeIds: string[] = [];
	for (let i = 0; i < 5000; i++) {
		const id = `n_${String(i).padStart(12, "0")}`;
		nodeIds.push(id);
		const birthChat = chatIds[i % chatIds.length]!;
		const node: GraphNode = {
			id,
			name: `Concept ${i}`,
			statement: `Proposition ${i}: Every structured invariant in domain ${i % 25} holds under transformation ${i % 7}.`,
			aliases: [`Concept ${i} phrasing A`],
			createdAt: new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString(),
			provenance: [{ chatId: birthChat, messageId: `m_${i % chatIds.length}_1` }],
		};
		nodeLines.push(JSON.stringify(node));
	}
	// ~1,500 link-append lines merging aliases/provenance across sessions
	for (let i = 0; i < 1500; i++) {
		const targetIdx = (i * 3) % 5000;
		const encounterChat = chatIds[(targetIdx + 7) % chatIds.length]!;
		const linkNode: GraphNode = {
			id: nodeIds[targetIdx]!,
			name: `Concept ${targetIdx}`,
			statement: `Proposition ${targetIdx}: Every structured invariant in domain ${targetIdx % 25} holds under transformation ${targetIdx % 7}.`,
			aliases: [`Concept ${targetIdx} phrasing B-${i}`],
			createdAt: new Date(Date.UTC(2026, 9, 10) + i * 1000).toISOString(),
			provenance: [{ chatId: encounterChat, messageId: `m_${(targetIdx + 7) % chatIds.length}_3` }],
		};
		nodeLines.push(JSON.stringify(linkNode));
	}
	fs.writeFileSync(path.join(graphDir, "nodes.jsonl"), `${nodeLines.join("\n")}\n`, "utf-8");

	const chainLines: string[] = [];
	for (let i = 0; i < 2500; i++) {
		const cChat = chatIds[i % chatIds.length]!;
		const p1 = nodeIds[(i * 2) % 5000]!;
		const p2 = nodeIds[(i * 2 + 1) % 5000]!;
		const conc = nodeIds[(i * 2 + 2) % 5000]!;
		const chain: GraphChain = {
			id: `arg_${String(i).padStart(12, "0")}`,
			premises: i % 3 === 0 ? [p1, p2] : [p1],
			conclusion: conc,
			provenance: [{ chatId: cChat, messageId: `m_${i % chatIds.length}_1` }],
			createdAt: new Date(Date.UTC(2026, 9, 2) + i * 1000).toISOString(),
		};
		chainLines.push(JSON.stringify(chain));
	}
	fs.writeFileSync(path.join(graphDir, "chains.jsonl"), `${chainLines.join("\n")}\n`, "utf-8");

	const sessionLines = chatIds.map((chatId, idx) =>
		JSON.stringify({ chatId, foldedAt: new Date(Date.UTC(2026, 9, 3) + idx * 1000).toISOString() }),
	);
	fs.writeFileSync(path.join(graphDir, "sessions.jsonl"), `${sessionLines.join("\n")}\n`, "utf-8");

	const coverageLines: string[] = [];
	for (let i = 0; i < 2000; i++) {
		const entry: CoverageEntry = {
			chatId: chatIds[i % chatIds.length]!,
			fp: createHash("sha256").update(`cov-${i}`).digest("hex"),
			tokens: 180 + (i % 400),
			foldedAt: new Date(Date.UTC(2026, 9, 4) + i * 1000).toISOString(),
		};
		coverageLines.push(JSON.stringify(entry));
	}
	fs.writeFileSync(path.join(graphDir, "coverage.jsonl"), `${coverageLines.join("\n")}\n`, "utf-8");

	// 3. 2,000 job records spread across the 300 sessions
	const jobKinds = ["research", "demo", "visual", "pdf"] as const;
	for (let i = 0; i < 2000; i++) {
		const id = `job_bench_${String(i).padStart(4, "0")}`;
		const chatId = chatIds[i % chatIds.length]!;
		const ts = new Date(Date.UTC(2026, 9, 2) + i * 1000).toISOString();
		const job: JobRecord = {
			id,
			kind: jobKinds[i % jobKinds.length]!,
			chatId,
			toolCallId: `call_${i}`,
			status: "done",
			activity: "finished",
			createdAt: ts,
			updatedAt: ts,
			result: { brief: `Completed synthetic job ${i}`, sources: [] },
			delivery: { kind: "result", status: "delivered" },
		};
		fs.writeFileSync(path.join(jobsDir, `${id}.json`), JSON.stringify(job, null, "\t"), "utf-8");
	}

	return {
		chatIds,
		plainChatId,
		imageChatId,
		longChatId,
		longMessages,
	};
}

// ─── DOM helper for Benchmark 6 ──────────────────────────────────────────────

async function benchLongChatMountAndStream(chatId: string, messages: LhMessage[]) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const values = new Map<string, string>();
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		innerWidth: 1200,
		innerHeight: 900,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		IntersectionObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
			takeRecords() {
				return [];
			}
		},
		getComputedStyle: (element: HTMLElement) => ({
			columnGap: element.tagName === "HEADER" ? "12" : "4",
			paddingLeft: "12",
			paddingRight: "12",
			flexGrow: element.className.includes("flex-1") ? "1" : "0",
			minWidth: "16",
			marginLeft: "0",
			marginRight: "0",
			getPropertyValue: () => "",
			display: "block",
			visibility: "visible",
			overflowY: "visible",
		}),
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	const restoreModalDom = installModalDom(dom);

	const savedLoc = Object.getOwnPropertyDescriptor(dom.window, "location");
	const savedStorage = Object.getOwnPropertyDescriptor(dom.window, "localStorage");
	const proto = dom.window.HTMLElement.prototype;
	const savedAnim = Object.getOwnPropertyDescriptor(proto, "getAnimations");
	const savedOffsetWidth = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
	const savedFetch = globalThis.fetch;

	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://bench/chat/${chatId}`) });
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (k: string) => values.get(k) ?? null,
			setItem: (k: string, v: string) => values.set(k, v),
			removeItem: (k: string) => values.delete(k),
		},
	});
	Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
	Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return 800; } });
	Object.defineProperty(proto, "clientWidth", { configurable: true, get() { return 800; } });
	Object.defineProperty(proto, "scrollWidth", { configurable: true, get() { return 200; } });
	proto.getBoundingClientRect = function () {
		return { top: 0, bottom: 36, left: 0, right: 80, width: 80, height: 36, x: 0, y: 0, toJSON() {} } as DOMRect;
	};

	let writer!: ReadableStreamDefaultController<Uint8Array>;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			writer = controller;
		},
	});

	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
		if (url === "/api/settings") return Response.json({});
		if (url === `/api/chats/${chatId}`) return Response.json({ id: chatId, messages });
		if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [] });
		if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: true });
		if (url === `/api/chats/${chatId}/stream`) return new Response(stream);
		return Response.json({});
	}) as typeof globalThis.fetch;

	(dom.window as unknown as { __lhPluginWindow?: unknown }).__lhPluginWindow = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [], directory: "/bench-plugins" }),
		importModule: async () => ({ activate() {} }),
		pathname: () => `/chat/${chatId}`,
		navigate() {},
	});

	const router = { bfcacheId: "bench", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const connect = () => ({ close() {}, onOpen() {}, onEvent() {} });
	const tree: ReactNode = (
		<InteractionLayersProvider>
			<AppRouterContext.Provider value={router}>
				<PathnameContext.Provider value={`/chat/${chatId}`}>
					<ServerEventsProvider connect={connect}>
						<PluginsProvider>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<ActivityProvider>
										<SettingsDialogProvider>
											<Chat
												chatId={chatId}
												title="Long Transcript Benchmark Session"
												initialMessages={messages}
												initiallyInFlight
											/>
										</SettingsDialogProvider>
									</ActivityProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</PluginsProvider>
					</ServerEventsProvider>
				</PathnameContext.Provider>
			</AppRouterContext.Provider>
		</InteractionLayersProvider>
	);

	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		const mountStart = performance.now();
		await act(async () => {
			root.render(tree);
		});
		const mountMs = performance.now() - mountStart;

		const partial = { ...fauxAssistantMessage("Streaming chunk 0"), id: "stream-active-201" };
		await act(async () => {
			writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "message_start", message: partial })}\n\n`));
		});

		const chunkSamples: number[] = [];
		let text = "Streaming chunk 0";
		for (let i = 1; i <= 10; i++) {
			text += ` word_${i}`;
			const updated = { ...partial, content: [{ type: "text", text }] };
			const t0 = performance.now();
			await act(async () => {
				writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "message_update", message: updated })}\n\n`));
			});
			chunkSamples.push(performance.now() - t0);
		}
		await act(async () => {
			writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "message_end", message: { ...partial, content: [{ type: "text", text }], stopReason: "stop" } })}\n\ndata: [DONE]\n\n`));
		});

		return {
			mountMs,
			chunkStats: summarize(chunkSamples),
			domNodes: dom.document.querySelectorAll("*").length,
		};
	} finally {
		await act(async () => {
			root.unmount();
		});
		try { writer.close(); } catch {}
		globalThis.fetch = savedFetch;
		if (savedLoc) Object.defineProperty(dom.window, "location", savedLoc); else Reflect.deleteProperty(dom.window, "location");
		if (savedStorage) Object.defineProperty(dom.window, "localStorage", savedStorage); else Reflect.deleteProperty(dom.window, "localStorage");
		if (savedAnim) Object.defineProperty(proto, "getAnimations", savedAnim); else Reflect.deleteProperty(proto, "getAnimations");
		if (savedOffsetWidth) Object.defineProperty(proto, "offsetWidth", savedOffsetWidth); else Reflect.deleteProperty(proto, "offsetWidth");
		restoreModalDom();
		for (const [k, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, k, desc); else Reflect.deleteProperty(globalThis, k);
		}
	}
}

// ─── Main Benchmark Runner ───────────────────────────────────────────────────

async function main() {
	console.log("Populating synthetic large profile under:", dataDir);
	const setupStart = performance.now();
	const fixture = populateSyntheticProfile();
	const setupMs = performance.now() - setupStart;

	const chatsDisk = dirSizeBytes(path.join(dataDir, "chats"));
	const graphDisk = dirSizeBytes(path.join(dataDir, "graph"));
	const jobsDisk = dirSizeBytes(path.join(dataDir, "jobs"));
	const cpus = os.cpus();

	console.log("\n=== Machine & Synthetic Profile ===");
	console.log(`OS: ${os.platform()} ${os.release()} (${os.arch()})`);
	console.log(`CPU: ${cpus[0]?.model ?? "unknown"} (${cpus.length} logical cores)`);
	console.log(`RAM: ${(os.totalmem() / (1024 ** 3)).toFixed(1)} GB`);
	console.log(`Node: ${process.version}`);
	console.log(`Setup elapsed: ${fmtMs(setupMs)}`);
	console.log(`data/chats: ${chatsDisk.files} files, ${(chatsDisk.bytes / (1024 * 1024)).toFixed(2)} MB`);
	console.log(`data/graph: ${graphDisk.files} files, ${(graphDisk.bytes / (1024 * 1024)).toFixed(2)} MB`);
	console.log(`data/jobs:  ${jobsDisk.files} files, ${(jobsDisk.bytes / (1024 * 1024)).toFixed(2)} MB`);

	// 1. listChats & GET /api/chats
	let listCount = 0;
	const listChatsStats = measureSync(6, () => {
		listCount = stores.chatStore.listChats().length;
	});
	assert.equal(listCount, 300);
	console.log(`[bench 1a] listChats: cold=${fmtMs(listChatsStats.coldMs)}, median=${fmtMs(listChatsStats.medianMs)}`);

	const getChatsRouteStats = await measureAsync(6, async () => {
		const res = await getChatsRoute();
		const body = (await res.json()) as { chats: unknown[] };
		assert.equal(body.chats.length, 300);
	});
	console.log(`[bench 1b] GET /api/chats: cold=${fmtMs(getChatsRouteStats.coldMs)}, median=${fmtMs(getChatsRouteStats.medianMs)}`);

	// 2. graphCosts (count chatStore.getChat & chatStore.listChats calls)
	const origGetChat = stores.chatStore.getChat;
	const origListChats = stores.chatStore.listChats;
	let costGetCalls = 0;
	let costListCalls = 0;
	stores.chatStore.getChat = ((id: string) => {
		costGetCalls++;
		return origGetChat(id);
	}) as typeof origGetChat;
	stores.chatStore.listChats = (() => {
		costListCalls++;
		return origListChats();
	}) as typeof origListChats;
	const graphCostsStats = measureSync(6, () => {
		const summary = graphCosts();
		assert.ok(summary.runs.length > 0);
	});
	stores.chatStore.getChat = origGetChat;
	stores.chatStore.listChats = origListChats;
	console.log(`[bench 2] graphCosts: cold=${fmtMs(graphCostsStats.coldMs)}, median=${fmtMs(graphCostsStats.medianMs)}`);

	// 3. getGraph & graphView
	let parsedNodes = 0;
	let parsedChains = 0;
	let parsedEdges = 0;
	const getGraphStats = measureSync(6, () => {
		const g = getGraph(stores.graphStore);
		parsedNodes = g.nodes.length;
		parsedChains = g.chains.length;
	});
	assert.equal(parsedNodes, 5000);
	assert.equal(parsedChains, 2500);
	console.log(`[bench 3a] getGraph: cold=${fmtMs(getGraphStats.coldMs)}, median=${fmtMs(getGraphStats.medianMs)}`);

	const graphViewStats = measureSync(6, () => {
		const v = graphView();
		parsedEdges = v.edges.length;
		assert.equal(v.propositions.length, 5000);
	});
	console.log(`[bench 3b] graphView: cold=${fmtMs(graphViewStats.coldMs)}, median=${fmtMs(graphViewStats.medianMs)}`);

	// 4. listJobs & recoverStaleJobs
	let singleChatJobCount = 0;
	const listJobsStats = measureSync(6, () => {
		singleChatJobCount = stores.jobStore.listJobs(fixture.plainChatId).length;
	});
	console.log(`[bench 4a] listJobs: cold=${fmtMs(listJobsStats.coldMs)}, median=${fmtMs(listJobsStats.medianMs)}`);

	setTurnRunner(async () => 200);
	setJobRespawn(() => {});

	const origListJobs = stores.jobStore.listJobs;
	let sweepListJobsCalls = 0;
	stores.jobStore.listJobs = ((chatId: string) => {
		sweepListJobsCalls++;
		return origListJobs(chatId);
	}) as typeof origListJobs;

	const sweepSamples: number[] = [];
	const tColdStart = performance.now();
	recoverStaleJobs({ bypassThrottle: true });
	const coldSweepMs = performance.now() - tColdStart;
	sweepSamples.push(coldSweepMs);
	const callsPerSweep = sweepListJobsCalls;
	const estJobFileReadsPerSweep = callsPerSweep * jobsDisk.files;

	const extraRuns = coldSweepMs > 20_000 ? 0 : coldSweepMs > 5_000 ? 1 : 2;
	for (let r = 0; r < extraRuns; r++) {
		const t0 = performance.now();
		recoverStaleJobs({ bypassThrottle: true });
		sweepSamples.push(performance.now() - t0);
	}
	const recoverSweepStats = summarize(sweepSamples);
	stores.jobStore.listJobs = origListJobs;
	console.log(`[bench 4b] recoverStaleJobs (${sweepSamples.length} runs): cold=${fmtMs(recoverSweepStats.coldMs)}, median=${fmtMs(recoverSweepStats.medianMs)}`);

	// 5. Store reads & writes of one foreground turn (handleChatRequest)
	async function measureOneTurn(chatId: string) {
		let getChatCalls = 0;
		let getChatMs = 0;
		let saveMessagesCalls = 0;
		let saveMessagesMs = 0;
		let appendTurnUsageCalls = 0;
		let appendTurnUsageMs = 0;

		const origGet = stores.chatStore.getChat;
		const origSave = stores.chatStore.saveMessages;
		const origAppend = stores.chatStore.appendTurnUsage;
		stores.chatStore.getChat = ((id: string) => {
			const t0 = performance.now();
			const res = origGet(id);
			getChatMs += performance.now() - t0;
			getChatCalls++;
			return res;
		}) as typeof origGet;
		stores.chatStore.saveMessages = ((id: string, msgs: LhMessage[]) => {
			const t0 = performance.now();
			origSave(id, msgs);
			saveMessagesMs += performance.now() - t0;
			saveMessagesCalls++;
		}) as typeof origSave;
		stores.chatStore.appendTurnUsage = ((id: string, entry) => {
			const t0 = performance.now();
			origAppend(id, entry);
			appendTurnUsageMs += performance.now() - t0;
			appendTurnUsageCalls++;
		}) as typeof origAppend;

		try {
			const faux = createFauxCore({});
			faux.setResponses([() => fauxAssistantMessage("Synthetic turn reply.")]);
			const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
			const req = new Request("http://bench/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId, input: { type: "text", text: "Summarize this next idea." } }),
			});
			const totalStart = performance.now();
			const res = await handleChatRequest(req, (opts) => createTeacherAgent(undefined, { ...opts, engine }));
			assert.equal(res.status, 200);
			const handle = runningTurn(chatId);
			if (handle) await new Response(handle.subscribe()).text();
			const totalTurnMs = performance.now() - totalStart;
			const fileBytes = fs.statSync(path.join(dataDir, "chats", `${chatId}.json`)).size;
			return {
				fileBytes,
				totalTurnMs,
				getChatCalls,
				getChatMs,
				saveMessagesCalls,
				saveMessagesMs,
				appendTurnUsageCalls,
				appendTurnUsageMs,
				totalStoreIoMs: getChatMs + saveMessagesMs + appendTurnUsageMs,
			};
		} finally {
			stores.chatStore.getChat = origGet;
			stores.chatStore.saveMessages = origSave;
			stores.chatStore.appendTurnUsage = origAppend;
		}
	}

	const turnPlain = await measureOneTurn(fixture.plainChatId);
	console.log(`[bench 5a] turnPlain: total=${fmtMs(turnPlain.totalTurnMs)}, storeIO=${fmtMs(turnPlain.totalStoreIoMs)} (getChat=${turnPlain.getChatCalls})`);
	const turnImages = await measureOneTurn(fixture.imageChatId);
	console.log(`[bench 5b] turnImages: total=${fmtMs(turnImages.totalTurnMs)}, storeIO=${fmtMs(turnImages.totalStoreIoMs)} (getChat=${turnImages.getChatCalls})`);

	// 6. Rendering a 200-message long transcript
	let projectedCount = 0;
	const projectViewStats = measureSync(11, () => {
		const projected = projectView(fixture.longMessages);
		projectedCount = projected.length;
		assert.ok(projectedCount > 0);
	});
	console.log(`[bench 6a] projectView: cold=${fmtMs(projectViewStats.coldMs)}, median=${fmtMs(projectViewStats.medianMs)} (${projectedCount} view msgs)`);

	const router = { bfcacheId: "bench", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	let ssrHtmlBytes = 0;
	const ssrStats = measureSync(6, () => {
		const html = renderToString(
			<AppRouterContext.Provider value={router}>
				<PathnameContext.Provider value={`/chat/${fixture.longChatId}`}>
					<ServerEventsProvider>
						<PluginsProvider>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<ActivityProvider>
										<InteractionLayersProvider>
											<SettingsDialogProvider>
												<Chat
													chatId={fixture.longChatId}
													title="Long Transcript Benchmark Session"
													initialMessages={fixture.longMessages}
													initialConfigured
												/>
											</SettingsDialogProvider>
										</InteractionLayersProvider>
									</ActivityProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</PluginsProvider>
					</ServerEventsProvider>
				</PathnameContext.Provider>
			</AppRouterContext.Provider>,
		);
		ssrHtmlBytes = Buffer.byteLength(html, "utf8");
	});
	console.log(`[bench 6b] ssrChat200: cold=${fmtMs(ssrStats.coldMs)}, median=${fmtMs(ssrStats.medianMs)} (${(ssrHtmlBytes / 1024).toFixed(1)} KB HTML)`);

	const domBench = await benchLongChatMountAndStream(fixture.longChatId, fixture.longMessages);
	console.log(`[bench 6c] domMountChat200: ${fmtMs(domBench.mountMs)} (${domBench.domNodes} DOM nodes)`);
	console.log(`[bench 6d] streamChunkUpdate200: cold=${fmtMs(domBench.chunkStats.coldMs)}, median=${fmtMs(domBench.chunkStats.medianMs)}`);

	// ─── Report ───────────────────────────────────────────────────────────────

	console.log("\n=== Benchmark Results ===");
	console.table([
		{ Path: "1a. chatStore.listChats (300 chats)", Cold: fmtMs(listChatsStats.coldMs), Median: fmtMs(listChatsStats.medianMs), P95: fmtMs(listChatsStats.p95Ms), Notes: `${chatsDisk.files} JSON files (${(chatsDisk.bytes / (1024 * 1024)).toFixed(1)} MB)` },
		{ Path: "1b. GET /api/chats (300 chats)", Cold: fmtMs(getChatsRouteStats.coldMs), Median: fmtMs(getChatsRouteStats.medianMs), P95: fmtMs(getChatsRouteStats.p95Ms), Notes: "listChats + liveness" },
		{ Path: "2. graphCosts (300 chats, 100 w/ extractions)", Cold: fmtMs(graphCostsStats.coldMs), Median: fmtMs(graphCostsStats.medianMs), P95: fmtMs(graphCostsStats.p95Ms), Notes: `getChat calls=${Math.round(costGetCalls / 6)}/run + listChats=${Math.round(costListCalls / 6)}/run (~2N parses)` },
		{ Path: "3a. getGraph (5k nodes, 2.5k chains)", Cold: fmtMs(getGraphStats.coldMs), Median: fmtMs(getGraphStats.medianMs), P95: fmtMs(getGraphStats.p95Ms), Notes: `${parsedNodes} nodes, ${parsedChains} chains` },
		{ Path: "3b. graphView (5k nodes + sessions)", Cold: fmtMs(graphViewStats.coldMs), Median: fmtMs(graphViewStats.medianMs), P95: fmtMs(graphViewStats.p95Ms), Notes: `${parsedEdges} derived edges` },
		{ Path: "4a. jobStore.listJobs (1 chat, 2k dir)", Cold: fmtMs(listJobsStats.coldMs), Median: fmtMs(listJobsStats.medianMs), P95: fmtMs(listJobsStats.p95Ms), Notes: `reads all ${jobsDisk.files} job files; returned ${singleChatJobCount}` },
		{ Path: `4b. recoverStaleJobs (${recoverSweepStats.samples.length} runs)`, Cold: fmtMs(recoverSweepStats.coldMs), Median: fmtMs(recoverSweepStats.medianMs), P95: fmtMs(recoverSweepStats.p95Ms), Notes: `${callsPerSweep} listJobs calls => ~${estJobFileReadsPerSweep.toLocaleString()} job reads/sweep` },
		{ Path: "6a. projectView (200 msgs)", Cold: fmtMs(projectViewStats.coldMs), Median: fmtMs(projectViewStats.medianMs), P95: fmtMs(projectViewStats.p95Ms), Notes: `200 raw -> ${projectedCount} view msgs` },
		{ Path: "6b. SSR renderToString <Chat> (200 msgs)", Cold: fmtMs(ssrStats.coldMs), Median: fmtMs(ssrStats.medianMs), P95: fmtMs(ssrStats.p95Ms), Notes: `${(ssrHtmlBytes / 1024).toFixed(1)} KB HTML` },
		{ Path: "6c. linkedom mount <Chat> (200 msgs)", Cold: fmtMs(domBench.mountMs), Median: fmtMs(domBench.mountMs), P95: fmtMs(domBench.mountMs), Notes: `${domBench.domNodes} DOM nodes` },
		{ Path: "6d. stream chunk update (200 settled msgs)", Cold: fmtMs(domBench.chunkStats.coldMs), Median: fmtMs(domBench.chunkStats.medianMs), P95: fmtMs(domBench.chunkStats.p95Ms), Notes: "10 message_update frames on message #201" },
	]);

	console.log("\n=== Benchmark 5: One Turn Store Reads & Writes (handleChatRequest, faux engine) ===");
	console.table([
		{
			Session: "5a. 40 msgs, no imageSnapshots",
			FileKB: (turnPlain.fileBytes / 1024).toFixed(1),
			TotalTurnMs: fmtMs(turnPlain.totalTurnMs),
			StoreIoMs: fmtMs(turnPlain.totalStoreIoMs),
			getChat: `${turnPlain.getChatCalls} (${fmtMs(turnPlain.getChatMs)})`,
			saveMessages: `${turnPlain.saveMessagesCalls} (${fmtMs(turnPlain.saveMessagesMs)})`,
			appendTurnUsage: `${turnPlain.appendTurnUsageCalls} (${fmtMs(turnPlain.appendTurnUsageMs)})`,
		},
		{
			Session: "5b. 40 msgs + ~450 KB imageSnapshots",
			FileKB: (turnImages.fileBytes / 1024).toFixed(1),
			TotalTurnMs: fmtMs(turnImages.totalTurnMs),
			StoreIoMs: fmtMs(turnImages.totalStoreIoMs),
			getChat: `${turnImages.getChatCalls} (${fmtMs(turnImages.getChatMs)})`,
			saveMessages: `${turnImages.saveMessagesCalls} (${fmtMs(turnImages.saveMessagesMs)})`,
			appendTurnUsage: `${turnImages.appendTurnUsageCalls} (${fmtMs(turnImages.appendTurnUsageMs)})`,
		},
	]);

	console.log("\nRAW_JSON_START");
	console.log(JSON.stringify({
		machine: {
			platform: os.platform(),
			release: os.release(),
			arch: os.arch(),
			cpu: cpus[0]?.model ?? "unknown",
			cores: cpus.length,
			ramGb: Number((os.totalmem() / (1024 ** 3)).toFixed(1)),
			node: process.version,
		},
		dataset: {
			chats: chatsDisk,
			graph: graphDisk,
			jobs: jobsDisk,
			nodes: parsedNodes,
			chains: parsedChains,
			edges: parsedEdges,
		},
		timings: {
			listChats: listChatsStats,
			getChatsRoute: getChatsRouteStats,
			graphCosts: { ...graphCostsStats, getChatCallsPerRun: Math.round(costGetCalls / 6), listChatsCallsPerRun: Math.round(costListCalls / 6) },
			getGraph: getGraphStats,
			graphView: graphViewStats,
			listJobs: listJobsStats,
			recoverStaleJobs: { ...recoverSweepStats, listJobsCallsPerSweep: callsPerSweep, estimatedJobFileReadsPerSweep: estJobFileReadsPerSweep },
			turnPlain,
			turnImages,
			projectView: { ...projectViewStats, projectedCount },
			ssrChat200: { ...ssrStats, htmlBytes: ssrHtmlBytes },
			domMountChat200: { mountMs: domBench.mountMs, domNodes: domBench.domNodes },
			streamChunkUpdate200: domBench.chunkStats,
		},
	}, null, 2));
	console.log("RAW_JSON_END");
}

try {
	await main();
} finally {
	for (const [key, value] of Object.entries(prevEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(benchRoot, { recursive: true, force: true });
}
