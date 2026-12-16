import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Progress } from "./backend.ts";
import type { Definition } from "./definition.ts";
import { pilot, scenes } from "./catalog.ts";
import { initialSettings, changeSettings, energyEV, newPattern, resetDetector, type Pattern } from "./double-slit.ts";
import { orbit } from "./orbit.ts";
import { createScene, paintPattern } from "./scene.ts";
import { button, el, row, errorText } from "./ui.ts";

interface Opened {
	def: Definition;
	progress: Progress | null;
	revision: number;
	collected: boolean;
	available: boolean[];
}

function describe(p: Pattern) {
	return [p.particle === "photon" ? "Photons" : "Electrons", p.wavelengthNm + " nm", p.separationMm.toFixed(2) + " mm",
		"which-path " + (p.whichPath ? "on" : "off"), p.count + " hits"].join(" · ");
}

export async function experiment(ctx: PluginFrontendContext, root: HTMLElement, signal: AbortSignal, moduleId: string | null) {
	const data = await ctx.call<Opened | null>("open", moduleId);
	if (signal.aborted) return;
	if (!data || !moduleId) { root.append(el("h2", "Module not found in this profile.")); return; }
	const { def, available } = data;
	const { lesson, scene } = def;
	const tour = data.progress?.tour ?? { status: "free", step: 0 };
	const state: Progress = data.progress ?? (scene === "interference" ?
		{ moduleId, tour, detector: { active: newPattern(initialSettings) } } :
		{ moduleId, tour, inclination: 5, position: 0 });
	const notice = el("p");
	notice.role = "alert";
	let revision = data.revision, saving = false, dirty = false, failed = false;
	async function save() {
		dirty = true;
		if (saving || failed) return;
		saving = true;
		try {
			while (dirty) {
				dirty = false;
				revision = await ctx.call<number>("save", { moduleId, revision, progress: structuredClone(state) });
			}
		} catch (e) {
			failed = true;
			notice.textContent = "Progress could not be saved. " + errorText(e);
		} finally { saving = false; }
	}
	const copy = button("Copy link", async () => {
		try {
			await navigator.clipboard.writeText("learnharness://modules/" + moduleId);
			copy.textContent = "Link copied";
		} catch { notice.textContent = "Could not copy this link."; }
	});
	const header = row(el("h2", lesson.title), copy);
	if (moduleId !== pilot.moduleId && !data.collected) {
		const add = button("Add to collection", async () => {
			add.disabled = true;
			try { await ctx.call("add", moduleId); add.textContent = "In collection"; }
			catch (e) { notice.textContent = errorText(e); add.disabled = false; }
		});
		header.append(add);
	}
	root.append(header, notice, el("p", lesson.explanation, "il-explanation"));
	if (available.includes(false)) root.append(el("p", "A supporting Source is no longer available or has changed. Your saved experiment is still accessible."));
	const layout = el("div", "", "il-layout"), stage = el("div", "", "il-stage"), controls = el("div", "", "il-controls");
	const views = row(), guide = el("div", "", "il-guide");
	const visual = el("div", "", "il-visual");
	visual.append(views, stage, guide);
	layout.append(visual, controls);
	root.append(layout);
	const live = el("canvas"), frozen = el("canvas");
	const liveLabel = el("p"), frozenLabel = el("p"), readout = el("output");
	const comparison = el("div", "", "il-compare");
	if ("detector" in state) {
		for (const canvas of [live, frozen]) { canvas.width = 900; canvas.height = 400; }
		for (const [name, label, canvas] of [["Live detector", liveLabel, live], ["Previous pattern", frozenLabel, frozen]] as const) {
			const figure = el("figure");
			figure.append(el("strong", name), label, canvas);
			comparison.append(figure);
		}
		root.append(comparison);
	}
	let camera: (name: string) => void;
	try {
		camera = createScene(stage, state, "detector" in state ? live : undefined, scene === "shadow", signal);
	} catch {
		stage.append(el("p", "The 3D view needs WebGL 2. Your saved progress has been preserved."));
		return;
	}
	for (const view of scenes[scene].views) views.append(button(view, () => select(view)));
	function select(view: string) {
		camera(view);
		for (const child of views.children) child.setAttribute("aria-pressed", String(child.textContent === view));
	}
	select(tour.status === "playing" ? lesson.tour[tour.step]!.view : "Overview");
	function tourUI() {
		const step = lesson.tour[tour.step]!;
		const action = (label: string, status: typeof tour.status, index: number) => button(label, () => {
			tour.status = status;
			tour.step = index;
			if (status === "playing") select(lesson.tour[index]!.view);
			tourUI();
			void save();
		});
		if (tour.status !== "playing" && tour.status !== "paused") {
			guide.replaceChildren(action("Start guided tour", "playing", 0));
			return;
		}
		const actions = row();
		if (tour.status === "paused") actions.append(action("Resume", "playing", tour.step));
		else actions.append(tour.step + 1 === lesson.tour.length ? action("Finish", "finished", tour.step) :
			action("Next", "playing", tour.step + 1), action("Pause", "paused", tour.step));
		actions.append(action("Skip", "skipped", tour.step));
		guide.replaceChildren(el("p", (tour.step + 1) + " / " + lesson.tour.length + " · " + step.text), actions);
	}
	tourUI();
	function slider(title: string, value: number, min: number, max: number, step: number, unit: string, commit: (v: number) => void) {
		const label = el("label"), range = el("input"), number = el("span");
		Object.assign(range, { type: "range", min, max, step, value });
		function update() { number.textContent = title + " · " + range.value + unit; }
		update();
		range.oninput = () => {
			update();
			if ("inclination" in state) {
				commit(range.valueAsNumber);
				updateReadout();
			}
		};
		range.onchange = () => { commit(range.valueAsNumber); updateReadout(); void save(); };
		label.append(number, range);
		controls.append(label);
	}
	function updateReadout() {
		if ("detector" in state) {
			const { active, frozen: prev } = state.detector;
			readout.textContent = (active.particle === "photon" ? "Photon energy" : "Electron kinetic energy") +
				" · " + energyEV(active).toPrecision(4) + " eV";
			liveLabel.textContent = describe(active);
			frozenLabel.textContent = prev ? describe(prev) : "Change a setting to freeze a pattern.";
			frozen.hidden = !prev;
			if (prev) paintPattern(frozen, prev);
		} else {
			const result = orbit(state.inclination, state.position);
			readout.textContent = scene === "shadow" ? (result.hits ? "Shadow reaches Earth" : "Shadow misses Earth") :
				"Visible illuminated fraction · " + (100 * result.illuminated).toFixed(1) + "%";
		}
	}
	controls.append(el("h3", "Experiment"));
	const enabled = (name: string) => lesson.controls.includes(name);
	if ("detector" in state) {
		const p = state.detector.active;
		if (enabled("particle")) {
			const toggle = row();
			for (const particle of ["photon", "electron"] as const) {
				const b = button(particle === "photon" ? "Photons" : "Electrons", () => {
					state.detector = changeSettings(state.detector, { particle });
					for (const child of toggle.children) child.setAttribute("aria-pressed", String(child === b));
					updateReadout(); void save();
				});
				b.setAttribute("aria-pressed", String(p.particle === particle));
				toggle.append(b);
			}
			controls.append(toggle);
		}
		if (enabled("wavelength")) slider("Wavelength", p.wavelengthNm, 400, 700, 1, " nm", wavelengthNm => {
			state.detector = changeSettings(state.detector, { wavelengthNm });
		});
		if (enabled("separation")) slider("Slit separation", p.separationMm, 0.1, 0.5, 0.01, " mm", separationMm => {
			state.detector = changeSettings(state.detector, { separationMm });
		});
		if (enabled("whichPath")) {
			const label = el("label"), check = el("input");
			check.type = "checkbox";
			check.checked = p.whichPath;
			check.onchange = () => {
				state.detector = changeSettings(state.detector, { whichPath: check.checked });
				updateReadout(); void save();
			};
			label.append(check, " Which-path measurement");
			controls.append(label);
		}
		controls.append(readout, button("Reset", () => { state.detector = resetDetector(state.detector); updateReadout(); void save(); }),
			el("p", "Idealized comparison at equal wavelength. Slit width 0.04 mm · screen distance 1 m · detector width 30 mm. Geometry is enlarged for clarity."));
	} else {
		if (enabled("inclination")) slider("Orbital inclination", state.inclination, 0, 10, 0.1, "°", v => { state.inclination = v; });
		if (enabled("position")) slider("Orbital position", state.position, 0, 360, 1, "°", v => { state.position = v; });
		controls.append(readout, el("p", "Idealized Earth–Moon geometry with parallel sunlight. Sizes and distances are illustrative. At 0° the Moon passes between the Sun and Earth."));
	}
	updateReadout();
	for (const evidence of def.evidence) {
		const ref = el("details");
		ref.append(el("summary", evidence.source), el("strong", "Extracted evidence"), el("p", evidence.statement));
		root.append(ref);
	}
	function handoff(mode: "teach" | "practice") {
		const observation = "detector" in state ? describe(state.detector.active) :
			"Inclination " + state.inclination + "° · Position " + state.position + "°";
		ctx.app.openDraft({ mode, text: [def.question, observation, readout.textContent].join("\n") });
	}
	root.append(row(button("Continue in Teach", () => handoff("teach")), button("Continue in Practice", () => handoff("practice"))));
	if ("detector" in state) {
		const hits = setInterval(() => {
			if (document.hidden) return;
			state.detector.active.count++;
			liveLabel.textContent = describe(state.detector.active);
		}, 50);
		const checkpoint = setInterval(() => { if (!document.hidden) void save(); }, 5000);
		signal.addEventListener("abort", () => {
			clearInterval(hits); clearInterval(checkpoint);
		}, { once: true });
	}
	window.addEventListener("pagehide", () => void save(), { signal });
	signal.addEventListener("abort", () => void save(), { once: true });
}
