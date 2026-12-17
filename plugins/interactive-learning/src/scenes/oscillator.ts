import * as T from "three";
import { oscillatorMetrics, sampleOscillatorWaveform, type OscillatorProgress } from "../sims/oscillator.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

export function paintOscillatorWaveform(
	canvas: HTMLCanvasElement,
	params: Pick<OscillatorProgress, "stiffness" | "mass" | "damping">,
	elapsed: number,
) {
	const ctx = canvas.getContext("2d")!;
	const w = canvas.width, h = canvas.height;
	ctx.fillStyle = "#081322";
	ctx.fillRect(0, 0, w, h);

	const midY = h / 2;
	const ampY = h * 0.38;
	const duration = 10;

	// Equilibrium axis and subtle grid lines.
	ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.moveTo(0, midY);
	ctx.lineTo(w, midY);
	for (let s = 1; s < duration; s++) {
		const gx = (s / duration) * w;
		ctx.moveTo(gx, 12);
		ctx.lineTo(gx, h - 12);
	}
	ctx.stroke();

	const points = sampleOscillatorWaveform(params, duration, 280);
	ctx.beginPath();
	for (let i = 0; i < points.length; i++) {
		const pt = points[i]!;
		const px = (pt.t / duration) * w;
		const py = midY - Math.max(-1.2, Math.min(1.2, pt.x)) * ampY;
		if (i === 0) ctx.moveTo(px, py);
		else ctx.lineTo(px, py);
	}
	ctx.strokeStyle = "#72efdd";
	ctx.lineWidth = 2.6;
	ctx.lineJoin = "round";
	ctx.stroke();

	// Live elapsed-time cursor dot (clamped within [0, duration] window).
	const cursorT = Math.min(duration, elapsed);
	const idx = Math.min(points.length - 1, Math.round((cursorT / duration) * (points.length - 1)));
	const current = points[idx]!;
	const cx = (current.t / duration) * w;
	const cy = midY - Math.max(-1.2, Math.min(1.2, current.x)) * ampY;
	ctx.fillStyle = "#ff7a59";
	ctx.beginPath();
	ctx.arc(cx, cy, 6, 0, Math.PI * 2);
	ctx.fill();
}

export function buildOscillatorScene(ctx: SceneBuildContext, state: OscillatorProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(3, 6, 5);
	ctx.poses.Overview = [new V(1.6, 2.3, 5.4), new V(-0.3, 0, 0)];
	ctx.poses.Side = [new V(-0.2, 0.35, 5.2), new V(-0.2, 0, 0)];
	ctx.poses.Spring = [new V(-1.4, 1.3, 3.2), new V(-1.0, 0, 0)];

	const wallX = -2.55;
	const steel = new T.MeshStandardMaterial({ color: 0x64748b, metalness: 0.4, roughness: 0.35 });
	ctx.mesh(new T.BoxGeometry(0.22, 1.7, 1.2), steel, wallX, 0, 0);
	ctx.mesh(new T.BoxGeometry(5.6, 0.12, 1.4), new T.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8 }), 0.25, -0.58, 0);
	// Equilibrium marker at x = 0.
	ctx.mesh(new T.BoxGeometry(0.03, 0.16, 1.3), new T.MeshBasicMaterial({ color: 0x94a3b8 }), 0, -0.5, 0);

	const massMesh = ctx.mesh(
		new T.BoxGeometry(0.72, 0.72, 0.72),
		new T.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.2 }),
	);

	// 120-vertex helical spring updated dynamically as the mass moves.
	const coilPoints = 120;
	const coilBuf = new Float32Array(coilPoints * 3);
	const springGeo = new T.BufferGeometry();
	springGeo.setAttribute("position", new T.BufferAttribute(coilBuf, 3));
	const springLine = new T.Line(springGeo, new T.LineBasicMaterial({ color: 0xe2e8f0 }));
	ctx.scene.add(springLine);

	const forceArrow = new T.ArrowHelper(new V(1, 0, 0), new V(0, 0.55, 0), 0.5, 0xff6b6b, 0.2, 0.12);
	const velArrow = new T.ArrowHelper(new V(1, 0, 0), new V(0, 0.82, 0), 0.5, 0x72efdd, 0.2, 0.12);
	ctx.scene.add(forceArrow, velArrow);

	const anchorLabel = ctx.addLabel("Anchor", wallX, 1.05, 0);
	const springLabel = ctx.addLabel("Spring", -1.3, 0.45, 0);
	const massLabel = ctx.addLabel("Mass", 0, -0.1, 0);
	const eqLabel = ctx.addLabel("Equilibrium (x = 0)", 0, -0.82, 0);
	const forceLabel = ctx.addLabel("Restoring force", 0, 0.75, 0);
	const velLabel = ctx.addLabel("Velocity", 0, 1.05, 0);

	return () => {
		const scale = Math.cbrt(state.mass);
		massMesh.scale.setScalar(scale);
		const halfBlock = 0.36 * scale;
		const massX = state.displacement * 1.15;
		massMesh.position.set(massX, -0.52 + halfBlock, 0);

		const startX = wallX + 0.11;
		const endX = massX - halfBlock;
		const span = Math.max(0.25, endX - startX);
		const centerY = massMesh.position.y;
		const turns = 10;
		const radius = 0.18;
		for (let i = 0; i < coilPoints; i++) {
			const f = i / (coilPoints - 1);
			const endPad = Math.min(1, Math.min(f * 12, (1 - f) * 12));
			const angle = f * turns * Math.PI * 2;
			coilBuf[i * 3] = startX + f * span;
			coilBuf[i * 3 + 1] = centerY + Math.sin(angle) * radius * endPad;
			coilBuf[i * 3 + 2] = Math.cos(angle) * radius * endPad;
		}
		springGeo.attributes.position!.needsUpdate = true;

		const { force } = oscillatorMetrics(state);
		if (Math.abs(force) > 0.2) {
			const dir = new V(Math.sign(force), 0, 0);
			const len = Math.min(1.6, 0.22 + Math.abs(force) * 0.035);
			forceArrow.visible = true;
			forceArrow.position.set(massX, centerY + halfBlock + 0.18, 0);
			forceArrow.setDirection(dir);
			forceArrow.setLength(len, 0.2, 0.11);
			forceLabel.visible = true;
			forceLabel.anchor.set(massX + dir.x * len, centerY + halfBlock + 0.38, 0);
		} else {
			forceArrow.visible = false;
			forceLabel.visible = false;
		}

		if (Math.abs(state.velocity) > 0.08) {
			const dir = new V(Math.sign(state.velocity), 0, 0);
			const len = Math.min(1.5, 0.22 + Math.abs(state.velocity) * 0.18);
			velArrow.visible = true;
			velArrow.position.set(massX, centerY + halfBlock + 0.45, 0);
			velArrow.setDirection(dir);
			velArrow.setLength(len, 0.2, 0.11);
			velLabel.visible = true;
			velLabel.anchor.set(massX + dir.x * len, centerY + halfBlock + 0.66, 0);
		} else {
			velArrow.visible = false;
			velLabel.visible = false;
		}

		anchorLabel.anchor.set(wallX, 1.05, 0);
		springLabel.anchor.set((startX + endX) / 2, centerY + 0.36, 0);
		massLabel.anchor.set(massX, centerY - halfBlock - 0.18, 0.45);
		eqLabel.visible = true;
	};
}
