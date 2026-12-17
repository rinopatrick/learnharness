// Run through run-desktop.mjs after building the standalone payload.
const { app, BrowserWindow, ipcMain } = require("electron");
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
	ipcMain.handle("il-test-call", (_, op, input) => operations.get(op)(input));
	const preload = path.join(dir, "preload.cjs");
	fs.writeFileSync(preload, 'const { contextBridge, ipcRenderer } = require("electron"); contextBridge.exposeInMainWorld("__remoteCall", (op, input) => ipcRenderer.invoke("il-test-call", op, input));');
	const win = new BrowserWindow({ show: false, width: 1280, height: 960, webPreferences: { backgroundThrottling: false, preload } });
	const page = path.join(dir, "test.html");
	fs.writeFileSync(page, '<!doctype html><html><head><link rel="stylesheet" href="' +
		pathToFileURL(path.join(dist, "styles.css")).href + '"></head><body></body></html>');
	await win.loadFile(page, { query: { moduleId: "double-slit" } });
	const errors = [];
	win.webContents.on("console-message", details => {
		if (details.level === "error") errors.push(details.message);
	});
	const run = code => win.webContents.executeJavaScript(code);
	const mountView = async (id, pathname = "/plugins/interactive-learning/explore") => {
		await run(`(async () => {
		document.body.innerHTML = "";
		const plugin = await import(${JSON.stringify(pathToFileURL(path.join(dist, "main.js")).href)});
		window.mount = new AbortController();
		window.saves = [];
		window.drafts = [];
		let view;
		plugin.activate({
			registerView: v => view = v,
			app: { pathname: () => ${JSON.stringify(pathname)}, openDraft: d => drafts.push(d), openView: () => {} },
			call: async (op, input) => {
				if (op === "save" && ${JSON.stringify(id)} === "double-slit") return saves.push(input);
				return await window.__remoteCall(op, input);
			},
		});
		await view.mount(document.body, mount.signal);
		window.clickButton = label => [...document.querySelectorAll("button")].find(b => b.textContent === label).click();
		})()`);
	};
	await mountView("double-slit");
	await new Promise(resolve => setTimeout(resolve, 650));
	assert.equal(await run('document.querySelectorAll(".il-stage canvas").length'), 1, await run("document.body.innerText"));
	// Verify theoretical intensity curve canvases, 3D labels, playback/speed controls, and Reset view.
	assert.equal(await run('document.querySelectorAll(".il-compare canvas.il-curve").length'), 2);
	assert.ok(await run('document.querySelectorAll(".il-stage .il-label").length >= 3'));
	await run('clickButton("Labels")');
	assert.equal(await run('document.querySelector(".il-labels").hidden'), true);
	await run('clickButton("Labels"); clickButton("Intensity curve"); clickButton("Intensity curve"); clickButton("Reset view")');
	await run('clickButton("5×"); clickButton("Pause simulation")');
	const pausedHits = await run('document.querySelector(".il-compare p").textContent');
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('document.querySelector(".il-compare p").textContent'), pausedHits);
	await run('clickButton("Play simulation")');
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
	// Verify orbital playback starts paused, advances position when played, and exposes management buttons.
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Play simulation")'), true);
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Rename")'), true);
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Delete")'), true);
	await run('clickButton("Play simulation")');
	let movedAngle = 0;
	for (let i = 0; i < 20; i++) {
		await new Promise(resolve => setTimeout(resolve, 100));
		movedAngle = await run('Number(document.querySelectorAll("input[type=range]")[1].value)');
		if (movedAngle > 0) break;
	}
	await run('clickButton("Pause simulation")');
	assert.ok(movedAngle > 0, "Expected orbital playback to advance position, got " + movedAngle);
	// Reset angle back to 0° for the eclipse inclination check.
	await run(`const ranges = document.querySelectorAll("input[type=range]");
		ranges[1].value = 0;
		ranges[1].dispatchEvent(new Event("input"));
		ranges[1].dispatchEvent(new Event("change"));
		clickButton("Observer");
		ranges[0].value = 0;
		ranges[0].dispatchEvent(new Event("input"));
		ranges[0].dispatchEvent(new Event("change"));
		document.querySelector("summary").click();`);
	await new Promise(resolve => setTimeout(resolve, 600));
	assert.match(await run("document.body.innerText"), /Shadow reaches Earth/);
	assert.match(await run("document.body.innerText"), /Astronomy.pdf/);
	assert.equal(await run('document.querySelector(".il-stage canvas").width > 0'), true);
	// Test in-module collection toggle and inline rename.
	await run('clickButton("Add to collection")');
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Remove from collection")'), true);
	await run('clickButton("Remove from collection")');
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Add to collection")'), true);
	await run(`clickButton("Rename");
		const titleInput = document.querySelector(".il-inline-input");
		titleInput.value = "Eclipse Orbit Demo";
		clickButton("Save title");`);
	await new Promise(resolve => setTimeout(resolve, 120));
	assert.equal(await run('document.querySelector("h2").textContent'), "Eclipse Orbit Demo");
	await run("mount.abort()");

	// Mount launcher (/modules) and verify collapsible Saved drafts disclosure, card actions, match summary, and Check with model.
	await win.loadFile(page);
	await mountView(null, "/modules");
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('document.querySelector("details.il-drafts")?.open'), false);
	assert.match(await run('document.querySelector("details.il-drafts summary")?.textContent'), /Saved drafts \(1\)/);
	await run('document.querySelector("details.il-drafts summary").click()');
	assert.match(await run('document.querySelector("details.il-drafts").innerText'), /Eclipse Orbit Demo/);
	// Built-in card must not expose management actions; draft card exposes Add/Rename/Delete.
	assert.equal(await run('document.querySelectorAll(".il-card-actions").length'), 1);
	await run('document.querySelector(".il-card-actions button").click()'); // Add to collection
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('document.querySelector("details.il-drafts")'), null);
	// Search an eligible topic -> verify match summary is shown.
	await run('(() => { const s = document.querySelector(".il-search"); s.value = "Why don\'t solar eclipses happen every month?"; s.dispatchEvent(new Event("input")); })()');
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.match(await run('document.querySelector(".il-match-summary")?.textContent ?? ""'), /3D: Orbital shadow · 1 statement in Astronomy\.pdf/);
	// Search an unrecognized topic while imported Sources exist -> verify Check with model button appears and opens review panel.
	await run('(() => { const s = document.querySelector(".il-search"); s.value = "How do steam turbines work?"; s.dispatchEvent(new Event("input")); })()');
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('[...document.querySelectorAll("button")].some(b => b.textContent === "Check with model")'), true);
	await run('clickButton("Check with model")');
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('document.querySelector(".il-review").hidden'), false);
	assert.match(await run('document.querySelector(".il-review").innerText'), /Ask your strong model/);
	await run("mount.abort()");

	// Reopen module and verify inline Delete confirmation removes it cleanly without re-saving on abort.
	await win.loadFile(page, { query: { moduleId } });
	await mountView(moduleId);
	await new Promise(resolve => setTimeout(resolve, 150));
	await run('clickButton("Delete"); clickButton("Confirm delete")');
	await new Promise(resolve => setTimeout(resolve, 150));
	assert.match(await run("document.body.innerText"), /Module deleted/);
	await run("mount.abort()");
	await new Promise(resolve => setTimeout(resolve, 80));
	assert.equal(await operations.get("open")(moduleId), null);

	// Smoke-test all 6 new built-in 3D simulation families in real WebGL.
	const newBuiltIns = [
		{ id: "gradient-descent", expect: /Loss/, extraCheck: async () => {
			await run('clickButton("5×"); clickButton("Play simulation")');
			let text = "";
			for (let i = 0; i < 20; i++) {
				await new Promise(resolve => setTimeout(resolve, 100));
				text = await run('document.querySelector("output").textContent');
				if (/Step [1-9]/.test(text)) break;
			}
			await run('clickButton("Pause simulation")');
			assert.match(text, /Step [1-9]/, "errors=" + JSON.stringify(errors) + " hidden=" + await run('document.hidden'));
		} },
		{ id: "snell-optics", expect: /Refracted/, extraCheck: async () => {
			// Exercise full Predict → Test loop on snell-optics (predict -> lock -> live 3D verify -> reveal -> Discuss in Teach -> persist).
			await run('clickButton("Predict → Test")');
			assert.match(await run('document.querySelector(".il-challenge")?.innerText ?? ""'), /Predict → Test · 1 \/ 3/);
			await run('document.querySelector(".il-choice").click(); clickButton("Lock prediction")');
			assert.match(await run('document.querySelector(".il-challenge-test")?.innerText ?? ""'), /Test in 3D/);
			await run('(() => { const r = document.querySelector("input[type=range]"); r.value = 60; r.dispatchEvent(new Event("input")); r.dispatchEvent(new Event("change")); })()');
			assert.match(await run('document.querySelector("output").textContent'), /Total internal reflection/);
			assert.match(await run('document.querySelector(".il-challenge-result")?.innerText ?? ""'), /Prediction matched!/);
			await run('clickButton("Discuss in Teach")');
			const chDrafts = await run('drafts');
			assert.equal(chDrafts.length, 1);
			assert.equal(chDrafts[0].mode, "teach");
			assert.match(chDrafts[0].text, /Challenge:/);
			await new Promise(resolve => setTimeout(resolve, 120));
			const savedOptics = await operations.get("open")("snell-optics");
			assert.deepEqual(savedOptics.progress?.completedChallenges, ["optics-tir"]);
		} },
		{ id: "vsepr-geometry", expect: /Tetrahedral/, extraCheck: async () => {
			await run('(() => { const r = document.querySelectorAll("input[type=range]")[1]; r.value = 1; r.dispatchEvent(new Event("input")); r.dispatchEvent(new Event("change")); })()');
			assert.match(await run('document.querySelector("output").textContent'), /Seesaw|Trigonal pyramidal/);
		} },
		{ id: "harmonic-oscillator", expect: /Underdamped/, extraCheck: async () => {
			assert.equal(await run('document.querySelectorAll(".il-wave-canvas").length'), 1);
		} },
		{ id: "electric-field", expect: /kN\/C/ },
		{ id: "linear-transforms", expect: /det\(A\)/, extraCheck: async () => {
			await run('clickButton("Reset identity")');
			assert.match(await run('document.querySelector("output").textContent'), /det\(A\) = 1\.00/);
		} },
	];
	for (const sim of newBuiltIns) {
		await win.loadFile(page, { query: { moduleId: sim.id } });
		await mountView(sim.id);
		await new Promise(resolve => setTimeout(resolve, 220));
		assert.equal(await run('document.querySelectorAll(".il-stage canvas").length'), 1, sim.id);
		assert.ok(await run('document.querySelectorAll(".il-stage .il-label").length >= 2'), sim.id);
		assert.match(await run('document.querySelector("output").textContent'), sim.expect, sim.id);
		if (sim.extraCheck) await sim.extraCheck();
		await run("mount.abort()");
	}

	// Verify /modules?q= prefill and Visualize in 3D desktop bridge (selection action, live 3D side panel, graph dialog).
	await win.loadFile(page, { query: { q: "optics" } });
	await mountView(null, "/modules");
	await new Promise(resolve => setTimeout(resolve, 180));
	assert.equal(await run('document.querySelector(".il-search").value'), "optics");
	assert.match(await run("document.body.innerText"), /Snell's law & refraction/);
	await run("mount.abort()");

	await win.loadFile(page);
	const bridgeCheck = await run(`(async () => {
		window.lh = { platform: "win32" };
		document.body.innerHTML = "";
		const plugin = await import(${JSON.stringify(pathToFileURL(path.join(dist, "main.js")).href)});
		let selectionAction, sidePanel, graphAction, openedFullView = null, dialogContent = null;
		const actions = new Map();
		const panelHost = document.createElement("div");
		panelHost.style.width = "420px";
		document.body.append(panelHost);
		let panelCleanup = null;
		const actCtrl = new AbortController();
		const panelCtrl = new AbortController();
		const target = {};
		const ctx = {
			signal: actCtrl.signal,
			registerView: () => () => {},
			registerSidePanel: def => {
				sidePanel = def;
				return {
					open: t => {
						if (!panelCleanup) panelCleanup = def.mount(panelHost, { surface: "session", sessionId: "s1", kind: "teaching", surfaceTarget: t, signal: panelCtrl.signal });
						return { dispose: () => {} };
					},
					dispose: () => {},
				};
			},
			registerAction: a => { actions.set(a.id, a); return () => {}; },
			placeAction: () => () => {},
			registerSelectionAction: a => { selectionAction = a; return () => {}; },
			ui: {
				openDialog: props => {
					const host = document.createElement("div");
					document.body.append(host);
					const c = new AbortController();
					dialogContent = { host, dispose: () => { c.abort(); host.remove(); } };
					props.content(host, c.signal);
					return { update: () => {}, dispose: dialogContent.dispose };
				},
			},
			app: { pathname: () => "/chat/s1", openDraft: () => {}, openView: (_id, q) => { openedFullView = q?.moduleId ?? null; } },
			call: (op, input) => window.__remoteCall(op, input),
		};
		plugin.activate(ctx);
		const visMatch = selectionAction.visible({ text: "Total internal reflection under Snell's law" });
		const visUnrelated = selectionAction.visible({ text: "Ancient Roman poetry" });
		await selectionAction.run({ text: "Total internal reflection under Snell's law", surfaceTarget: target });
		await new Promise(r => setTimeout(r, 260));
		const panelCanvases = panelHost.querySelectorAll(".il-stage canvas").length;
		const panelText = panelHost.innerText;
		// Switch module inside side panel via dropdown and verify WebGL stays single-canvas without leaks.
		const sel = panelHost.querySelector(".il-bridge-select");
		sel.value = "linear-transforms";
		sel.dispatchEvent(new Event("change"));
		await new Promise(r => setTimeout(r, 260));
		const switchedText = panelHost.innerText;
		const switchedCanvases = panelHost.querySelectorAll(".il-stage canvas").length;
		[...panelHost.querySelectorAll("button")].find(b => b.textContent === "Open full view").click();
		panelCtrl.abort();
		await new Promise(r => setTimeout(r, 60));
		const afterAbortCanvases = panelHost.querySelectorAll(".il-stage canvas").length;

		// Test Knowledge Graph rail dialog.
		graphAction = actions.get("visualize-3d-graph");
		graphAction.run({ placement: "graph", surface: "graph" });
		await new Promise(r => setTimeout(r, 180));
		const graphText = dialogContent?.host.innerText ?? "";
		dialogContent?.dispose();
		return { visMatch, visUnrelated, panelCanvases, panelText, switchedText, switchedCanvases, openedFullView, afterAbortCanvases, graphText };
	})()`);
	assert.equal(bridgeCheck.visMatch, true);
	assert.equal(bridgeCheck.visUnrelated, false);
	assert.equal(bridgeCheck.panelCanvases, 1);
	assert.match(bridgeCheck.panelText, /Snell's law/);
	assert.equal(bridgeCheck.switchedCanvases, 1);
	assert.match(bridgeCheck.switchedText, /det\(A\)/);
	assert.equal(bridgeCheck.openedFullView, "linear-transforms");
	assert.equal(bridgeCheck.afterAbortCanvases, 0);
	assert.match(bridgeCheck.graphText, /Built-in 3D simulations/);
	assert.match(bridgeCheck.graphText, /Double-slit experiment/);

	assert.deepEqual(errors, []);
	console.log("Electron WebGL, all 7 built-in 3D families, Predict -> Test, Visualize in 3D bridge, playback, curve, labels, comparison, tour, Practice draft, reset, restore, launcher drafts, rename, collection toggle, and delete passed.");
	win.destroy();
}
app.whenReady().then(smoke).then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
	controller.abort();
	cleanup();
	app.exit(code);
}
