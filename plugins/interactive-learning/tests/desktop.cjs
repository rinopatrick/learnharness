// Run through run-desktop.mjs after building the standalone payload.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const dir = process.env.LH_MODULE_TEST_PROFILE;
assert.ok(dir, "Run this test through run-desktop.mjs");
app.setPath("userData", dir);
app.commandLine.appendSwitch("enable-unsafe-swiftshader");
const dist = path.resolve(__dirname, "../dist");
const backend = require(path.join(dist, "backend.cjs"));
const operations = new Map();
const controller = new AbortController();
const explanation = "The Moon's tilted orbit causes its shadow to miss Earth at most new moons.";
const lesson = {
	title: "Solar eclipses", explanation, components: ["light", "body", "orbit", "shadow"],
	controls: ["inclination", "position"], references: ["E1"],
	tour: [{ view: "Orbit", text: "Change the inclination." }],
};
const cleanup = backend.activate({
	dataDirectory: path.join(dir, "modules"), signal: controller.signal,
	handle: (name, handler) => operations.set(name, handler),
	learning: {
		graph: () => ({ propositions: [
			{ id: "n_1", name: "Orbit", statement: explanation, provenance: [{ chatId: "src_1" }] },
		], chains: [] }),
		listSessions: () => [], readGraphFile: () => [{ id: "src_1", filePath: "Astronomy.pdf", importedAt: "2026-12-15" }],
	},
	inference: {
		catalog: async () => ({ defaults: { model: { id: "test", provider: "fake" } } }),
		complete: async () => ({ stopReason: "stop", content: [{ type: "text", text: JSON.stringify(lesson) }] }),
	},
});
async function smoke() {
	const win = new BrowserWindow({ show: false, width: 1280, height: 960, webPreferences: { backgroundThrottling: false } });
	const page = path.join(dir, "test.html");
	fs.writeFileSync(page, '<!doctype html><html><head><link rel="stylesheet" href="' +
		pathToFileURL(path.join(dist, "styles.css")).href + '"></head><body></body></html>');
	await win.loadFile(page, { query: { moduleId: "double-slit" } });
	const errors = [];
	win.webContents.on("console-message", details => {
		if (details.level === "error") errors.push(details.message);
	});
	const run = code => win.webContents.executeJavaScript(code);
	const mountView = async id => {
		const data = await operations.get("open")(id);
		await run(`(async () => {
		const plugin = await import(${JSON.stringify(pathToFileURL(path.join(dist, "main.js")).href)});
		window.mount = new AbortController();
		window.saves = [];
		window.drafts = [];
		let view;
		plugin.activate({
			registerView: v => view = v,
			app: { pathname: () => "/plugins/interactive-learning/explore", openDraft: d => drafts.push(d) },
			call: async (op, input) => {
				if (op === "open") return ${JSON.stringify(data)};
				if (op === "save") return saves.push(input);
				throw Error(op);
			},
		});
		await view.mount(document.body, mount.signal);
		window.clickButton = label => [...document.querySelectorAll("button")].find(b => b.textContent === label).click();
		})()`);
	};
	await mountView("double-slit");
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(await run('document.querySelectorAll(".il-stage canvas").length'), 1, await run("document.body.innerText"));
	await run('clickButton("Electrons"); clickButton("Start guided tour"); clickButton("Next"); clickButton("Pause")');
	await new Promise(resolve => setTimeout(resolve, 180));
	await run('clickButton("Continue in Practice"); clickButton("Reset"); mount.abort()');
	await new Promise(resolve => setTimeout(resolve, 80));
	const { saves, drafts } = await run("({ saves, drafts })");
	assert.equal(drafts[0].mode, "practice");
	assert.match(drafts[0].text, /Electrons/);
	for (const input of saves) await operations.get("save")(input);
	const reopened = await operations.get("open")("double-slit");
	assert.equal(reopened.progress.tour.status, "paused");
	assert.equal(reopened.progress.tour.step, 1);
	assert.equal(reopened.progress.detector.active.count, 0);
	assert.ok(reopened.progress.detector.frozen.count > 0);
	assert.equal(await run('document.querySelectorAll(".il-stage canvas").length'), 0);
	const review = await operations.get("review")({ question: "Why don't solar eclipses happen every month?" });
	const { moduleId } = await operations.get("submit")({ id: review.id, selected: [] });
	await win.loadFile(page, { query: { moduleId } });
	await mountView(moduleId);
	assert.match(await run("document.body.innerText"), /Shadow misses Earth/);
	await run(`clickButton("Observer");
		const range = document.querySelector("input[type=range]");
		range.value = 0;
		range.dispatchEvent(new Event("input"));
		range.dispatchEvent(new Event("change"));
		document.querySelector("summary").click();`);
	await new Promise(resolve => setTimeout(resolve, 600));
	assert.match(await run("document.body.innerText"), /Shadow reaches Earth/);
	assert.match(await run("document.body.innerText"), /Astronomy.pdf/);
	assert.equal(await run('document.querySelector(".il-stage canvas").width > 0'), true);
	await run("mount.abort()");
	assert.deepEqual(errors, []);
	console.log("Electron WebGL, comparison, tour, Practice draft, reset, restore and generated eclipse passed.");
	win.destroy();
}
app.whenReady().then(smoke).then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
	controller.abort();
	cleanup();
	app.exit(code);
}
