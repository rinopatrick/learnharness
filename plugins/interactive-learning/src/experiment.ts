import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Progress } from "./backend.ts";
import type { Definition } from "./definition.ts";
import { pilot, scenes } from "./catalog.ts";
import { initialSettings, changeSettings, energyEV, newPattern, resetDetector, type Pattern } from "./double-slit.ts";
import { advanceOrbitPosition, orbit } from "./orbit.ts";
import { createScene, paintIntensityCurve, paintPattern, type SceneController, type ScenePlayback } from "./scene.ts";
import { button, el, row, errorText } from "./ui.ts";

interface Opened {
	def: Definition;
	progress: Progress | null;
	revision: number;
	collected: boolean;
	available: boolean[];
}

const SPEEDS = [0.5, 1, 2, 5] as const;

function describe(p: Pattern) {
	return [p.particle === "photon" ? "Photons" : "Electrons", p.wavelengthNm + " nm", p.separationMm.toFixed(2) + " mm",
		"which-path " + (p.whichPath ? "on" : "off"), p.count + " hits"].join(" · ");
}

function formatAngle(value: number) {
	return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export async function experiment(
	ctx: PluginFrontendContext,
	root: HTMLElement,
	signal: AbortSignal,
	moduleId: string | null,
	onDeleted?: () => void,
) {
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
	let revision = data.revision, saving = false, dirty = false, failed = false, deleted = false;
	async function save() {
		if (deleted) return;
		dirty = true;
		if (saving || failed) return;
		saving = true;
		try {
			while (dirty && !deleted) {
				dirty = false;
				revision = await ctx.call<number>("save", { moduleId, revision, progress: structuredClone(state) });
			}
		} catch (e) {
			if (!deleted) {
				failed = true;
				notice.textContent = "Progress could not be saved. " + errorText(e);
			}
		} finally { saving = false; }
	}
	const titleHeading = el("h2", lesson.title);
	const copy = button("Copy link", async () => {
		try {
			await navigator.clipboard.writeText("learnharness://modules/" + moduleId);
			copy.textContent = "Link copied";
		} catch { notice.textContent = "Could not copy this link."; }
	});
	const header = row(titleHeading, copy);
	const managePanel = el("div", "", "il-manage-panel");
	managePanel.hidden = true;
	const timers: ReturnType<typeof setInterval>[] = [];
	function clearTimers() {
		for (const timer of timers) clearInterval(timer);
		timers.length = 0;
	}
	if (moduleId !== pilot.moduleId) {
		let collected = data.collected;
		let activePanel: "rename" | "delete" | null = null;
		const closeManage = () => {
			activePanel = null;
			managePanel.hidden = true;
			managePanel.replaceChildren();
		};
		const toggleCollection = button(collected ? "Remove from collection" : "Add to collection", async () => {
			toggleCollection.disabled = true;
			notice.textContent = "";
			try {
				await ctx.call(collected ? "removeFromCollection" : "add", moduleId);
				collected = !collected;
				toggleCollection.textContent = collected ? "Remove from collection" : "Add to collection";
			} catch (e) {
				notice.textContent = errorText(e);
			} finally {
				toggleCollection.disabled = false;
			}
		});
		const renameBtn = button("Rename", () => {
			if (activePanel === "rename") { closeManage(); return; }
			activePanel = "rename";
			notice.textContent = "";
			const input = el("input", "", "il-inline-input");
			input.type = "text";
			input.maxLength = 100;
			input.value = lesson.title;
			input.setAttribute("aria-label", "Module title");
			const saveTitle = button("Save title", async () => {
				saveTitle.disabled = true;
				notice.textContent = "";
				try {
					const result = await ctx.call<{ title: string }>("rename", { moduleId, title: input.value });
					lesson.title = result.title;
					titleHeading.textContent = result.title;
					closeManage();
				} catch (e) {
					notice.textContent = errorText(e);
					saveTitle.disabled = false;
				}
			}, "il-primary");
			const cancel = button("Cancel", closeManage);
			input.onkeydown = event => {
				if (event.key === "Enter") { event.preventDefault(); saveTitle.click(); }
				else if (event.key === "Escape") { event.preventDefault(); closeManage(); }
			};
			managePanel.replaceChildren(row(input, saveTitle, cancel));
			managePanel.hidden = false;
			input.focus();
			input.select();
		});
		const deleteBtn = button("Delete", () => {
			if (activePanel === "delete") { closeManage(); return; }
			activePanel = "delete";
			notice.textContent = "";
			const confirmDelete = button("Confirm delete", async () => {
				confirmDelete.disabled = true;
				deleted = true;
				notice.textContent = "";
				try {
					await ctx.call("delete", moduleId);
					clearTimers();
					if (onDeleted) onDeleted();
					else {
						root.replaceChildren(el("h2", "Module deleted."));
						if (location.protocol !== "file:") location.assign("/modules");
					}
				} catch (e) {
					deleted = false;
					notice.textContent = errorText(e);
					confirmDelete.disabled = false;
				}
			}, "il-danger");
			const cancel = button("Cancel", closeManage);
			managePanel.replaceChildren(row(el("span", "Delete this module and its saved progress?"), confirmDelete, cancel));
			managePanel.hidden = false;
		}, "il-danger");
		header.append(toggleCollection, renameBtn, deleteBtn);
	}
	root.append(header, managePanel, notice, el("p", lesson.explanation, "il-explanation"));
	if (available.includes(false)) root.append(el("p", "A supporting Source is no longer available or has changed. Your saved experiment is still accessible."));
	const layout = el("div", "", "il-layout"), stage = el("div", "", "il-stage"), controls = el("div", "", "il-controls");
	const views = row(), guide = el("div", "", "il-guide");
	const visual = el("div", "", "il-visual");
	visual.append(views, stage, guide);
	layout.append(visual, controls);
	root.append(layout);
	const live = el("canvas"), frozen = el("canvas");
	const liveCurve = el("canvas", "", "il-curve"), frozenCurve = el("canvas", "", "il-curve");
	const liveLabel = el("p"), frozenLabel = el("p"), readout = el("output");
	const comparison = el("div", "", "il-compare");
	let frozenWrap: HTMLElement | undefined;
	let curveVisible = true;
	if ("detector" in state) {
		for (const canvas of [live, frozen, liveCurve, frozenCurve]) { canvas.width = 900; canvas.height = 400; }
		liveCurve.setAttribute("aria-hidden", "true");
		frozenCurve.setAttribute("aria-hidden", "true");
		for (const [name, label, canvas, curve, isFrozen] of [
			["Live detector", liveLabel, live, liveCurve, false],
			["Previous pattern", frozenLabel, frozen, frozenCurve, true],
		] as const) {
			const figure = el("figure");
			const wrap = el("div", "", "il-canvas-wrap");
			wrap.append(canvas, curve);
			if (isFrozen) frozenWrap = wrap;
			figure.append(el("strong", name), label, wrap);
			comparison.append(figure);
		}
		root.append(comparison);
	}
	const playback: ScenePlayback = { playing: "detector" in state, speed: 1 };
	let syncOrbitSlider: ((value: number) => void) | undefined;
	let setPlaybackState: ((playing: boolean, persistOnPause?: boolean) => void) | undefined;
	let orbitAngle = "position" in state ? state.position : 0;
	let controller: SceneController;
	try {
		controller = createScene(stage, state, {
			screen: "detector" in state ? live : undefined,
			shadow: scene === "shadow",
			playback,
			onOrbitAdvance: "position" in state ? dt => {
				orbitAngle = advanceOrbitPosition(orbitAngle, dt, playback.speed);
				const rounded = Math.round(orbitAngle * 10) / 10;
				state.position = rounded >= 360 ? 0 : rounded;
				syncOrbitSlider?.(state.position);
				updateReadout();
			} : undefined,
		}, signal);
	} catch {
		stage.append(el("p", "The 3D view needs WebGL 2. Your saved progress has been preserved."));
		return;
	}
	const viewButtons: HTMLButtonElement[] = [];
	for (const view of scenes[scene].views) {
		const btn = button(view, () => select(view));
		viewButtons.push(btn);
		views.append(btn);
	}
	views.append(button("Reset view", () => controller.resetView()));
	let labelsVisible = true;
	const labelsBtn = button("Labels", () => {
		labelsVisible = !labelsVisible;
		labelsBtn.setAttribute("aria-pressed", String(labelsVisible));
		controller.setLabelsVisible(labelsVisible);
	});
	labelsBtn.setAttribute("aria-pressed", "true");
	views.append(labelsBtn);
	function updateCurves() {
		if (!("detector" in state)) return;
		paintIntensityCurve(liveCurve, state.detector.active, curveVisible);
		if (state.detector.frozen) paintIntensityCurve(frozenCurve, state.detector.frozen, curveVisible);
		else frozenCurve.getContext("2d")!.clearRect(0, 0, frozenCurve.width, frozenCurve.height);
	}
	if ("detector" in state) {
		const curveBtn = button("Intensity curve", () => {
			curveVisible = !curveVisible;
			curveBtn.setAttribute("aria-pressed", String(curveVisible));
			updateCurves();
		});
		curveBtn.setAttribute("aria-pressed", "true");
		views.append(curveBtn);
	}
	function select(view: string) {
		controller.setView(view);
		for (const btn of viewButtons) btn.setAttribute("aria-pressed", String(btn.textContent === view));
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
	function slider(title: string, value: number, min: number, max: number, step: number, unit: string, commit: (v: number) => void, onManualInput?: () => void) {
		const label = el("label"), range = el("input"), number = el("span");
		Object.assign(range, { type: "range", min, max, step, value });
		function update(display?: number) {
			number.textContent = title + " · " + (display !== undefined ? formatAngle(display) : range.value) + unit;
		}
		update();
		range.oninput = () => {
			onManualInput?.();
			update();
			if ("inclination" in state) {
				commit(range.valueAsNumber);
				updateReadout();
			}
		};
		range.onchange = () => { commit(range.valueAsNumber); updateReadout(); void save(); };
		label.append(number, range);
		controls.append(label);
		return (next: number) => {
			range.value = String(Math.round(next));
			update(next);
		};
	}
	function addPlaybackControls() {
		const playBtn = button(playback.playing ? "Pause simulation" : "Play simulation", () => {
			setPlaybackState?.(!playback.playing, true);
		});
		playBtn.setAttribute("aria-pressed", String(playback.playing));
		setPlaybackState = (nextPlaying: boolean, persistOnPause = false) => {
			if (playback.playing === nextPlaying) return;
			playback.playing = nextPlaying;
			playBtn.textContent = nextPlaying ? "Pause simulation" : "Play simulation";
			playBtn.setAttribute("aria-pressed", String(nextPlaying));
			if (!nextPlaying && persistOnPause) void save();
		};
		const speedGroup = row();
		for (const mult of SPEEDS) {
			const b = button(mult + "×", () => {
				playback.speed = mult;
				for (const child of speedGroup.children) child.setAttribute("aria-pressed", String(child === b));
			});
			b.setAttribute("aria-pressed", String(playback.speed === mult));
			speedGroup.append(b);
		}
		const block = el("div", "", "il-playback");
		block.append(playBtn, speedGroup);
		controls.append(block);
	}
	function updateReadout() {
		if ("detector" in state) {
			const { active, frozen: prev } = state.detector;
			readout.textContent = (active.particle === "photon" ? "Photon energy" : "Electron kinetic energy") +
				" · " + energyEV(active).toPrecision(4) + " eV";
			liveLabel.textContent = describe(active);
			frozenLabel.textContent = prev ? describe(prev) : "Change a setting to freeze a pattern.";
			if (frozenWrap) frozenWrap.hidden = !prev;
			frozen.hidden = !prev;
			if (prev) paintPattern(frozen, prev);
			updateCurves();
		} else {
			const result = orbit(state.inclination, state.position);
			readout.textContent = scene === "shadow" ? (result.hits ? "Shadow reaches Earth" : "Shadow misses Earth") :
				"Visible illuminated fraction · " + (100 * result.illuminated).toFixed(1) + "%";
		}
	}
	controls.append(el("h3", "Experiment"));
	const enabled = (name: string) => lesson.controls.includes(name);
	if ("detector" in state) {
		addPlaybackControls();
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
		if (enabled("position")) addPlaybackControls();
		if (enabled("inclination")) slider("Orbital inclination", state.inclination, 0, 10, 0.1, "°", v => { state.inclination = v; });
		if (enabled("position")) {
			syncOrbitSlider = slider("Orbital position", state.position, 0, 360, 1, "°", v => {
				orbitAngle = v;
				state.position = v;
			}, () => setPlaybackState?.(false));
		}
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
			"Inclination " + state.inclination + "° · Position " + formatAngle(state.position) + "°";
		ctx.app.openDraft({ mode, text: [def.question, observation, readout.textContent].join("\n") });
	}
	root.append(row(button("Continue in Teach", () => handoff("teach")), button("Continue in Practice", () => handoff("practice"))));
	if ("detector" in state) {
		let hitCarry = 0;
		timers.push(setInterval(() => {
			if (document.hidden || !playback.playing || deleted) return;
			hitCarry += playback.speed;
			const add = Math.floor(hitCarry);
			if (add > 0) {
				hitCarry -= add;
				state.detector.active.count += add;
				liveLabel.textContent = describe(state.detector.active);
			}
		}, 50));
		timers.push(setInterval(() => {
			if (!document.hidden && playback.playing && !deleted) void save();
		}, 5000));
	} else if (enabled("position")) {
		timers.push(setInterval(() => {
			if (!document.hidden && playback.playing && !deleted) void save();
		}, 5000));
	}
	signal.addEventListener("abort", clearTimers, { once: true });
	window.addEventListener("pagehide", () => void save(), { signal });
	signal.addEventListener("abort", () => void save(), { once: true });
}
