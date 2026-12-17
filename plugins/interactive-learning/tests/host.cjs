// End-to-end Electron check against the curated standalone app.
// Run through run-desktop.mjs after scripts/build-server.mjs.
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "../../..");
const resources = process.env.LH_MODULE_TEST_RESOURCES;
const standalone = resources ? path.join(resources, "server/standalone") : path.join(root, ".next/standalone");
const shell = resources ? path.join(resources, "app.asar") : root;
const home = process.env.LH_MODULE_TEST_PROFILE;
assert.ok(home, "Run this test through run-desktop.mjs");
app.setPath("userData", home);
app.commandLine.appendSwitch("enable-unsafe-swiftshader");
let child;
app.on("window-all-closed", () => {});
async function smoke() {
	const { probeEnv } = await import("../../../scripts/smoke-demo-runtime.mjs");
	const port = await new Promise(resolve => {
		const server = net.createServer();
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
	const origin = "http://127.0.0.1:" + port;
	child = spawn(process.execPath, ["server.js"], {
		cwd: standalone, stdio: "inherit", windowsHide: true,
		env: { ...probeEnv(process.env, home), ELECTRON_RUN_AS_NODE: "1", PORT: String(port), HOSTNAME: "127.0.0.1" },
	});
	for (let i = 0; i < 100; i++) {
		if (child.exitCode !== null) throw Error("Standalone server exited.");
		if (await fetch(origin + "/api/plugins").then(r => r.ok, () => false)) break;
		await delay(200);
	}
	ipcMain.on("lh:ui-preferences:read", event => { event.returnValue = null; });
	ipcMain.handle("lh:subscriptions:control", () => []);
	ipcMain.handle("lh:chatgpt:control", () => ({ connected: false }));
	for (const channel of ["lh:ui-preferences:write", "lh:startup-message:take", "lh:update:get", "lh:zoom:get"]) {
		ipcMain.handle(channel, () => channel === "lh:zoom:get" ? 1 : null);
	}
	const win = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: {
		preload: path.join(shell, "electron/preload.cjs"), backgroundThrottling: false,
	} });
	const wc = win.webContents;
	const run = code => wc.executeJavaScript(code);
	async function until(code) {
		for (let i = 0; i < 100; i++) {
			if (await run("Boolean(" + code + ")")) return;
			await delay(120);
		}
		throw Error(code + " at " + wc.getURL() + " " + (await run("document.body.innerText")).slice(-650));
	}
	await win.loadURL(origin + "/modules");
	await until('document.body.innerText.includes("Open Core plugins")');
	await run('window.__lhPluginWindow.manager.setEnabled("interactive-learning", true).then(() => true)');
	await until('document.querySelector(".il-card")');
	await run('document.querySelector(".il-card").click()');
	await until('document.querySelector(".il-stage canvas")');
	await until('document.querySelector(".il-compare p").textContent.match(/[1-9]\\d* hits/)');
	const click = label => run(`[...document.querySelectorAll(".il-root button")].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
	await click("Electrons");
	await click("Start guided tour");
	await click("Pause");
	await delay(500);
	const links = require(path.join(shell, "electron/module-links.cjs")).moduleLinks();
	links.attach(wc);
	links.receive(["learnharness://modules/unknown"]);
	await until('document.body.innerText.includes("Module not found")');
	links.receive(["learnharness://modules/double-slit"]);
	await until('document.querySelector(".il-guide")?.innerText.includes("Resume")');
	assert.ok(await run('document.querySelector(".il-compare p").innerText.includes("Electrons")'));
	await run("history.back()");
	await until('document.body.innerText.includes("Module not found")');
	await run("history.forward()");
	await until('document.querySelector(".il-stage canvas")');
	const reloaded = new Promise(resolve => wc.once("did-finish-load", resolve));
	wc.reload();
	await reloaded;
	await until('document.querySelector(".il-guide")?.innerText.includes("Resume")');
	await until('document.querySelector(".il-compare p")?.innerText.includes("Electrons")');
	await click("Continue in Practice");
	await until('document.querySelector("[contenteditable=true]")?.innerText.includes("Electrons")');
	assert.ok(!wc.getURL().includes("Electrons"));
	await win.loadURL(origin + "/modules?q=gradient");
	await until('document.querySelector(".il-search")?.value === "gradient"');
	await until('document.body.innerText.includes("Gradient descent")');
	await win.loadURL(origin + "/modules");
	await until('document.querySelector(".il-search")');
	await run('const field = document.querySelector(".il-search"); field.value = "Why do solar eclipses happen?"; field.dispatchEvent(new Event("input"))');
	await until('document.querySelector(".il-root")?.innerText.includes("Continue in Teach")');
	await click("Continue in Teach");
	await until('document.querySelector("[contenteditable=true]")?.innerText.includes("Why do solar eclipses happen?")');
	await run('document.querySelector("[contenteditable=true]").focus(); document.execCommand("selectAll"); document.execCommand("insertText", false, "My edited question")');
	await until('document.querySelector("[contenteditable=true]")?.innerText.includes("My edited question")');
	await win.loadURL(wc.getURL());
	await until('document.querySelector("[contenteditable=true]")');
	assert.equal(await run('document.querySelector("[contenteditable=true]").innerText.trim()'), "");
	const chats = path.join(home, "data", "chats");
	assert.ok(!fs.existsSync(chats) || !fs.readdirSync(chats).some(f => f.endsWith(".json")));
	console.log("Passed disabled → enable → shelf → WebGL → links → history → reload → restored progress → editable Practice and Teach with zero Sessions.");
	win.destroy();
}
async function finish(code) {
	if (child && child.exitCode === null) {
		child.kill();
		await delay(300);
	}
	app.exit(code);
}
app.whenReady().then(smoke).then(() => finish(0), error => { console.error(error); return finish(1); });
