import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat, ChatActionsContext, TranscriptRow } from "../components/chat.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { toggleAllDisclosures } from "../components/disclosure-store.ts";
import { JobsContext } from "../components/jobs-context.ts";
import { SessionFigureContext } from "../components/figure-marginalia.tsx";
import { SessionMermaidContext } from "../components/session-overlay.tsx";
import { sessionFindRanges } from "../components/session-find-dom.ts";
import { readSourceText, sourceElements } from "../components/selection-text.ts";
import { PluginSessionTopBarActions } from "../components/plugin-chrome.tsx";
import { sameViewMessage, stabilizeViewMessages } from "../components/transcript-rows.ts";
import { createPluginSessionActionContext } from "../src/core/plugin-view-context.ts";
import type { PluginSurfaceTarget } from "../src/core/plugin-ui.ts";
import {
	DEFAULT_THEME,
	newUserMessage,
	projectView,
	type LhMessage,
	type LhViewMessage,
} from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

describe("transcript-rows structural stabilization", () => {
	it("preserves exact object references for unchanged settled rows across projectView() updates", () => {
		const user1 = newUserMessage("Explain amortized cost.");
		const assistant1: LhMessage = {
			...fauxAssistantMessage([
				{ type: "thinking", thinking: "Check potential method." },
				fauxText("Each operation averages to $O(1)$."),
			]),
			id: "a-settled-1",
		};
		const steer1: LhMessage = {
			id: "steer-1",
			role: "custom",
			customType: "subagent-steer",
			content: "Background research complete.",
			details: {
				jobId: "job-1",
				toolCallId: "tc-1",
				kind: "research",
				result: { brief: "Summary brief", sources: [] },
			},
			display: true,
			timestamp: 100,
		};
		const base: LhMessage[] = [user1, assistant1, steer1];

		const partialStart: LhMessage = { ...fauxAssistantMessage("Chunk 0"), id: "a-active" };
		const view0 = projectView([...base, partialStart], {
			executions: new Map(),
			inFlight: true,
			streamingIds: new Set(["a-active"]),
		});
		const stable0 = stabilizeViewMessages([], view0);
		assert.equal(stable0.length, 4);

		const partialUpdate: LhMessage = { ...fauxAssistantMessage("Chunk 0 chunk 1"), id: "a-active" };
		const view1 = projectView([...base, partialUpdate], {
			executions: new Map(),
			inFlight: true,
			streamingIds: new Set(["a-active"]),
		});
		const stable1 = stabilizeViewMessages(stable0, view1);

		assert.equal(stable1.length, 4);
		assert.strictEqual(stable1[0], stable0[0], "settled user row keeps exact reference");
		assert.strictEqual(stable1[1], stable0[1], "settled assistant row keeps exact reference");
		assert.strictEqual(stable1[2], stable0[2], "settled subagent-steer row keeps exact reference");
		assert.notStrictEqual(stable1[3], stable0[3], "streaming tail row updates reference");
		assert.equal(stable1[3]?.parts[1]?.text, "Chunk 0 chunk 1");

		// Re-projecting identical state should return the exact previous array reference.
		const view1Again = projectView([...base, partialUpdate], {
			executions: new Map(),
			inFlight: true,
			streamingIds: new Set(["a-active"]),
		});
		const stable1Again = stabilizeViewMessages(stable1, view1Again);
		assert.strictEqual(stable1Again, stable1);
	});

	it("detects mutations inside parts/metadata and preserves references across index shifts and shrinks", () => {
		const u1 = newUserMessage("First question");
		const a1: LhMessage = { ...fauxAssistantMessage("First answer"), id: "a1" };
		const u2 = newUserMessage("Second question");
		const a2: LhMessage = { ...fauxAssistantMessage("Second answer"), id: "a2" };
		const steer: LhMessage = {
			id: "steer-inserted",
			role: "custom",
			customType: "subagent-steer",
			content: "Inserted steer",
			details: {
				jobId: "job-2",
				toolCallId: "tc-2",
				kind: "research",
				result: { brief: "Inserted brief", sources: [] },
			},
			display: true,
			timestamp: 200,
		};

		const initial = stabilizeViewMessages([], projectView([u1, a1, u2, a2]));
		assert.equal(initial.length, 4);
		const shifted = stabilizeViewMessages(initial, projectView([u1, steer, a1, u2, a2]));
		assert.equal(shifted.length, 5);
		assert.strictEqual(shifted[0], initial[0], "u1 unchanged");
		assert.strictEqual(shifted[2], initial[1], "a1 preserves reference even after index shift");
		assert.strictEqual(shifted[3], initial[2], "u2 preserves reference even after index shift");
		assert.strictEqual(shifted[4], initial[3], "a2 preserves reference even after index shift");

		// Shrinking list must return shortened array, never stale full array.
		const shrunk = stabilizeViewMessages(shifted, [shifted[0]!, shifted[1]!]);
		assert.equal(shrunk.length, 2);

		// Deep value differences inside metadata/tool parts are detected.
		const editedA1: LhViewMessage = {
			...shifted[2]!,
			parts: shifted[2]!.parts.map((part) => (part.type === "text" ? { ...part, text: "Edited answer" } : part)),
		};
		assert.equal(sameViewMessage(shifted[2]!, editedA1), false);
		const editedSteer: LhViewMessage = {
			...shifted[1]!,
			metadata: { subagentResult: { jobId: "job-2", kind: "research", changed: true } },
		};
		assert.equal(sameViewMessage(shifted[1]!, editedSteer), false);
	});
});

describe("TranscriptRow React.memo behavior", () => {
	it("skips re-rendering settled rows while streaming active row updates, and re-renders only when row-scoped props change", async () => {
		const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
		const fakeStyle = () => ({ getPropertyValue: () => "", animationName: "none", display: "block", visibility: "visible" });
		const globals = {
			window: dom.window,
			self: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			getComputedStyle: fakeStyle,
			requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
			cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		Object.assign(dom.window, {
			getComputedStyle: globals.getComputedStyle,
			requestAnimationFrame: globals.requestAnimationFrame,
			cancelAnimationFrame: globals.cancelAnimationFrame,
		});
		const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
		Object.assign(globalThis, globals);

		const user1 = newUserMessage("First learner prompt.");
		const settledNative: LhMessage = {
			...fauxAssistantMessage([
				{ type: "thinking", thinking: "Settled thought." },
				fauxText("Settled explanation text."),
			]),
			id: "settled-1",
		};
		const user2 = newUserMessage("Follow-up learner prompt.");
		const noop = () => {};
		const chatActions = { chatId: "memo-prof", syncFromServer: async () => {}, sendText: noop, openSetup: noop };
		const mermaidActions = { openMermaid: noop, openFigure: noop, openImage: noop };
		const figureActions = { activeFigureId: null, pinned: true, pinFigureByMatch: noop };
		const jobs: never[] = [];

		let settledRenders = 0;
		let activeRenders = 0;
		let trackedSettledParts: LhViewMessage["parts"] | undefined;
		const instrumentedParts = new WeakSet<object>();
		const instrumentPartsMap = (parts: LhViewMessage["parts"], onRender: () => void) => {
			if (instrumentedParts.has(parts)) return;
			instrumentedParts.add(parts);
			const originalMap = Array.prototype.map;
			Object.defineProperty(parts, "map", {
				configurable: true,
				writable: true,
				value(...args: Parameters<typeof parts.map>) {
					onRender();
					return originalMap.apply(this, args as never);
				},
			});
		};
		const root = createRoot(dom.document.querySelector("#root")!);
		let prevStable: LhViewMessage[] = [];

		const renderFrame = async (activeText: string, sideHistoryKey = "") => {
			const activeNative: LhMessage = { ...fauxAssistantMessage(activeText), id: "active-1" };
			const raw = projectView([user1, settledNative, user2, activeNative], {
				executions: new Map(),
				inFlight: true,
				streamingIds: new Set(["active-1"]),
			});
			const stable = stabilizeViewMessages(prevStable, raw);
			prevStable = stable;
			const settledMsg = stable[1]!;
			const activeMsg = stable[3]!;
			if (!trackedSettledParts) {
				trackedSettledParts = settledMsg.parts;
				instrumentPartsMap(trackedSettledParts, () => { settledRenders++; });
			} else {
				assert.strictEqual(settledMsg.parts, trackedSettledParts);
			}
			instrumentPartsMap(activeMsg.parts, () => { activeRenders++; });
			const settledTextPart = settledMsg.parts.find((part) => part.type === "text")!;
			const activeTextPart = activeMsg.parts.find((part) => part.type === "text")!;
			// Fresh Map objects every render to match Chat's derived Maps.
			const settledAnchors = new Map([[settledTextPart.id!, `message-${settledNative.id}`]]);
			const settledSideEntries = new Map([[settledMsg.parts.length, settledNative.id]]);
			const activeAnchors = new Map([[activeTextPart.id!, `message-${activeNative.id}`]]);
			const activeSideEntries = new Map<number, string>();

			await act(async () => {
				root.render(
					<ChatActionsContext.Provider value={chatActions}>
						<SessionMermaidContext.Provider value={mermaidActions}>
							<SessionFigureContext.Provider value={figureActions}>
								<JobsContext.Provider value={jobs}>
									<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
										<TranscriptRow
											message={settledMsg}
											chatId="memo-prof"
											isOlderRow={true}
											teachDividerStep={null}
											activeMarkdownPartId={undefined}
											rowAnchors={settledAnchors}
											rowSideEntries={settledSideEntries}
											rowSideHistoryKey={sideHistoryKey}
											pendingPluginQuestionId={undefined}
											malformedCalls={undefined}
											malformedDisabled={false}
											malformedReason={undefined}
											pluginProblemSnapshots={undefined}
											onOpenPlan={noop}
											onOpenSideThread={noop}
											onRetryMalformedQuestion={noop}
										/>
										<TranscriptRow
											message={activeMsg}
											chatId="memo-prof"
											isOlderRow={false}
											teachDividerStep={null}
											activeMarkdownPartId={activeTextPart.id}
											rowAnchors={activeAnchors}
											rowSideEntries={activeSideEntries}
											rowSideHistoryKey=""
											pendingPluginQuestionId={undefined}
											malformedCalls={undefined}
											malformedDisabled={false}
											malformedReason={undefined}
											pluginProblemSnapshots={undefined}
											onOpenPlan={noop}
											onOpenSideThread={noop}
											onRetryMalformedQuestion={noop}
										/>
									</AppearanceProvider>
								</JobsContext.Provider>
							</SessionFigureContext.Provider>
						</SessionMermaidContext.Provider>
					</ChatActionsContext.Provider>,
				);
			});
		};

		try {
			let activeText = "Streaming chunk 0";
			await renderFrame(activeText);
			assert.equal(settledRenders, 1, "settled TranscriptRow renders once on mount");
			assert.equal(activeRenders, 1, "active TranscriptRow renders once on mount");

			for (let i = 1; i <= 5; i++) {
				activeText += ` ${i}`;
				await renderFrame(activeText);
			}
			assert.equal(settledRenders, 1, "settled TranscriptRow must not re-render across streaming frames");
			assert.equal(activeRenders, 6, "active TranscriptRow re-renders once per streaming chunk");
			assert.match(dom.document.body.textContent ?? "", /Streaming chunk 0 1 2 3 4 5/);

			// Updating side-chat history key targeting settled row updates only that row.
			await renderFrame(activeText, settledNative.id);
			assert.equal(settledRenders, 2);
			assert.equal(activeRenders, 6);
			const sideBtn = dom.document.querySelector('[data-side-segment-id="settled-1"]');
			assert.equal(sideBtn?.getAttribute("data-has-history"), "true");
		} finally {
			await act(async () => {
				root.unmount();
			});
			for (const [k, desc] of saved) {
				if (desc) Object.defineProperty(globalThis, k, desc);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});
});

describe("Chat settled-row integration under streaming", () => {
	it("preserves settled plugin tool mounts, Find-in-chat, disclosure toggles, anchors, and side-chat history across streaming", async () => {
		const user1 = newUserMessage("Please explain binary search.");
		const quizCall = fauxToolCall("quiz", {
			question: "What is the time complexity?",
			options: [{ label: "O(log n)" }, { label: "O(n)" }],
			correctAnswer: "O(log n)",
			explanation: "Each step halves the interval.",
			type: "check",
		}, { id: "quiz-call-1" });
		const quizResult = {
			id: "quiz-res-1",
			role: "toolResult",
			toolCallId: "quiz-call-1",
			toolName: "quiz",
			content: [{ type: "text", text: "Correct: O(log n)" }],
			details: {
				kind: "quiz",
				tool: "quiz",
				questionType: "check",
				questionText: "What is the time complexity?",
				options: [{ index: 1, label: "O(log n)" }, { index: 2, label: "O(n)" }],
				dontKnow: false,
				answers: [{ index: 1, label: "O(log n)", value: "O(log n)" }],
				thinking: "Interval halves.",
				confidence: 90,
				correct: true,
				correctIndices: [1],
				explanation: "Each step halves the interval.",
				answeredAt: "2026-10-01T00:00:00.000Z",
			},
			isError: false,
			timestamp: 101,
		} as unknown as LhMessage;
		const widgetCall = fauxToolCall("memo_widget", { label: "settled-widget" }, { id: "widget-call-1" });
		const widgetResult = {
			id: "widget-res-1",
			role: "toolResult",
			toolCallId: "widget-call-1",
			toolName: "memo_widget",
			content: [{ type: "text", text: "Widget output" }],
			details: { ok: true },
			isError: false,
			timestamp: 102,
		} as unknown as LhMessage;
		const assistant1: LhMessage = {
			...fauxAssistantMessage([
				{ type: "thinking", thinking: "Settled hidden reasoning note." },
				fauxText("Settled lesson passage on binary search."),
				quizCall,
				widgetCall,
			], { stopReason: "toolUse" }),
			id: "a-settled",
		};
		const user2 = newUserMessage("Now stream the next turn.");
		const initialMessages: LhMessage[] = [user1, assistant1, quizResult, widgetResult, user2];

		let writer!: ReadableStreamDefaultController<Uint8Array>;
		const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
		const frame = (type: string, message: LhMessage) => act(async () => {
			writer.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, message })}\n\n`));
		});

		let widgetMounts = 0;
		let chatRenders = 0;
		let countChatRenders = false;
		const TrackedChat = new Proxy(Chat, {
			apply(target, thisArg, args) {
				if (countChatRenders) chatRenders++;
				return Reflect.apply(target, thisArg, args);
			},
		});
		const savedObservers = {
			ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver"),
			IntersectionObserver: Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver"),
		};
		Object.assign(globalThis, {
			ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
			IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } },
		});

		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			fixture = await mountPluginChrome(
				{
					activate(api) {
						api.registerToolRenderer({
							toolName: "memo_widget",
							mount(container, props) {
								widgetMounts++;
								const span = container.ownerDocument.createElement("span");
								span.setAttribute("data-testid", "settled-plugin-widget");
								span.textContent = String((props.input as { label?: string } | undefined)?.label ?? "");
								container.appendChild(span);
							},
						});
					},
				},
				<TrackedChat chatId="memo-1" title="Memo integration fixture" initialMessages={initialMessages} initiallyInFlight />,
				{
					pathname: "/chat/memo-1",
					prepareDom(dom) {
						const proto = dom.window.HTMLElement.prototype;
						const saved = [
							[dom.window, "location"],
							[dom.window, "localStorage"],
							[dom.window, "getComputedStyle"],
							[globalThis, "getComputedStyle"],
							[proto, "getAnimations"],
							[proto, "offsetWidth"],
						].map(([obj, key]) => ({
							obj: obj as object,
							key: key as string,
							desc: Object.getOwnPropertyDescriptor(obj, key as string),
						}));
						const baseGetComputedStyle = dom.window.getComputedStyle;
						const safeGetComputedStyle = (element: Element, pseudo?: string | null) => {
							const raw = element as { className?: unknown };
							if (typeof raw?.className !== "string") {
								return {
									columnGap: "4",
									paddingLeft: "12",
									paddingRight: "12",
									flexGrow: "0",
									minWidth: "16",
									marginLeft: "0",
									marginRight: "0",
									getPropertyValue: () => "",
									display: "block",
									visibility: "visible",
								} as unknown as CSSStyleDeclaration;
							}
							return baseGetComputedStyle(element, pseudo ?? undefined);
						};
						Object.defineProperty(dom.window, "getComputedStyle", { configurable: true, value: safeGetComputedStyle });
						Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: safeGetComputedStyle });
						const values = new Map<string, string>();
						Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/memo-1") });
						Object.defineProperty(dom.window, "localStorage", {
							configurable: true,
							value: {
								getItem: (k: string) => values.get(k) ?? null,
								setItem: (k: string, v: string) => values.set(k, v),
								removeItem: (k: string) => values.delete(k),
							},
						});
						Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
						Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
						return () => {
							for (const { obj, key, desc } of saved) {
								if (desc) Object.defineProperty(obj, key, desc);
								else Reflect.deleteProperty(obj, key);
							}
						};
					},
					fetch: async (input) => {
						const url = String(input);
						if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
						if (url === "/api/settings") return Response.json({});
						if (url === "/api/chats/memo-1") return Response.json({ id: "memo-1", messages: initialMessages });
						if (url === "/api/chats/memo-1/side-chats") {
							return Response.json({
								threads: [
									{
										id: "side_a-settled",
										anchor: { messageId: "a-settled" },
										messages: [{ id: "sm-1", role: "user", text: "Quick clarification", timestamp: 1 }],
									},
								],
								answering: {},
							});
						}
						if (url === "/api/jobs?chatId=memo-1") return Response.json({ jobs: [], turnInFlight: true });
						if (url === "/api/chats/memo-1/stream") return new Response(stream);
						assert.fail(`Unexpected fixture request: ${url}`);
					},
				},
			);

			const { document } = fixture;
			assert.equal(widgetMounts, 1, "settled plugin tool renderer mounted once");
			assert.equal(document.querySelector('[data-testid="settled-plugin-widget"]')?.textContent, "settled-widget");
			assert.equal(document.querySelector('[data-side-segment-id="a-settled"]')?.getAttribute("data-has-history"), "true");
			assert.equal(document.getElementById("message-a-settled")?.getAttribute("data-source-message-id"), "a-settled");

			// Stream 5 updates on a new active message.
			const partial = { ...fauxAssistantMessage("Arriving **token"), id: "a-active" };
			await frame("message_start", partial);
			let streamed = "Arriving **token";
			countChatRenders = true;
			for (let i = 1; i <= 5; i++) {
				streamed += ` ${i}`;
				await frame("message_update", {
					...partial,
					content: [{ type: "text", text: streamed }],
				});
			}
			countChatRenders = false;
			assert.equal(chatRenders, 5, "Chat must render once per message_update without DockOverlay reserve feedback loops");
			assert.equal(widgetMounts, 1, "settled plugin widget never remounts during streaming");
			assert.equal(sourceElements(document, "a-active")[0]?.querySelector("strong")?.textContent, "token 1 2 3 4 5");

			await frame("message_end", {
				...partial,
				stopReason: "stop" as const,
				content: [{ type: "text", text: streamed }],
			});
			assert.equal(sourceElements(document, "a-active")[0]?.querySelector("strong"), null);
			assert.equal(readSourceText(sourceElements(document, "a-settled")).text, "Settled lesson passage on binary search.");
			assert.equal(readSourceText(sourceElements(document, "a-active")).text, "Arriving **token 1 2 3 4 5");

			// Find-in-chat spans both settled user+assistant rows and newly streamed rows.
			const findRoot = document.querySelector<HTMLElement>("[data-session-find-root]")!;
			assert.equal(sessionFindRanges(findRoot, "binary search").length, 2);
			assert.equal(sessionFindRanges(findRoot, "Settled lesson passage").length, 1);
			assert.equal(sessionFindRanges(findRoot, "token 1 2 3 4 5").length, 1);

			// Disclosure toggle still reaches settled Reasoning blocks inside memoized rows.
			assert.doesNotMatch(document.body.textContent ?? "", /Settled hidden reasoning note/);
			await act(async () => {
				toggleAllDisclosures("agentThinking", false);
			});
			assert.match(document.body.textContent ?? "", /Settled hidden reasoning note/);
			await act(async () => {
				toggleAllDisclosures("agentThinking", false);
			});
		} finally {
			await fixture?.close();
			try { writer.close(); } catch { /* already closed */ }
			for (const [k, desc] of Object.entries(savedObservers)) {
				if (desc) Object.defineProperty(globalThis, k, desc);
				else Reflect.deleteProperty(globalThis, k);
			}
		}
	});

	it("PluginSessionTopBarActions skips readContext and view snapshot capture when no top-bar session plugin is active", async () => {
		const surfaceTarget = Object.freeze({}) as PluginSurfaceTarget;
		const refreshRef = { current: null as (() => void) | null };
		let reads = 0;
		const readContext = () => {
			reads++;
			return createPluginSessionActionContext(
				{ placement: "top-bar", surface: "session", sessionId: "memo-1", kind: "teaching", surfaceTarget },
				() => ({
					sessionId: "memo-1",
					kind: "teaching",
					title: "Session",
					messages: [],
					transcript: [],
					status: "ready",
					reconciliation: "ready",
					busy: false,
					compacting: false,
					phase: "probe",
					contextTokens: null,
					queuedSteers: [],
					composer: { text: "" },
					input: { type: "text", sessionId: "memo-1", sessionKind: "teaching", surfaceTarget, channels: ["content"] },
				}),
			);
		};
		const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
		Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
		let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
		try {
			const headerEl = () => (
				<header>
					<h1 data-plugin-chrome-title>Session</h1>
					<PluginSessionTopBarActions readContext={readContext} captureContext={readContext} refreshRef={refreshRef} />
				</header>
			);
			fixture = await mountPluginChrome({ activate() {} }, headerEl());
			await fixture.render(headerEl());
			assert.equal(reads, 0, "readContext must not run when no top-bar session plugin is placed");
			await fixture.close();
			fixture = undefined;

			fixture = await mountPluginChrome(
				{
					activate(ctx) {
						ctx.registerAction({ id: "run", name: "Run top", run() {} });
						ctx.placeAction({ id: "run", actionId: "run", location: "top-bar", sessions: ["teaching"] });
					},
				},
				headerEl(),
			);
			assert.ok(reads > 0, "readContext runs when a top-bar session placement is active");
			assert.ok(fixture.document.querySelector('[data-plugin-action="fixture/run"]'));
		} finally {
			await fixture?.close();
			if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
			else Reflect.deleteProperty(globalThis, "ResizeObserver");
		}
	});
});
