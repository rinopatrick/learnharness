import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const REPO_ROOT = process.cwd();
const ELECTRON_DIR = path.join(REPO_ROOT, "electron");

const {
	formatRejectionReason,
	promptStartupFailure,
	waitForPackagedServer,
} = require("../electron/startup-recovery.cjs");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

class MockChild extends EventEmitter {
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	exitCode: number | null = null;
	signalCode: string | null = null;
	connected = true;
	killedSignals: string[] = [];

	kill(signal = "SIGTERM"): boolean {
		this.killedSignals.push(signal);
		if (this.exitCode === null) {
			this.exitCode = 0;
			this.signalCode = signal;
			queueMicrotask(() => this.emit("exit", 0, signal));
		}
		return true;
	}
}

class MockHttpRequest extends EventEmitter {
	socket = Object.assign(new EventEmitter(), { connecting: true, readyState: "opening" });
	destroyed = false;
	destroy(): this {
		this.destroyed = true;
		return this;
	}
}

async function withLoopbackServer(
	handler: http.RequestListener,
	run: (url: string) => Promise<void>,
): Promise<void> {
	const server = http.createServer(handler);
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") {
		server.close();
		throw new Error("Expected TCP address from loopback server");
	}
	try {
		await run(`http://127.0.0.1:${address.port}`);
	} finally {
		server.closeAllConnections?.();
		await new Promise<void>(resolve => server.close(() => resolve()));
	}
}

function controlledStartup() {
	const child = new MockChild();
	const log: string[] = [];
	const requests: Array<{ req: MockHttpRequest; respond: (status: number) => void }> = [];
	const httpModule = {
		get(_url: string, cb: (res: { statusCode: number; resume(): void }) => void) {
			const req = new MockHttpRequest();
			requests.push({ req, respond: statusCode => cb({ statusCode, resume() {} }) });
			return req;
		},
	};
	const waiting = waitForPackagedServer("http://127.0.0.1:45560", child, {
		httpModule, log: (line: string) => log.push(line),
	});
	const { req, respond } = requests[0]!;
	req.emit("socket", req.socket);
	return { child, requests, req, respond, waiting, log };
}

function createWaitHarness({ respondAfterAttempts = Infinity }: { respondAfterAttempts?: number } = {}) {
	let attempts = 0;
	const requests: MockHttpRequest[] = [];
	const httpModule = {
		get(_url: string, cb: (res: { statusCode: number; resume(): void }) => void) {
			attempts++;
			const req = new MockHttpRequest();
			requests.push(req);
			queueMicrotask(() => {
				if (req.destroyed) return;
				if (attempts >= respondAfterAttempts) {
					cb({ statusCode: 200, resume() {} });
				} else {
					const err = new Error("connect ECONNREFUSED 127.0.0.1");
					req.emit("error", err);
				}
			});
			return req;
		},
	};
	return { httpModule, getAttempts: () => attempts, requests };
}

describe("startup-recovery unit behavior", () => {
	it("formats rejection reasons without leaking secrets or arbitrary object keys", () => {
		const secretErr = new Error("Request failed with Bearer secret_token_123 and sk-live_9876543210");
		const errText = formatRejectionReason(secretErr);
		assert.doesNotMatch(errText, /secret_token_123/);
		assert.doesNotMatch(errText, /sk-live_9876543210/);
		assert.match(errText, /\[REDACTED\]/);
		assert.match(errText, /\[REDACTED_KEY\]/);

		const queryText = formatRejectionReason("https://127.0.0.1/?access_token=abc123&LH_DESKTOP_API_SECRET=deadbeef");
		assert.doesNotMatch(queryText, /abc123/);
		assert.doesNotMatch(queryText, /deadbeef/);

		const objText = formatRejectionReason({
			code: "EAUTH",
			message: "Rejected Authorization: Bearer topsecret999",
			apiKey: "sk-never-dump-this-key-123456",
			accessToken: "oauth-should-never-appear",
		});
		assert.match(objText, /\[object Object code=EAUTH\]/);
		assert.doesNotMatch(objText, /sk-never-dump-this-key/);
		assert.doesNotMatch(objText, /oauth-should-never-appear/);
		assert.doesNotMatch(objText, /topsecret999/);
	});

	it("waitForPackagedServer resolves once HTTP responds and stops probing", async () => {
		const child = new MockChild();
		const { httpModule, getAttempts } = createWaitHarness({ respondAfterAttempts: 2 });
		const ok = await waitForPackagedServer("http://127.0.0.1:45555", child, {
			httpModule,
			retryMs: 10,
			timeoutMs: 1000,
		});
		assert.equal(ok, true);
		assert.equal(getAttempts(), 2);
		assert.equal(child.listenerCount("exit"), 0);
		assert.equal(child.listenerCount("error"), 0);
	});

	it("keeps one connected request alive past 30s and opens as soon as Home returns 200", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { child, requests, req, respond, waiting, log } = controlledStartup();
		t.mock.timers.tick(5_600);
		req.socket.emit("connect");
		t.mock.timers.tick(42_600);
		assert.equal(req.destroyed, false);
		assert.equal(requests.length, 1);
		respond(200);
		assert.equal(await waiting, true);
		assert.match(log[0]!, /TCP connected/);
		assert.match(log[1]!, /Home HTTP 200.*ms total/);
		assert.equal(child.listenerCount("exit"), 0);
		assert.equal(req.destroyed, true);
	});

	it("fails at 30s without a connection and removes the pending socket listener", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { req, waiting } = controlledStartup();
		t.mock.timers.tick(29_999);
		assert.equal(req.destroyed, false);
		t.mock.timers.tick(1);
		await assert.rejects(waiting, /accept a connection after 30s/);
		assert.equal(req.socket.listenerCount("connect"), 0);
		assert.equal(req.destroyed, true);
	});

	it("bounds a stalled Home response at 120s total even across reconnections", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { req, requests, child, waiting } = controlledStartup();
		t.mock.timers.tick(29_000);
		req.socket.emit("connect");
		t.mock.timers.tick(60_000);
		req.emit("error", new Error("ECONNRESET"));
		t.mock.timers.tick(200);
		const next = requests[1]!.req;
		next.emit("socket", next.socket);
		next.socket.emit("connect");
		t.mock.timers.tick(30_799);
		assert.equal(next.destroyed, false);
		t.mock.timers.tick(1);
		await assert.rejects(waiting, /serve Home after 120s/);
		assert.equal(next.destroyed, true);
		assert.equal(child.listenerCount("error"), 0);
	});

	it("reports HTTP errors and child exit immediately during a connected wait", async () => {
		const failure = controlledStartup();
		failure.req.socket.emit("connect");
		failure.respond(500);
		await assert.rejects(failure.waiting, /Home returned HTTP 500/);
		assert.equal(failure.req.destroyed, true);
		const crash = controlledStartup();
		crash.req.socket.emit("connect");
		crash.child.emit("exit", 1, null);
		await assert.rejects(crash.waiting, /exited before ready/);
		assert.equal(crash.req.destroyed, true);
	});

	it("keeps a real loopback HTTP connection alive past connectTimeoutMs and ignores body text", async () => {
		let requestCount = 0;
		const child = new MockChild();
		const log: string[] = [];
		await withLoopbackServer((_req, res) => {
			requestCount++;
			let endTimer: NodeJS.Timeout | undefined;
			const startTimer = setTimeout(() => {
				if (res.destroyed || res.writableEnded) return;
				res.writeHead(200, { "Content-Type": "text/html" });
				res.write("<!doctype html><html><body>CANARY_HOME_BODY_SECRET");
				endTimer = setTimeout(() => {
					if (!res.destroyed && !res.writableEnded) res.end("</body></html>");
				}, 100);
			}, 250);
			res.on("close", () => {
				clearTimeout(startTimer);
				if (endTimer) clearTimeout(endTimer);
			});
		}, async (url) => {
			const ok = await waitForPackagedServer(url, child, {
				connectTimeoutMs: 100,
				timeoutMs: 2000,
				log: (line: string) => log.push(line),
			});
			assert.equal(ok, true);
		});
		assert.equal(requestCount, 1);
		assert.ok(log.some(line => /startup: TCP connected in \d+ms, waiting for Home/.test(line)));
		assert.ok(log.some(line => /startup: Home HTTP 200 in \d+ms \(\d+ms total\)/.test(line)));
		assert.doesNotMatch(log.join("\n"), /CANARY_HOME_BODY_SECRET/);
	});

	it("times out a stalled connected loopback server on the serve-Home deadline", async () => {
		const child = new MockChild();
		const log: string[] = [];
		await withLoopbackServer((_req, _res) => {
			// Hold the TCP connection open without sending HTTP headers.
		}, async (url) => {
			await assert.rejects(
				waitForPackagedServer(url, child, {
					connectTimeoutMs: 100,
					timeoutMs: 300,
					log: (line: string) => log.push(line),
				}),
				/Timed out waiting for LearnHarness server to serve Home after 1s/,
			);
		});
		assert.ok(log.some(line => /startup: TCP connected in \d+ms, waiting for Home/.test(line)));
		assert.ok(log.some(line => /startup: failed after \d+ms while waiting for Home/.test(line)));
	});

	it("rejects immediately on a real non-200 HTTP response without logging body text", async () => {
		const child = new MockChild();
		const log: string[] = [];
		await withLoopbackServer((_req, res) => {
			res.writeHead(500, { "Content-Type": "text/plain" });
			res.end("CANARY_500_BODY_SECRET");
		}, async (url) => {
			await assert.rejects(
				waitForPackagedServer(url, child, {
					connectTimeoutMs: 500,
					timeoutMs: 2000,
					log: (line: string) => log.push(line),
				}),
				/LearnHarness Home returned HTTP 500 during startup/,
			);
		});
		assert.ok(log.some(line => /startup: Home HTTP 500/.test(line)));
		assert.doesNotMatch(log.join("\n"), /CANARY_500_BODY_SECRET/);
	});

	it("waitForPackagedServer fails fast when child exits or errors before ready", async () => {
		const alreadyDead = new MockChild();
		alreadyDead.exitCode = 1;
		await assert.rejects(
			waitForPackagedServer("http://127.0.0.1:45556", alreadyDead, { timeoutMs: 5000, retryMs: 50 }),
			/exited before ready/,
		);

		const crashingChild = new MockChild();
		const { httpModule } = createWaitHarness({ respondAfterAttempts: Infinity });
		const startedAt = Date.now();
		setTimeout(() => {
			crashingChild.exitCode = 1;
			crashingChild.emit("exit", 1, null);
		}, 20);
		await assert.rejects(
			waitForPackagedServer("http://127.0.0.1:45557", crashingChild, {
				httpModule,
				timeoutMs: 5000,
				retryMs: 50,
			}),
			/code=1/,
		);
		assert.ok(Date.now() - startedAt < 500, "should fail fast instead of waiting for full 5s deadline");

		const enoentChild = new MockChild();
		setTimeout(() => {
			enoentChild.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
		}, 15);
		await assert.rejects(
			waitForPackagedServer("http://127.0.0.1:45558", enoentChild, {
				httpModule,
				timeoutMs: 5000,
				retryMs: 50,
			}),
			/Failed to start LearnHarness server: spawn ENOENT/,
		);
	});

	it("waitForPackagedServer respects total deadline and AbortSignal cleanup", async () => {
		const child = new MockChild();
		const { httpModule, requests } = createWaitHarness({ respondAfterAttempts: Infinity });
		await assert.rejects(
			waitForPackagedServer("http://127.0.0.1:45559", child, {
				httpModule,
				timeoutMs: 60,
				retryMs: 15,
			}),
			/Timed out waiting for LearnHarness server/,
		);
		assert.equal(child.listenerCount("exit"), 0);
		assert.equal(child.listenerCount("error"), 0);
		assert.ok(requests.length >= 1);

		const abort = new AbortController();
		const slowChild = new MockChild();
		const waiting = waitForPackagedServer("http://127.0.0.1:45560", slowChild, {
			signal: abort.signal,
			httpModule,
			timeoutMs: 5000,
			retryMs: 50,
		});
		abort.abort(new Error("User cancelled"));
		await assert.rejects(waiting, /User cancelled/);
		assert.equal(slowChild.listenerCount("exit"), 0);
	});

	it("promptStartupFailure opens log folder and re-prompts until Retry or Quit", async () => {
		const baseDir = makeTempDir("lh-prompt-");
		const logsDir = path.join(baseDir, "logs");
		const openedPaths: string[] = [];
		const responses = [{ response: 1 }, { response: 0 }];
		let calls = 0;

		const action = await promptStartupFailure({
			dialog: {
				async showMessageBox(opts: { buttons: string[] }) {
					calls++;
					assert.deepEqual(opts.buttons, ["Retry", "Open log folder", "Quit"]);
					return responses.shift()!;
				},
			},
			shell: {
				async openPath(dir: string) {
					openedPaths.push(dir);
					return "";
				},
			},
			logsDir,
			logFilePath: path.join(logsDir, "main.log"),
			error: new Error("Port crashed"),
			isReady: true,
			allowRetry: true,
		});

		assert.equal(action, "retry");
		assert.equal(calls, 2);
		assert.deepEqual(openedPaths, [logsDir]);
		assert.equal(fs.existsSync(logsDir), true);

		const errorBoxCalls: Array<{ title: string; content: string }> = [];
		const unreadyAction = await promptStartupFailure({
			dialog: {
				showErrorBox(title: string, content: string) {
					errorBoxCalls.push({ title, content });
				},
			},
			logsDir,
			logFilePath: path.join(logsDir, "main.log"),
			error: new Error("Early boot crash"),
			isReady: false,
			allowRetry: false,
		});
		assert.equal(unreadyAction, "quit");
		assert.equal(errorBoxCalls.length, 1);
		assert.match(errorBoxCalls[0]!.content, /Early boot crash/);
	});
});

interface MainHarnessOptions {
	launchLink?: string;
	requestSingleInstanceLock?: boolean;
	isReady?: boolean;
	subscriptionsReady?: () => Promise<void>;
	onSpawn: (attempt: number, child: MockChild) => void;
	httpShouldAnswer: (attempt: number) => boolean;
	httpStatus?: (attempt: number) => number;
	onShowMessageBox?: (opts: { title: string; message: string; detail: string; buttons: string[] }) => Promise<{ response: number }>;
}

function loadPackagedElectronMain(options: MainHarnessOptions) {
	const userDataDir = makeTempDir("lh-main-packaged-");
	const resourcesDir = makeTempDir("lh-resources-");
	const serverDir = path.join(resourcesDir, "server", "standalone");
	fs.mkdirSync(serverDir, { recursive: true });
	fs.writeFileSync(path.join(serverDir, "server.js"), "// stub standalone server\n");

	const app = Object.assign(new EventEmitter(), {
		setName() {},
		getPath() { return userDataDir; },
		setPath() {},
		requestSingleInstanceLock: () => options.requestSingleInstanceLock ?? true,
		quitCalls: 0,
		quit() { this.quitCalls++; },
		exitCalls: [] as number[],
		exit(code = 0) { this.exitCalls.push(code); },
		isReady: () => options.isReady ?? true,
		whenReady: () => Promise.resolve(),
		isPackaged: false,
		dock: { hide() {} },
		commandLine: { appendSwitch() {} },
	});

	class MockWebContents extends EventEmitter {
		zoom = 1;
		setWindowOpenHandler() {}
		messages: unknown[][] = [];
		send(...args: unknown[]) { this.messages.push(args); }
		isDestroyed() { return false; }
		getZoomFactor() { return this.zoom; }
		setZoomFactor(z: number) { this.zoom = z; }
		session = {};
	}

	const createdWindows: MockBrowserWindow[] = [];
	class MockBrowserWindow extends EventEmitter {
		static getAllWindows = () => createdWindows.filter((w) => !w.destroyed);
		static fromWebContents = (wc: MockWebContents) => createdWindows.find((w) => w.webContents === wc) ?? null;

		webContents = new MockWebContents();
		destroyed = false;
		loadedUrl: string | null = null;
		shown = false;

		constructor(_opts: unknown) {
			super();
			createdWindows.push(this);
		}
		isDestroyed() { return this.destroyed; }
		setBackgroundColor() {}
		setTitleBarOverlay() {}
		loadURL(url: string) {
			this.loadedUrl = url;
			return Promise.resolve();
		}
		show() { this.shown = true; }
		isMinimized() { return false; }
		restore() {}
		focus() {}
		getBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
		setBounds() {}
	}

	const dialogCalls: Array<{ type: "message" | "error"; payload: unknown }> = [];
	const dialog = {
		async showMessageBox(opts: { title: string; message: string; detail: string; buttons: string[] }) {
			dialogCalls.push({ type: "message", payload: opts });
			if (options.onShowMessageBox) return options.onShowMessageBox(opts);
			return { response: opts.buttons.length - 1 };
		},
		showErrorBox(title: string, content: string) {
			dialogCalls.push({ type: "error", payload: { title, content } });
		},
	};

	const openedFolders: string[] = [];
	const shell = {
		openExternal: async () => {},
		openPath: async (target: string) => {
			openedFolders.push(target);
			return "";
		},
	};

	const ipcMain = Object.assign(new EventEmitter(), { handle() {} });

	const session = {
		defaultSession: {
			webRequest: {
				onBeforeSendHeaders() {},
				onHeadersReceived() {},
			},
			setPermissionRequestHandler() {},
			setPermissionCheckHandler() {},
		},
	};

	const Menu = {
		buildFromTemplate: (t: unknown) => t,
		setApplicationMenu() {},
	};
	const nativeTheme = { themeSource: "system", on() {} };

	const chatgptBroker = {
		closeCalls: 0,
		pauseCalls: 0,
		resumeCalls: 0,
		close() { this.closeCalls++; },
		pause() { this.pauseCalls++; },
		resume() { this.resumeCalls++; },
	};
	const subscriptionBroker = {
		closeCalls: 0,
		pauseCalls: 0,
		resumeCalls: 0,
		close() { this.closeCalls++; },
		pause() { this.pauseCalls++; },
		resume() { this.resumeCalls++; },
	};

	const spawnedChildren: MockChild[] = [];
	const chatgptAttachments: Array<{ child: MockChild; disposed: boolean }> = [];
	const subscriptionAttachments: Array<{ child: MockChild; disposed: boolean }> = [];
	let currentAttempt = 0;

	const mockHttp = {
		get(_url: string, cb: (res: { statusCode: number; resume(): void }) => void) {
			const req = new MockHttpRequest();
			const attempt = currentAttempt;
			queueMicrotask(() => {
				if (req.destroyed) return;
				if (options.httpShouldAnswer(attempt)) {
					const statusCode = options.httpStatus ? options.httpStatus(attempt) : 200;
					cb({ statusCode, resume() {} });
				} else {
					req.emit("error", new Error("connect ECONNREFUSED"));
				}
			});
			return req;
		},
	};

	const mockNet = {
		createServer() {
			return {
				listen(_port: number, _host: string, cb: () => void) { cb(); },
				address: () => ({ port: 43210 }),
				close: (cb: () => void) => cb(),
				on() {},
			};
		},
	};

	const mockChildProcess = {
		spawn() {
			currentAttempt++;
			const child = new MockChild();
			spawnedChildren.push(child);
			options.onSpawn(currentAttempt, child);
			return child;
		},
	};

	const fakeEnv: Record<string, string | undefined> = { ...process.env };
	delete fakeEnv.LH_DEV_URL;

	const fakeProcess = Object.assign(new EventEmitter(), {
		argv: ["electron", path.join(ELECTRON_DIR, "main.cjs"), ...(options.launchLink ? [options.launchLink] : [])],
		env: fakeEnv,
		platform: process.platform,
		execPath: process.execPath,
		resourcesPath: resourcesDir,
		connected: false,
		channel: undefined,
	});

	const mainPath = path.join(ELECTRON_DIR, "main.cjs");
	const startupRecoveryPath = path.join(ELECTRON_DIR, "startup-recovery.cjs");
	let loadedRecoveryModule: unknown = null;

	const customRequire = (fromDir: string) => (id: string) => {
		if (id === "electron") {
			return { app, BrowserWindow: MockBrowserWindow, Menu, ipcMain, nativeTheme, session, shell, dialog };
		}
		if (id === "node:http") return mockHttp;
		if (id === "node:net") return mockNet;
		if (id === "node:child_process") return mockChildProcess;
		if (id === "./startup-recovery.cjs") {
			if (!loadedRecoveryModule) {
				const code = fs.readFileSync(startupRecoveryPath, "utf8");
				const mod = { exports: {} as Record<string, unknown> };
				const fn = vm.runInNewContext(
					`(function(exports, require, module, __filename, __dirname, process) { ${code}\n})`,
					{ URL, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console },
					{ filename: startupRecoveryPath },
				);
				fn(
					mod.exports,
					customRequire(ELECTRON_DIR),
					mod,
					startupRecoveryPath,
					ELECTRON_DIR,
					fakeProcess,
				);
				loadedRecoveryModule = mod.exports;
			}
			return loadedRecoveryModule;
		}
		if (id === "./chatgpt.cjs") {
			return { createChatGPT: () => chatgptBroker, fileStore: () => ({}) };
		}
		if (id === "./chatgpt-ipc.cjs") {
			return {
				attachChatGPTChild: (child: MockChild) => {
					const entry = { child, disposed: false, send() {}, dispose() { entry.disposed = true; } };
					chatgptAttachments.push(entry);
					return entry;
				},
				trustedSender: () => true,
				chatGPTControl: async () => ({}),
			};
		}
		if (id === "./subscriptions.cjs") {
			return {
				createSubscriptions: () => ({
					close: () => subscriptionBroker.close(),
					pause: () => subscriptionBroker.pause(),
					resume: () => subscriptionBroker.resume(),
					ready: options.subscriptionsReady ? options.subscriptionsReady() : Promise.resolve(),
				}),
				loadSubscriptionSDK: async () => {},
			};
		}
		if (id === "./subscription-ipc.cjs") {
			return {
				attachSubscriptionChild: (child: MockChild) => {
					const entry = { child, disposed: false, send() {}, dispose() { entry.disposed = true; } };
					subscriptionAttachments.push(entry);
					return entry;
				},
				subscriptionControl: async () => ({}),
			};
		}
		if (id === "./desktop-entry.cjs") {
			return { repointDesktopEntries() {} };
		}
		if (id.startsWith(".")) {
			return require(path.resolve(fromDir, id));
		}
		return require(id);
	};

	const mainCode = fs.readFileSync(mainPath, "utf8");
	const mainModule = { exports: {} };
	const runner = vm.runInNewContext(
		`(function(exports, require, module, __filename, __dirname, process) { ${mainCode}\n})`,
		{ URL, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console },
		{ filename: mainPath },
	);

	runner(
		mainModule.exports,
		customRequire(ELECTRON_DIR),
		mainModule,
		mainPath,
		ELECTRON_DIR,
		fakeProcess,
	);

	return {
		app,
		ipcMain,
		fakeProcess,
		userDataDir,
		createdWindows,
		dialogCalls,
		openedFolders,
		chatgptBroker,
		subscriptionBroker,
		spawnedChildren,
		chatgptAttachments,
		subscriptionAttachments,
	};
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error("Timed out waiting for packaged harness condition");
		await new Promise((r) => setTimeout(r, 15));
	}
}

describe("real Electron main packaged startup recovery", () => {
	it("delivers only local IDs after renderer discovery on cold, warm and restored launches", async () => {
		const link = "learnharness://modules/";
		const h = loadPackagedElectronMain({ launchLink: link + "double-slit", onSpawn() {}, httpShouldAnswer: () => true });
		await waitUntil(() => h.createdWindows.length === 1);
		const win = h.createdWindows[0]!;
		const sender = win.webContents;
		const messages = () => sender.messages.filter(([channel]) => channel === "lh:module-link");
		h.ipcMain.emit("lh:module-links-ready", { sender: {} });
		assert.deepEqual(messages(), []);
		h.ipcMain.emit("lh:module-links-ready", { sender });
		h.ipcMain.emit("lh:module-links-ready", { sender });
		assert.deepEqual(messages(), [["lh:module-link", "double-slit"]]);
		for (const bad of ["", "../file", "a/b", "a?source=x", "a#b", "%2F", "a\\b"]) {
			h.app.emit("second-instance", {}, ["electron", link + bad]);
		}
		assert.equal(messages().length, 1);
		let restored = false;
		win.isMinimized = () => true;
		win.restore = () => { restored = true; };
		h.app.emit("second-instance", {}, ["electron", link + "draft-2"]);
		assert.ok(restored);
		assert.deepEqual(messages().at(-1), ["lh:module-link", "draft-2"]);
		sender.emit("did-start-navigation", {}, win.loadedUrl, false, true);
		h.app.emit("open-url", { preventDefault() {} }, link + "draft-3");
		assert.equal(messages().length, 2);
		h.ipcMain.emit("lh:module-links-ready", { sender });
		assert.deepEqual(messages().at(-1), ["lh:module-link", "draft-3"]);
		win.destroyed = true;
		sender.emit("destroyed");
		win.emit("closed");
		h.app.emit("second-instance", {}, [link + "draft-4"]);
		const replacement = h.createdWindows[1]!.webContents;
		h.ipcMain.emit("lh:module-links-ready", { sender: replacement });
		assert.deepEqual(replacement.messages.at(-1), ["lh:module-link", "draft-4"]);
	});

	it("recovers via Open log folder then Retry when the second spawn answers HTTP", async () => {
		const dialogSequence = [{ response: 1 }, { response: 0 }];
		const harness = loadPackagedElectronMain({
			onSpawn(attempt, child) {
				if (attempt === 1) {
					setTimeout(() => {
						child.exitCode = 1;
						child.emit("exit", 1, null);
					}, 15);
				}
			},
			httpShouldAnswer: (attempt) => attempt >= 2,
			onShowMessageBox: async (opts) => {
				assert.deepEqual([...opts.buttons], ["Retry", "Open log folder", "Quit"]);
				return dialogSequence.shift()!;
			},
		});

		await waitUntil(() => harness.createdWindows.length === 1);

		assert.equal(harness.spawnedChildren.length, 2);
		assert.equal(harness.dialogCalls.length, 2);
		assert.deepEqual(harness.openedFolders, [path.join(harness.userDataDir, "logs")]);
		assert.equal(harness.app.exitCalls.length, 0);
		assert.equal(harness.chatgptBroker.closeCalls, 0);
		assert.equal(harness.subscriptionBroker.closeCalls, 0);
		assert.equal(harness.chatgptAttachments[0]?.disposed, true);
		assert.equal(harness.chatgptAttachments[1]?.disposed, false);
		assert.equal(harness.subscriptionAttachments[1]?.disposed, false);
		assert.equal(harness.app.listenerCount("before-quit"), 1);

		// A stale delayed exit event from child #1 after child #2 is already active must not
		// dispose child #2's IPC bridge or close the live brokers.
		harness.spawnedChildren[0]!.emit("exit", 1, null);
		assert.equal(harness.chatgptBroker.closeCalls, 0);
		assert.equal(harness.subscriptionBroker.closeCalls, 0);
		assert.equal(harness.chatgptAttachments[1]?.disposed, false);
		assert.equal(harness.subscriptionAttachments[1]?.disposed, false);
	});

	it("cleans up brokers and calls app.exit(1) without opening a window when user selects Quit", async () => {
		const harness = loadPackagedElectronMain({
			onSpawn(_attempt, child) {
				setTimeout(() => {
					child.emit("error", new Error("spawn EACCES"));
				}, 15);
			},
			httpShouldAnswer: () => false,
			onShowMessageBox: async () => ({ response: 2 }),
		});

		await waitUntil(() => harness.app.exitCalls.length === 1);

		assert.deepEqual(harness.app.exitCalls, [1]);
		assert.equal(harness.createdWindows.length, 0);
		assert.equal(harness.dialogCalls.length, 1);
		assert.equal(harness.chatgptBroker.closeCalls, 1);
		assert.equal(harness.subscriptionBroker.closeCalls, 1);
		assert.equal(harness.app.listenerCount("before-quit"), 1);
	});

	it("aborts cleanly on before-quit without showing a dialog or calling app.exit(1)", async () => {
		let abortFired = false;
		const harness = loadPackagedElectronMain({
			onSpawn() {
				setTimeout(() => {
					abortFired = true;
					harness.app.emit("before-quit");
				}, 20);
			},
			httpShouldAnswer: () => false,
		});

		await waitUntil(() => abortFired && harness.app.listenerCount("before-quit") === 1);

		assert.equal(harness.dialogCalls.length, 0);
		assert.equal(harness.app.exitCalls.length, 0);
		assert.equal(harness.createdWindows.length, 0);
		assert.equal(harness.app.listenerCount("before-quit"), 1);
	});

	it("handles fatal startup rejection via main().catch with non-retry dialog and app.exit(1)", async () => {
		const harness = loadPackagedElectronMain({
			isReady: true,
			subscriptionsReady: () => Promise.reject(new Error("Corrupt subscription directory Bearer secret_abc_999")),
			onSpawn() {},
			httpShouldAnswer: () => false,
			onShowMessageBox: async (opts) => {
				assert.deepEqual([...opts.buttons], ["Open log folder", "Quit"]);
				return { response: 1 };
			},
		});

		await waitUntil(() => harness.app.exitCalls.length === 1);

		assert.deepEqual(harness.app.exitCalls, [1]);
		assert.equal(harness.createdWindows.length, 0);
		const logText = fs.readFileSync(path.join(harness.userDataDir, "logs", "main.log"), "utf8");
		assert.match(logText, /fatal startup error/);
		assert.doesNotMatch(logText, /secret_abc_999/);
	});

	it("logs unhandledRejection reasons safely to main.log", async () => {
		const harness = loadPackagedElectronMain({
			onSpawn() {},
			httpShouldAnswer: () => true,
		});

		await waitUntil(() => harness.createdWindows.length === 1);

		harness.fakeProcess.emit("unhandledRejection", new Error("Background failure sk-testsecret123456"));
		const logText = fs.readFileSync(path.join(harness.userDataDir, "logs", "main.log"), "utf8");
		assert.match(logText, /unhandledRejection/);
		assert.doesNotMatch(logText, /sk-testsecret123456/);
		assert.match(logText, /\[REDACTED_KEY\]/);
	});

	it("enters recovery dialog on HTTP 500, terminates first child, and opens window after Retry returns 200", async () => {
		const harness = loadPackagedElectronMain({
			onSpawn() {},
			httpShouldAnswer: () => true,
			httpStatus: (attempt) => (attempt === 1 ? 500 : 200),
			onShowMessageBox: async (opts) => {
				assert.deepEqual([...opts.buttons], ["Retry", "Open log folder", "Quit"]);
				assert.match(opts.detail, /HTTP 500/);
				return { response: 0 };
			},
		});

		await waitUntil(() => harness.createdWindows.length === 1);

		assert.equal(harness.spawnedChildren.length, 2);
		assert.ok(harness.spawnedChildren[0]!.killedSignals.includes("SIGTERM"));
		assert.equal(harness.dialogCalls.length, 1);
		assert.equal(harness.app.exitCalls.length, 0);
		const logText = fs.readFileSync(path.join(harness.userDataDir, "logs", "main.log"), "utf8");
		assert.match(logText, /startup: TCP connected in \d+ms, waiting for Home/);
		assert.match(logText, /startup: Home HTTP 500 in \d+ms \(\d+ms total\)/);
		assert.match(logText, /startup: Home HTTP 200 in \d+ms \(\d+ms total\)/);
	});
});
