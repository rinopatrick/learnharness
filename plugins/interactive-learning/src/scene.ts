import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Progress } from "./backend.ts";
import { orbit, earthRadius, moonRadius, radius } from "./orbit.ts";
import { intensityProfile, makeSampler, type Pattern } from "./double-slit.ts";
import type { LabelEntry, SceneBuildContext, SceneDrawFn } from "./scenes/context.ts";
import { buildFieldsScene } from "./scenes/fields.ts";
import { buildGradientScene } from "./scenes/gradient.ts";
import { buildLinearScene } from "./scenes/linear.ts";
import { buildMoleculeScene } from "./scenes/molecule.ts";
import { buildOpticsScene } from "./scenes/optics.ts";
import { buildOscillatorScene } from "./scenes/oscillator.ts";

export { paintOscillatorWaveform } from "./scenes/oscillator.ts";

const samples = new WeakMap<Pattern, ReturnType<typeof makeSampler>>();

export interface ScenePlayback {
	playing: boolean;
	speed: number;
}

export interface SceneOptions {
	screen?: HTMLCanvasElement;
	shadow: boolean;
	playback: ScenePlayback;
	onStep?: (dtSeconds: number) => void;
}

export interface SceneController {
	setView(name: string): void;
	resetView(): void;
	setLabelsVisible(visible: boolean): void;
}

export function paintPattern(canvas: HTMLCanvasElement, pattern: Pattern, start = 0) {
	const ctx = canvas.getContext("2d")!;
	if (!start) {
		ctx.fillStyle = "#081322";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
	}
	ctx.fillStyle = pattern.particle === "photon" ? "#b8f990" : "#91daff";
	let sample = samples.get(pattern);
	if (!sample) {
		sample = makeSampler(pattern, 30);
		samples.set(pattern, sample);
	}
	for (let i = start; i < pattern.count; i++) {
		const { x, y } = sample(i);
		ctx.fillRect(x * canvas.width, y * canvas.height, 2.8, 2.8);
	}
}

export function paintIntensityCurve(canvas: HTMLCanvasElement, pattern: Pattern, visible: boolean) {
	const ctx = canvas.getContext("2d")!;
	ctx.clearRect(0, 0, canvas.width, canvas.height);
	if (!visible) return;
	const profile = intensityProfile(pattern, 30, 360);
	const baseline = canvas.height - 12;
	const peakHeight = canvas.height - 28;
	ctx.save();
	ctx.beginPath();
	ctx.moveTo(0, baseline);
	ctx.lineTo(canvas.width, baseline);
	ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
	ctx.lineWidth = 1;
	ctx.stroke();

	const trace = () => {
		ctx.beginPath();
		for (let i = 0; i < profile.length; i++) {
			const x = (i / (profile.length - 1)) * canvas.width;
			const y = baseline - profile[i]! * peakHeight;
			if (i === 0) ctx.moveTo(x, y);
			else ctx.lineTo(x, y);
		}
	};
	ctx.lineJoin = "round";
	ctx.lineCap = "round";
	trace();
	ctx.strokeStyle = "rgba(8, 19, 34, 0.8)";
	ctx.lineWidth = 5;
	ctx.stroke();
	trace();
	ctx.strokeStyle = "#ffd166";
	ctx.lineWidth = 2.4;
	ctx.stroke();
	ctx.restore();
}

export function createScene(host: HTMLElement, state: Progress, options: SceneOptions, signal: AbortSignal): SceneController {
	const { screen, shadow, playback, onStep } = options;
	const renderer = new T.WebGLRenderer({ antialias: true });
	const scene = new T.Scene();
	const camera = new T.PerspectiveCamera(39, 1, 0.01, 100);
	const controls = new OrbitControls(camera, renderer.domElement);
	controls.enablePan = false;
	controls.minDistance = 0.25;
	controls.maxDistance = 24;
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
	renderer.setClearColor(0x091322);
	host.append(renderer.domElement);
	const labelsContainer = document.createElement("div");
	labelsContainer.className = "il-labels";
	labelsContainer.setAttribute("aria-hidden", "true");
	host.append(labelsContainer);
	const labels: LabelEntry[] = [];
	const disposeCallbacks: (() => void)[] = [];
	let labelsVisible = true;
	function addLabel(text: string, x = 0, y = 0, z = 0): LabelEntry {
		const el = document.createElement("span");
		el.className = "il-label";
		el.textContent = text;
		labelsContainer.append(el);
		const entry: LabelEntry = { el, anchor: new T.Vector3(x, y, z), visible: true };
		labels.push(entry);
		return entry;
	}
	const reduced = matchMedia("(prefers-reduced-motion: reduce)");
	const resize = new ResizeObserver(() => {
		if (!host.clientWidth || !host.clientHeight) return;
		camera.aspect = host.clientWidth / host.clientHeight;
		camera.updateProjectionMatrix();
		renderer.setSize(host.clientWidth, host.clientHeight, false);
	});
	resize.observe(host);
	function mesh(geometry: T.BufferGeometry, material: T.Material, x = 0, y = 0, z = 0) {
		const object = new T.Mesh(geometry, material);
		object.position.set(x, y, z);
		scene.add(object);
		return object;
	}
	function sphere(r: number, color: number, luminous = false) {
		return mesh(new T.SphereGeometry(r, 64, 48), luminous ? new T.MeshBasicMaterial({ color }) :
			new T.MeshStandardMaterial({ color, roughness: 0.84 }));
	}
	const isOrbit = "inclination" in state;
	const directional = new T.DirectionalLight(0xfff3db, isOrbit ? 3 : 2.6);
	scene.add(directional, new T.HemisphereLight(0xbbdafa, 0x405078, isOrbit ? 0.24 : 1.55));
	const poses: Record<string, [T.Vector3, T.Vector3]> = {};
	const V = T.Vector3;
	let currentView = "Overview";
	let draw: SceneDrawFn;
	let texture: T.CanvasTexture | undefined;
	let lastCount = -1, lastSeed = -1;
	const buildCtx: SceneBuildContext = {
		scene, camera, controls, directional, poses, mesh, sphere, addLabel,
		onDispose: fn => disposeCallbacks.push(fn),
	};
	if ("detector" in state && screen) {
		directional.position.set(-4, 7, 5);
		poses.Overview = [new V(6.5, 4, 6.8), new V(0, 0, -0.4)];
		poses.Slits = [new V(1.3, 0.85, 3.15), new V(0, 0, 0)];
		poses.Detector = [new V(0, 0, 0.8), new V(0, 0, -3)];
		texture = new T.CanvasTexture(screen);
		texture.colorSpace = T.SRGBColorSpace;
		const steel = new T.MeshStandardMaterial({ color: 0x56718b, metalness: 0.42, roughness: 0.32 });
		mesh(new T.BoxGeometry(4.25, 2.05, 0.13), steel, 0, 0, -3.1);
		mesh(new T.PlaneGeometry(4.1, 1.9), new T.MeshBasicMaterial({ map: texture }), 0, 0, -3);
		const barrier = [-1, 0, 1].map(() => mesh(new T.BoxGeometry(1, 1.58, 0.09), steel));
		const glow = new T.MeshBasicMaterial({ color: 0xb8f990 });
		const emitter = mesh(new T.CylinderGeometry(0.19, 0.19, 0.62, 32), steel, 0, 0, 2.5);
		emitter.rotation.x = Math.PI / 2;
		const aperture = mesh(new T.CircleGeometry(0.135, 32), glow, 0, 0, 2.18);
		aperture.rotation.y = Math.PI;
		const incoming = Array.from({ length: 7 }, () =>
			mesh(new T.PlaneGeometry(1.48, 0.014), glow));
		incoming.forEach(wave => { wave.rotation.x = -Math.PI / 2; });
		glow.side = T.DoubleSide;
		const sensors = [-1, 1].map(() => mesh(new T.BoxGeometry(0.12, 0.12, 0.16),
			new T.MeshBasicMaterial({ color: 0xffac65 })));
		const fronts = Array.from({ length: 18 }, () => {
			const front = mesh(new T.RingGeometry(0.978, 1, 64, 1, Math.PI * 0.32, Math.PI * 0.36),
				new T.MeshBasicMaterial({ transparent: true, side: T.DoubleSide, depthWrite: false }));
			front.rotation.x = -Math.PI / 2;
			return front;
		});
		const emitterLabel = addLabel("Emitter", 0, 0.38, 2.5);
		const slitLabel = addLabel("Double slit", 0, -0.96, 0);
		const sensorLabel = addLabel("Which-path sensors", 0, 0.96, -0.12);
		const detectorLabel = addLabel("Detector screen", 0, 1.15, -3.05);
		const tex = texture;
		draw = t => {
			const p = state.detector.active;
			const apparatus = currentView !== "Detector";
			glow.color.set(p.particle === "photon" ? 0xbdff92 : 0x81d8ff);
			emitter.visible = aperture.visible = apparatus;
			emitterLabel.visible = apparatus;
			slitLabel.visible = apparatus;
			sensorLabel.visible = apparatus && p.whichPath;
			detectorLabel.visible = true;
			incoming.forEach((wave, i) => {
				wave.position.z = (i + t % 1) * 0.34 * p.wavelengthNm / 550;
				wave.visible = apparatus && wave.position.z < 2.18;
				wave.scale.x = 1 - wave.position.z / 2.5;
			});
			if (p.seed !== lastSeed || p.count !== lastCount) {
				paintPattern(screen, p, lastSeed === p.seed && p.count >= lastCount ? lastCount : 0);
				tex.needsUpdate = true;
				lastSeed = p.seed;
				lastCount = p.count;
			}
			const gap = p.separationMm * 2;
			for (let i = 0; i < 3; i++) {
				const part = barrier[i]!;
				part.visible = apparatus;
				part.scale.x = i === 1 ? gap - 0.08 : 1.55 - gap / 2 - 0.04;
				part.position.x = (i - 1) * (1.55 - part.scale.x / 2);
			}
			sensors.forEach((s, i) => {
				s.visible = apparatus && p.whichPath;
				s.position.set((i - 0.5) * gap, 0.68, -0.12);
			});
			fronts.forEach((front, i) => {
				const r = ((Math.floor(i / 2) + (t % 1)) * 0.34 * p.wavelengthNm / 550) + 0.05;
				front.visible = apparatus && r <= 3;
				front.position.x = (i % 2 - 0.5) * gap;
				front.scale.setScalar(r);
				const mat = front.material as T.MeshBasicMaterial;
				mat.color.copy(glow.color);
				mat.opacity = Math.max(0, 1 - r / 3) * (p.whichPath ? 0.16 : 0.74);
			});
		};
	} else if ("inclination" in state) {
		directional.position.set(-6, 0, 0);
		const sun = sphere(0.58, 0xffce7b, true);
		sun.position.x = -5.2;
		const earth = sphere(earthRadius, 0x4295de);
		const moon = sphere(moonRadius, 0xdad6cb);
		const ring = mesh(new T.TorusGeometry(radius, 0.008, 8, 240), new T.MeshBasicMaterial({ color: 0x7394b6 }));
		ring.rotation.order = "ZXY";
		ring.rotation.x = Math.PI / 2;
		const beam = mesh(new T.CylinderGeometry(moonRadius, moonRadius, 1, 32),
			new T.MeshBasicMaterial({ color: 0xfca868, transparent: true, opacity: 0.25, depthWrite: false }));
		beam.rotation.z = Math.PI / 2;
		beam.visible = shadow;
		const marker = sphere(moonRadius, 0x0e1521, true);
		poses.Overview = [new V(-1, 5.7, 9.4), new V(-0.8, 0, 0)];
		poses.Orbit = [new V(-1.8, 0.32, 4.2), new V(-1.8, 0, 0)];
		const sunLabel = addLabel("Sun", -5.2, 0.82, 0);
		const earthLabel = addLabel("Earth", 0, 0.36, 0);
		const moonLabel = addLabel("Moon", -radius, 0.2, 0);
		const tiltLabel = addLabel("Orbit tilt · 5.0°", 0, 0.24, radius);
		const shadowLabel = shadow ? addLabel("Moon shadow", 0, 0.22, 0) : undefined;
		draw = () => {
			const { x, y, z, hits } = orbit(state.inclination, state.position);
			moon.position.set(x, y, z);
			ring.rotation.z = -state.inclination * Math.PI / 180;
			beam.scale.y = radius + earthRadius;
			beam.position.set(x + beam.scale.y / 2, y, z);
			marker.visible = shadow && hits;
			marker.position.set(-Math.sqrt(Math.max(0, earthRadius ** 2 - y ** 2 - z ** 2)), y, z);
			const isObserver = currentView === "Observer";
			ring.visible = !isObserver;
			sunLabel.visible = !isObserver;
			earthLabel.visible = !(isObserver && !shadow);
			moonLabel.visible = true;
			moonLabel.anchor.set(x, y + 0.18, z);
			tiltLabel.visible = !isObserver;
			tiltLabel.el.textContent = "Orbit tilt · " + state.inclination.toFixed(1) + "°";
			if (shadowLabel) {
				shadowLabel.visible = !isObserver;
				shadowLabel.anchor.set(x + Math.min(1.75, beam.scale.y / 2), y + 0.2, z);
			}
			if (isObserver && !shadow) {
				camera.position.copy(moon.position).multiplyScalar(0.9);
				controls.target.copy(moon.position);
			}
		};
		if (shadow) poses.Observer = [new V(-0.8, 0.3, 0.56), new V()];
		else poses.Observer = [new V(-3, 0, 0), new V(-3.5, 0, 0)];
	} else if ("surface" in state) {
		draw = buildGradientScene(buildCtx, state);
	} else if ("incidence" in state) {
		draw = buildOpticsScene(buildCtx, state);
	} else if ("bondingPairs" in state) {
		draw = buildMoleculeScene(buildCtx, state);
	} else if ("stiffness" in state) {
		draw = buildOscillatorScene(buildCtx, state);
	} else if ("charge1" in state) {
		draw = buildFieldsScene(buildCtx, state);
	} else if ("scaleX" in state) {
		draw = buildLinearScene(buildCtx, state);
	} else {
		throw new Error("Invalid scene.");
	}
	let transition: { start: number; eye: T.Vector3; target: T.Vector3; pose: [T.Vector3, T.Vector3] } | undefined;
	controls.addEventListener("start", () => { transition = undefined; });
	function targetPose(name: string): [T.Vector3, T.Vector3] {
		const [eye, target] = poses[name] ?? poses.Overview!;
		const nextEye = eye.clone();
		if (name === "Detector") nextEye.z = Math.max(3.8, 6.5 / camera.aspect) - 3;
		return [nextEye, target.clone()];
	}
	function view(name: string, forceAnimate = false) {
		const pose = targetPose(name);
		const moved = !camera.position.equals(pose[0]) || !controls.target.equals(pose[1]);
		const animate = moved && (name !== currentView || forceAnimate) && !reduced.matches;
		currentView = name;
		if (animate && !(name === "Observer" && !shadow && isOrbit)) {
			transition = { start: performance.now(), eye: camera.position.clone(), target: controls.target.clone(), pose };
			return;
		}
		transition = undefined;
		camera.position.copy(pose[0]);
		controls.target.copy(pose[1]);
		controls.update();
	}
	view("Overview");
	const projected = new T.Vector3();
	function projectLabels() {
		if (!labelsVisible) return;
		const width = host.clientWidth, height = host.clientHeight;
		if (!width || !height) return;
		camera.updateMatrixWorld();
		for (const item of labels) {
			if (!item.visible) {
				item.el.hidden = true;
				continue;
			}
			projected.copy(item.anchor).project(camera);
			if (projected.z < -1 || projected.z > 1 || projected.x < -1.04 || projected.x > 1.04 || projected.y < -1.04 || projected.y > 1.04) {
				item.el.hidden = true;
				continue;
			}
			const x = (projected.x * 0.5 + 0.5) * width;
			const y = (-projected.y * 0.5 + 0.5) * height;
			item.el.hidden = false;
			item.el.style.transform = `translate(-50%, -50%) translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
		}
	}
	let lastFrame = performance.now();
	let simTime = 0;
	renderer.setAnimationLoop(time => {
		const dt = Math.min(Math.max(0, (time - lastFrame) / 1000), 0.1);
		lastFrame = time;
		if (playback.playing) {
			if (!reduced.matches) simTime += dt * playback.speed;
			if (onStep && !document.hidden) onStep(dt);
		}
		if (transition) {
			const { start, eye, target, pose } = transition;
			const f = reduced.matches ? 1 : T.MathUtils.smoothstep(time - start, 0, 450);
			camera.position.lerpVectors(eye, pose[0], f);
			controls.target.lerpVectors(target, pose[1], f);
			if (f === 1) transition = undefined;
		}
		draw(reduced.matches ? 0 : simTime, currentView, dt, playback.playing, playback.speed);
		controls.update();
		renderer.render(scene, camera);
		projectLabels();
	});
	signal.addEventListener("abort", () => {
		renderer.setAnimationLoop(null);
		resize.disconnect();
		controls.dispose();
		for (const dispose of disposeCallbacks) dispose();
		scene.traverse(o => {
			if (o instanceof T.Mesh || o instanceof T.Line || o instanceof T.LineSegments) {
				o.geometry.dispose();
				if (Array.isArray(o.material)) o.material.forEach(m => m.dispose());
				else o.material.dispose();
			}
		});
		texture?.dispose();
		renderer.dispose();
		renderer.domElement.remove();
		labelsContainer.remove();
	}, { once: true });
	return {
		setView: name => view(name, true),
		resetView: () => view(currentView, true),
		setLabelsVisible: visible => {
			labelsVisible = visible;
			labelsContainer.hidden = !visible;
		},
	};
}
