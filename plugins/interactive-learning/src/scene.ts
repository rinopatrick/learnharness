import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Progress } from "./backend.ts";
import { orbit, earthRadius, moonRadius, radius } from "./orbit.ts";
import { makeSampler, type Pattern } from "./double-slit.ts";

const samples = new WeakMap<Pattern, ReturnType<typeof makeSampler>>();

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

export function createScene(host: HTMLElement, state: Progress, screen: HTMLCanvasElement | undefined, shadow: boolean, signal: AbortSignal) {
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
	const directional = new T.DirectionalLight(0xfff3db, 3);
	scene.add(directional, new T.HemisphereLight(0xbbdafa, 0x405078, screen ? 1.6 : 0.24));
	const poses: Record<string, [T.Vector3, T.Vector3]> = {};
	const V = T.Vector3;
	let currentView = "Overview";
	let draw: (t: number) => void;
	let texture: T.CanvasTexture | undefined;
	let lastCount = -1, lastSeed = -1;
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
		const tex = texture;
		draw = t => {
			const p = state.detector.active;
			const apparatus = currentView !== "Detector";
			glow.color.set(p.particle === "photon" ? 0xbdff92 : 0x81d8ff);
			emitter.visible = aperture.visible = apparatus;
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
		draw = () => {
			const { x, y, z, hits } = orbit(state.inclination, state.position);
			moon.position.set(x, y, z);
			ring.rotation.z = -state.inclination * Math.PI / 180;
			beam.scale.y = radius + earthRadius;
			beam.position.set(x + beam.scale.y / 2, y, z);
			marker.visible = shadow && hits;
			marker.position.set(-Math.sqrt(Math.max(0, earthRadius ** 2 - y ** 2 - z ** 2)), y, z);
			ring.visible = currentView !== "Observer";
			if (currentView === "Observer" && !shadow) {
				camera.position.copy(moon.position).multiplyScalar(0.9);
				controls.target.copy(moon.position);
			}
		};
		if (shadow) poses.Observer = [new V(-0.8, 0.3, 0.56), new V()];
		else poses.Observer = [new V(-3, 0, 0), new V(-3.5, 0, 0)];
	} else throw new Error("Invalid scene.");
	let transition: { start: number; eye: T.Vector3; target: T.Vector3; pose: [T.Vector3, T.Vector3] } | undefined;
	controls.addEventListener("start", () => { transition = undefined; });
	function view(name: string) {
		const pose = poses[name]!;
		const animate = name !== currentView && !reduced.matches;
		currentView = name;
		if (name === "Detector") pose[0].z = Math.max(3.8, 6.5 / camera.aspect) - 3;
		if (animate && !(name === "Observer" && !shadow)) {
			transition = { start: performance.now(), eye: camera.position.clone(), target: controls.target.clone(), pose };
			return;
		}
		transition = undefined;
		camera.position.copy(pose[0]);
		controls.target.copy(pose[1]);
		controls.update();
	}
	view("Overview");
	renderer.setAnimationLoop(time => {
		if (transition) {
			const { start, eye, target, pose } = transition;
			const f = reduced.matches ? 1 : T.MathUtils.smoothstep(time - start, 0, 450);
			camera.position.lerpVectors(eye, pose[0], f);
			controls.target.lerpVectors(target, pose[1], f);
			if (f === 1) transition = undefined;
		}
		draw(reduced.matches ? 0 : time / 1000);
		controls.update();
		renderer.render(scene, camera);
	});
	signal.addEventListener("abort", () => {
		renderer.setAnimationLoop(null);
		resize.disconnect();
		controls.dispose();
		scene.traverse(o => {
			if (o instanceof T.Mesh) { o.geometry.dispose(); o.material.dispose(); }
		});
		texture?.dispose();
		renderer.dispose();
		renderer.domElement.remove();
	}, { once: true });
	return view;
}
