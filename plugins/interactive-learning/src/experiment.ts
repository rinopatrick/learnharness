import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Progress } from "./backend.ts";
import type { Definition } from "./definition.ts";
import { isBuiltIn, scenes, type Scene } from "./catalog.ts";
import { challengesForModule } from "./challenges.ts";
import { initialSettings, changeSettings, energyEV, newPattern, resetDetector, type Pattern } from "./double-slit.ts";
import { advanceOrbitPosition, orbit } from "./orbit.ts";
import type { Tour } from "./progress.ts";
import {
	createScene, paintIntensityCurve, paintOscillatorWaveform, paintPattern,
	type SceneController, type ScenePlayback,
} from "./scene.ts";
import { electricFieldAt, initialFields } from "./sims/fields.ts";
import { gradientMetrics, initialGradient, resetGradientBall, stepGradient, type SurfaceKind } from "./sims/gradient.ts";
import { initialLinear, linearTransform, resetLinearIdentity } from "./sims/linear.ts";
import { clampMolecule, initialMolecule, moleculeGeometry } from "./sims/molecule.ts";
import { initialOptics, refract } from "./sims/optics.ts";
import { initialOscillator, oscillatorMetrics, resetOscillator, stepOscillator } from "./sims/oscillator.ts";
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

function initialState(scene: Scene, moduleId: string, tour: Tour): Progress {
	if (scene === "interference") return { moduleId, tour, detector: { active: newPattern(initialSettings) } };
	if (scene === "shadow" || scene === "phase") return { moduleId, tour, inclination: 5, position: 0 };
	if (scene === "gradient") return initialGradient(moduleId, tour);
	if (scene === "optics") return initialOptics(moduleId, tour);
	if (scene === "molecule") return initialMolecule(moduleId, tour);
	if (scene === "oscillator") return initialOscillator(moduleId, tour);
	if (scene === "fields") return initialFields(moduleId, tour);
	return initialLinear(moduleId, tour);
}

export interface ExperimentOptions {
	compact?: boolean;
	onDeleted?: () => void;
	onOpenFullView?: (moduleId: string) => void;
}

export async function experiment(
	ctx: PluginFrontendContext,
	root: HTMLElement,
	signal: AbortSignal,
	moduleId: string | null,
	onDeletedOrOptions?: (() => void) | ExperimentOptions,
) {
	const options: ExperimentOptions = typeof onDeletedOrOptions === "function" ?
		{ onDeleted: onDeletedOrOptions } : (onDeletedOrOptions ?? {});
	const compact = Boolean(options.compact);
	const onDeleted = options.onDeleted;
	if (compact) root.classList.add("il-compact");
	const data = await ctx.call<Opened | null>("open", moduleId);
	if (signal.aborted) return;
	if (!data || !moduleId) { root.append(el("h2", "Module not found in this profile.")); return; }
	const { def, available } = data;
	const { lesson, scene } = def;
	const tour = data.progress?.tour ?? { status: "free", step: 0 };
	const state: Progress = data.progress ?? initialState(scene, moduleId, tour);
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
	const titleHeading = el(compact ? "h3" : "h2", lesson.title);
	const copy = button("Copy link", async () => {
		try {
			await navigator.clipboard.writeText("learnharness://modules/" + moduleId);
			copy.textContent = "Link copied";
		} catch { notice.textContent = "Could not copy this link."; }
	});
	const header = compact ?
		row(titleHeading, button("Open full view", () => {
			if (options.onOpenFullView) options.onOpenFullView(moduleId);
			else ctx.app.openView("explore", { moduleId });
		}, "il-primary")) :
		row(titleHeading, copy);
	const managePanel = el("div", "", "il-manage-panel");
	managePanel.hidden = true;
	const timers: ReturnType<typeof setInterval>[] = [];
	function clearTimers() {
		for (const timer of timers) clearInterval(timer);
		timers.length = 0;
	}
	if (!compact && !isBuiltIn(moduleId)) {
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
	if (compact) root.append(header, notice);
	else root.append(header, managePanel, notice, el("p", lesson.explanation, "il-explanation"));
	if (available.includes(false)) root.append(el("p", "A supporting Source is no longer available or has changed. Your saved experiment is still accessible."));
	const layout = el("div", "", "il-layout"), stage = el("div", "", "il-stage"), controls = el("div", "", "il-controls");
	const views = row(), guide = el("div", "", "il-guide");
	const visual = el("div", "", "il-visual");
	if (compact) visual.append(views, stage);
	else visual.append(views, stage, guide);
	layout.append(visual, controls);
	root.append(layout);

	const live = el("canvas"), frozen = el("canvas");
	const liveCurve = el("canvas", "", "il-curve"), frozenCurve = el("canvas", "", "il-curve");
	const liveLabel = el("p"), frozenLabel = el("p"), readout = el("output");
	const comparison = el("div", "", "il-compare");
	let frozenWrap: HTMLElement | undefined;
	let curveVisible = true;
	let oscCanvas: HTMLCanvasElement | undefined;
	let oscLabel: HTMLElement | undefined;

	if ("detector" in state) {
		for (const canvas of [live, frozen, liveCurve, frozenCurve]) { canvas.width = 900; canvas.height = 400; }
		liveCurve.setAttribute("aria-hidden", "true");
		frozenCurve.setAttribute("aria-hidden", "true");
		if (!compact) {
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
	} else if ("stiffness" in state) {
		oscCanvas = el("canvas", "", "il-wave-canvas");
		oscCanvas.width = 900;
		oscCanvas.height = 240;
		oscLabel = el("p");
		const panel = el("figure", "", "il-wave-panel");
		panel.append(el("strong", "Displacement vs time (0–10 s)"), oscLabel, oscCanvas);
		root.append(panel);
	}

	const startsPlaying = scene === "interference" || scene === "optics" || scene === "oscillator";
	const playback: ScenePlayback = { playing: startsPlaying, speed: 1 };
	let syncOrbitSlider: ((value: number) => void) | undefined;
	let setPlaybackState: ((playing: boolean, persistOnPause?: boolean) => void) | undefined;
	let orbitAngle = "position" in state ? state.position : 0;
	let gradCarry = 0;

	let controller: SceneController;
	try {
		controller = createScene(stage, state, {
			screen: "detector" in state ? live : undefined,
			shadow: scene === "shadow",
			playback,
			onStep: "position" in state ? dt => {
				orbitAngle = advanceOrbitPosition(orbitAngle, dt, playback.speed);
				const rounded = Math.round(orbitAngle * 10) / 10;
				state.position = rounded >= 360 ? 0 : rounded;
				syncOrbitSlider?.(state.position);
				updateReadout();
			} : "stiffness" in state ? dt => {
				const next = stepOscillator(state, dt * playback.speed);
				state.displacement = next.displacement;
				state.velocity = next.velocity;
				state.elapsed = next.elapsed;
				updateReadout();
			} : "surface" in state ? dt => {
				gradCarry += dt * 4 * playback.speed;
				const steps = Math.floor(gradCarry);
				if (steps > 0) {
					gradCarry -= steps;
					let cur = state;
					for (let i = 0; i < steps; i++) cur = stepGradient(cur);
					Object.assign(state, cur);
					updateReadout();
				}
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
	if ("detector" in state && !compact) {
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
	const moduleChallenges = challengesForModule(scene, lesson.controls);
	let challengeActive = false;
	let challengeIndex = 0;
	let challengePhase: "predict" | "testing" | "revealed" = "predict";
	let selectedChoice: number | null = null;
	let matchedPrediction = false;

	function openChallenge(index?: number) {
		if (!moduleChallenges.length) return;
		if (tour.status === "playing") {
			tour.status = "paused";
			void save();
		}
		const done = new Set(state.completedChallenges ?? []);
		if (index !== undefined) challengeIndex = index;
		else {
			const firstOpen = moduleChallenges.findIndex(c => !done.has(c.id));
			challengeIndex = firstOpen >= 0 ? firstOpen : 0;
		}
		challengeActive = true;
		challengePhase = "predict";
		selectedChoice = null;
		matchedPrediction = false;
		const ch = moduleChallenges[challengeIndex];
		if (ch?.view && scenes[scene].views.includes(ch.view)) select(ch.view);
		renderGuide();
	}

	function checkChallengeVerification() {
		if (!challengeActive || challengePhase !== "testing") return;
		const ch = moduleChallenges[challengeIndex];
		if (!ch || !ch.verify(state)) return;
		challengePhase = "revealed";
		matchedPrediction = selectedChoice === ch.correctIndex;
		const existing = state.completedChallenges ?? [];
		if (!existing.includes(ch.id)) {
			state.completedChallenges = [...existing, ch.id];
			void save();
		}
		renderGuide();
	}

	function challengeButtonLabel() {
		const done = state.completedChallenges?.length ?? 0;
		return done > 0 ? `Predict → Test (${done}/${moduleChallenges.length})` : "Predict → Test";
	}

	function renderGuide() {
		if (challengeActive && moduleChallenges.length) {
			const ch = moduleChallenges[challengeIndex]!;
			const done = state.completedChallenges ?? [];
			const isDone = done.includes(ch.id);
			const card = el("section", "", "il-challenge");
			const head = row(
				el("strong", `Predict → Test · ${challengeIndex + 1} / ${moduleChallenges.length}`),
				el("small", `${done.length} / ${moduleChallenges.length} completed` + (isDone ? " · Done" : "")),
				button("Close", () => { challengeActive = false; renderGuide(); }),
			);
			head.classList.add("il-challenge-head");
			card.append(head, el("p", ch.prompt, "il-challenge-prompt"));

			if (challengePhase === "predict") {
				const choices = el("div", "", "il-choices");
				const lockBtn = button("Lock prediction", () => {
					if (selectedChoice === null) return;
					challengePhase = "testing";
					renderGuide();
					checkChallengeVerification();
				}, "il-primary");
				lockBtn.disabled = selectedChoice === null;
				ch.choices.forEach((choiceText, idx) => {
					const opt = button(choiceText, () => {
						selectedChoice = idx;
						lockBtn.disabled = false;
						for (let j = 0; j < choices.children.length; j++) {
							choices.children[j]!.setAttribute("aria-pressed", String(j === idx));
						}
					}, "il-choice");
					opt.setAttribute("aria-pressed", String(selectedChoice === idx));
					choices.append(opt);
				});
				const actions = row(lockBtn);
				if (moduleChallenges.length > 1) {
					actions.append(button("Next challenge", () => openChallenge((challengeIndex + 1) % moduleChallenges.length)));
				}
				card.append(choices, actions);
			} else if (challengePhase === "testing") {
				const picked = selectedChoice !== null ? ch.choices[selectedChoice]! : "";
				const testBox = el("div", "", "il-challenge-test");
				testBox.append(
					el("small", "Your prediction: " + picked),
					el("p", "Test in 3D: " + ch.instruction),
					el("small", "Adjust the 3D controls to verify automatically."),
				);
				const actions = row(button("Change prediction", () => {
					challengePhase = "predict";
					renderGuide();
				}));
				if (ch.view && scenes[scene].views.includes(ch.view)) {
					actions.append(button("Focus " + ch.view, () => select(ch.view!)));
				}
				card.append(testBox, actions);
			} else {
				const picked = selectedChoice !== null ? ch.choices[selectedChoice]! : "";
				const resultBox = el("div", "", "il-challenge-result " + (matchedPrediction ? "il-match" : "il-surprise"));
				resultBox.append(
					el("strong", matchedPrediction ? "Prediction matched!" : "Surprising result — compare with your prediction"),
					el("small", "Your prediction: " + picked),
					el("small", "Observed outcome: " + ch.choices[ch.correctIndex]!),
					el("p", ch.explanation),
				);
				const discuss = (mode: "teach" | "practice") => {
					ctx.app.openDraft({
						mode,
						text: [
							"Challenge: " + ch.prompt,
							"My prediction: " + picked,
							"Observed outcome: " + ch.choices[ch.correctIndex]!,
							observationText(),
							readout.textContent ?? "",
						].filter(Boolean).join("\n"),
					});
				};
				const nextLabel = challengeIndex + 1 < moduleChallenges.length ? "Next challenge" : "Restart challenges";
				const actions = row(
					button(nextLabel, () => openChallenge((challengeIndex + 1) % moduleChallenges.length), "il-primary"),
					button("Discuss in Teach", () => discuss("teach")),
					button("Discuss in Practice", () => discuss("practice")),
				);
				card.append(resultBox, actions);
			}
			guide.replaceChildren(card);
			return;
		}
		const step = lesson.tour[tour.step]!;
		const action = (label: string, status: typeof tour.status, index: number) => button(label, () => {
			tour.status = status;
			tour.step = index;
			if (status === "playing") select(lesson.tour[index]!.view);
			renderGuide();
			void save();
		});
		if (tour.status !== "playing" && tour.status !== "paused") {
			const bar = row(action("Start guided tour", "playing", 0));
			if (moduleChallenges.length) bar.append(button(challengeButtonLabel(), () => openChallenge()));
			guide.replaceChildren(bar);
			return;
		}
		const actions = row();
		if (tour.status === "paused") actions.append(action("Resume", "playing", tour.step));
		else actions.append(tour.step + 1 === lesson.tour.length ? action("Finish", "finished", tour.step) :
			action("Next", "playing", tour.step + 1), action("Pause", "paused", tour.step));
		actions.append(action("Skip", "skipped", tour.step));
		if (moduleChallenges.length) actions.append(button(challengeButtonLabel(), () => openChallenge()));
		guide.replaceChildren(el("p", (tour.step + 1) + " / " + lesson.tour.length + " · " + step.text), actions);
	}
	renderGuide();

	function slider(
		title: string,
		value: number,
		min: number,
		max: number,
		step: number,
		unit: string,
		commit: (v: number) => void,
		options?: { liveCommit?: boolean; onManualInput?: () => void; format?: (v: number) => string },
	) {
		const label = el("label"), range = el("input"), number = el("span");
		Object.assign(range, { type: "range", min, max, step, value });
		const fmt = options?.format ?? ((v: number) => String(v));
		function update(display?: number) {
			number.textContent = title + " · " + (display !== undefined ? fmt(display) : range.value) + unit;
		}
		update();
		range.oninput = () => {
			options?.onManualInput?.();
			update();
			if (options?.liveCommit) {
				commit(range.valueAsNumber);
				updateReadout();
			}
		};
		range.onchange = () => { commit(range.valueAsNumber); updateReadout(); void save(); };
		label.append(number, range);
		controls.append(label);
		return (next: number) => {
			range.value = String(next);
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
		} else if ("inclination" in state) {
			const result = orbit(state.inclination, state.position);
			readout.textContent = scene === "shadow" ? (result.hits ? "Shadow reaches Earth" : "Shadow misses Earth") :
				"Visible illuminated fraction · " + (100 * result.illuminated).toFixed(1) + "%";
		} else if ("surface" in state) {
			const m = gradientMetrics(state);
			readout.textContent = `Step ${state.step} · Loss ${m.loss.toFixed(3)} · |∇f| ${m.gradNorm.toFixed(3)}`;
		} else if ("incidence" in state) {
			const res = refract(state.incidence, state.n1, state.n2);
			const crit = res.criticalAngleDeg !== null ? ` · Critical ${res.criticalAngleDeg.toFixed(1)}°` : "";
			readout.textContent = res.totalInternalReflection ?
				`Total internal reflection (100% reflected)${crit}` :
				`Refracted ${res.refractedDeg!.toFixed(1)}° · Reflected ${(res.reflectance * 100).toFixed(1)}%${crit}`;
		} else if ("bondingPairs" in state) {
			const geom = moleculeGeometry(state.bondingPairs, state.lonePairs);
			readout.textContent = `${geom.shape} · Ideal angle ${geom.idealAngle} · ${geom.polar ? "Polar" : "Nonpolar"} · Steric ${geom.steric}`;
		} else if ("stiffness" in state) {
			const m = oscillatorMetrics(state);
			readout.textContent = `${m.regime} · x = ${state.displacement.toFixed(2)} m · f = ${m.freqHz.toFixed(2)} Hz · E = ${m.energy.toFixed(2)} J`;
			if (oscLabel) oscLabel.textContent = `ζ = ${m.zeta.toFixed(2)} · t = ${state.elapsed.toFixed(1)} s · k = ${state.stiffness} N/m · m = ${state.mass.toFixed(1)} kg · c = ${state.damping.toFixed(1)} N·s/m`;
			if (oscCanvas) paintOscillatorWaveform(oscCanvas, state, state.elapsed);
		} else if ("charge1" in state) {
			const field = electricFieldAt(state, state.probeX, 0.65, 0);
			readout.textContent = `|E| = ${field.magnitude.toFixed(2)} kN/C · Angle ${field.angleDeg.toFixed(0)}° · V = ${field.potential.toFixed(2)} kV`;
		} else if ("scaleX" in state) {
			const tr = linearTransform(state);
			readout.textContent = `det(A) = ${tr.determinant.toFixed(2)} · Orientation ${tr.orientation.toLowerCase()} · Volume ×${Math.abs(tr.determinant).toFixed(2)}`;
		}
		checkChallengeVerification();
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
		if (compact) controls.append(liveLabel);
		controls.append(readout, button("Reset", () => { state.detector = resetDetector(state.detector); updateReadout(); void save(); }),
			el("p", "Idealized comparison at equal wavelength. Slit width 0.04 mm · screen distance 1 m · detector width 30 mm. Geometry is enlarged for clarity."));
	} else if ("inclination" in state) {
		if (enabled("position")) addPlaybackControls();
		if (enabled("inclination")) slider("Orbital inclination", state.inclination, 0, 10, 0.1, "°", v => { state.inclination = v; }, { liveCommit: true });
		if (enabled("position")) {
			const sync = slider("Orbital position", state.position, 0, 360, 1, "°", v => {
				orbitAngle = v;
				state.position = v;
			}, { liveCommit: true, onManualInput: () => setPlaybackState?.(false), format: formatAngle });
			syncOrbitSlider = v => sync(Math.round(v));
		}
		controls.append(readout, el("p", "Idealized Earth–Moon geometry with parallel sunlight. Sizes and distances are illustrative. At 0° the Moon passes between the Sun and Earth."));
	} else if ("surface" in state) {
		addPlaybackControls();
		if (enabled("surface")) {
			const group = row();
			for (const [kind, label] of [["bowl", "Bowl"], ["saddle", "Saddle"], ["ripples", "Ripples"]] as [SurfaceKind, string][]) {
				const b = button(label, () => {
					Object.assign(state, resetGradientBall(state, kind));
					for (const child of group.children) child.setAttribute("aria-pressed", String(child === b));
					updateReadout(); void save();
				});
				b.setAttribute("aria-pressed", String(state.surface === kind));
				group.append(b);
			}
			controls.append(group);
		}
		if (enabled("learningRate")) slider("Learning rate", state.learningRate, 0.02, 0.5, 0.02, "", v => { state.learningRate = v; }, { liveCommit: true });
		if (enabled("momentum")) slider("Momentum", state.momentum, 0, 0.95, 0.05, "", v => { state.momentum = v; }, { liveCommit: true });
		controls.append(
			readout,
			button("Reset ball", () => { Object.assign(state, resetGradientBall(state)); updateReadout(); void save(); }),
			el("p", "Smooth analytic 3D loss surfaces over [-2.4, 2.4]². Press Play simulation to step classical momentum gradient descent."),
		);
	} else if ("incidence" in state) {
		addPlaybackControls();
		if (enabled("incidence")) slider("Incidence angle", state.incidence, 0, 85, 1, "°", v => { state.incidence = v; }, { liveCommit: true });
		if (enabled("n1")) slider("Upper index n1", state.n1, 1, 2.42, 0.02, "", v => { state.n1 = v; }, { liveCommit: true });
		if (enabled("n2")) slider("Lower index n2", state.n2, 1, 2.42, 0.02, "", v => { state.n2 = v; }, { liveCommit: true });
		controls.append(readout, el("p", "Ideal planar optical interface using Snell's law and unpolarized Fresnel reflectance. Typical indices: air 1.00, water 1.33, glass 1.50, diamond 2.42."));
	} else if ("bondingPairs" in state) {
		addPlaybackControls();
		let syncBonding: ((v: number) => void) | undefined;
		let syncLone: ((v: number) => void) | undefined;
		if (enabled("bondingPairs")) {
			syncBonding = slider("Bonding pairs", state.bondingPairs, 2, 6, 1, "", v => {
				const next = clampMolecule(v, state.lonePairs, "bonding");
				state.bondingPairs = next.bondingPairs;
				state.lonePairs = next.lonePairs;
				syncLone?.(state.lonePairs);
			}, { liveCommit: true });
		}
		if (enabled("lonePairs")) {
			syncLone = slider("Lone pairs", state.lonePairs, 0, 3, 1, "", v => {
				const next = clampMolecule(state.bondingPairs, v, "lone");
				state.bondingPairs = next.bondingPairs;
				state.lonePairs = next.lonePairs;
				syncBonding?.(state.bondingPairs);
			}, { liveCommit: true });
		}
		controls.append(readout, el("p", "Idealized VSEPR geometry for steric numbers 2–6 with identical outer atoms. Lone pairs occupy equatorial sites for steric 5 and opposite axial sites for steric 6."));
	} else if ("stiffness" in state) {
		addPlaybackControls();
		if (enabled("stiffness")) slider("Spring stiffness", state.stiffness, 5, 50, 1, " N/m", v => { state.stiffness = v; }, { liveCommit: true });
		if (enabled("mass")) slider("Mass", state.mass, 0.5, 5, 0.1, " kg", v => { state.mass = v; }, { liveCommit: true });
		if (enabled("damping")) slider("Damping", state.damping, 0, 4, 0.1, " N·s/m", v => { state.damping = v; }, { liveCommit: true });
		controls.append(
			readout,
			button("Release / Reset", () => { Object.assign(state, resetOscillator(state)); updateReadout(); void save(); }),
			el("p", "Mass-spring system released from x = +1.0 m at rest, integrated via 4th-order Runge-Kutta. Red arrow shows restoring force; cyan arrow shows velocity."),
		);
	} else if ("charge1" in state) {
		addPlaybackControls();
		if (enabled("charge1")) slider("Charge q1 (left)", state.charge1, -3, 3, 0.5, " μC", v => { state.charge1 = v; }, { liveCommit: true });
		if (enabled("charge2")) slider("Charge q2 (right)", state.charge2, -3, 3, 0.5, " μC", v => { state.charge2 = v; }, { liveCommit: true });
		if (enabled("separation")) slider("Separation", state.separation, 1, 4, 0.1, " m", v => { state.separation = v; }, { liveCommit: true });
		if (enabled("probeX")) slider("Probe X position", state.probeX, -2.5, 2.5, 0.1, " m", v => { state.probeX = v; }, { liveCommit: true });
		controls.append(readout, el("p", "Idealized 3D Coulomb vector field from two point charges on the X axis. Test probe sits at y = +0.65 m above the axis."));
	} else if ("scaleX" in state) {
		addPlaybackControls();
		let syncSX: ((v: number) => void) | undefined;
		let syncSY: ((v: number) => void) | undefined;
		let syncSH: ((v: number) => void) | undefined;
		let syncRZ: ((v: number) => void) | undefined;
		if (enabled("scaleX")) syncSX = slider("X scale", state.scaleX, -2, 2, 0.1, "", v => { state.scaleX = v; }, { liveCommit: true });
		if (enabled("scaleY")) syncSY = slider("Y scale", state.scaleY, -2, 2, 0.1, "", v => { state.scaleY = v; }, { liveCommit: true });
		if (enabled("shearXY")) syncSH = slider("XY shear", state.shearXY, -1.5, 1.5, 0.1, "", v => { state.shearXY = v; }, { liveCommit: true });
		if (enabled("rotateZ")) syncRZ = slider("Z rotation", state.rotateZ, -180, 180, 5, "°", v => { state.rotateZ = v; }, { liveCommit: true });
		controls.append(
			readout,
			button("Reset identity", () => {
				Object.assign(state, resetLinearIdentity(state));
				syncSX?.(state.scaleX);
				syncSY?.(state.scaleY);
				syncSH?.(state.shearXY);
				syncRZ?.(state.rotateZ);
				updateReadout(); void save();
			}),
			el("p", "Applies Rz · ShearXY · Scale to the unit cube and standard basis vectors (red î, green ĵ, blue k̂). Press Play simulation to morph between identity and the transformed space."),
		);
	}

	updateReadout();
	if (!compact) {
		for (const evidence of def.evidence) {
			const ref = el("details");
			ref.append(el("summary", evidence.source), el("strong", "Extracted evidence"), el("p", evidence.statement));
			root.append(ref);
		}
	}
	function observationText() {
		if ("detector" in state) return describe(state.detector.active);
		if ("inclination" in state) return `Inclination ${state.inclination}° · Position ${formatAngle(state.position)}°`;
		if ("surface" in state) return `Surface ${state.surface} · LR ${state.learningRate} · Momentum ${state.momentum}`;
		if ("incidence" in state) return `Incidence ${state.incidence}° · n1 = ${state.n1.toFixed(2)} · n2 = ${state.n2.toFixed(2)}`;
		if ("bondingPairs" in state) return `Bonding pairs ${state.bondingPairs} · Lone pairs ${state.lonePairs}`;
		if ("stiffness" in state) return `k = ${state.stiffness} N/m · m = ${state.mass} kg · c = ${state.damping} N·s/m`;
		if ("charge1" in state) return `q1 = ${state.charge1} μC · q2 = ${state.charge2} μC · sep = ${state.separation} m · probeX = ${state.probeX} m`;
		return `scaleX = ${state.scaleX} · scaleY = ${state.scaleY} · shearXY = ${state.shearXY} · rotateZ = ${state.rotateZ}°`;
	}
	function handoff(mode: "teach" | "practice") {
		ctx.app.openDraft({ mode, text: [def.question, observationText(), readout.textContent].join("\n") });
	}
	if (!compact) {
		root.append(row(button("Continue in Teach", () => handoff("teach")), button("Continue in Practice", () => handoff("practice"))));
	}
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
	} else if ("inclination" in state && enabled("position") || "surface" in state || "stiffness" in state) {
		timers.push(setInterval(() => {
			if (!document.hidden && playback.playing && !deleted) void save();
		}, 5000));
	}
	signal.addEventListener("abort", clearTimers, { once: true });
	window.addEventListener("pagehide", () => void save(), { signal });
	signal.addEventListener("abort", () => void save(), { once: true });
}
