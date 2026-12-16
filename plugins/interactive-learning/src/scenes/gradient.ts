import * as T from "three";
import { gradientLimit, surfaceGradient, surfaceHeight, type GradientProgress, type SurfaceKind } from "../sims/gradient.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

export function buildGradientScene(ctx: SceneBuildContext, state: GradientProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(4, 9, 5);
	ctx.poses.Overview = [new V(4.8, 4.3, 5.2), new V(0, 0.35, 0)];
	ctx.poses.Top = [new V(0, 7.2, 0.01), new V(0, 0, 0)];
	ctx.poses.Slope = [new V(3.6, 1.8, 2.6), new V(0, 0.35, 0)];

	const size = gradientLimit * 2;
	const segments = 32;
	const surfaceGeo = new T.PlaneGeometry(size, size, segments, segments);
	surfaceGeo.rotateX(-Math.PI / 2);
	const colors = new Float32Array(surfaceGeo.attributes.position!.count * 3);
	surfaceGeo.setAttribute("color", new T.BufferAttribute(colors, 3));
	const surfaceMat = new T.MeshStandardMaterial({
		vertexColors: true, roughness: 0.65, metalness: 0.1, side: T.DoubleSide,
	});
	ctx.mesh(surfaceGeo, surfaceMat);

	const wireMat = new T.MeshBasicMaterial({
		color: 0xffffff, wireframe: true, transparent: true, opacity: 0.11,
	});
	ctx.mesh(surfaceGeo, wireMat, 0, 0.005, 0);

	const ball = ctx.sphere(0.14, 0xff7a59, true);
	const arrow = new T.ArrowHelper(new V(1, 0, 0), new V(0, 0, 0), 0.8, 0xffd166, 0.2, 0.12);
	ctx.scene.add(arrow);

	const maxTrail = 200;
	const trailPositions = new Float32Array(maxTrail * 3);
	const trailGeo = new T.BufferGeometry();
	trailGeo.setAttribute("position", new T.BufferAttribute(trailPositions, 3));
	trailGeo.setDrawRange(0, 0);
	const trailLine = new T.Line(trailGeo, new T.LineBasicMaterial({ color: 0xffd166 }));
	ctx.scene.add(trailLine);

	const surfaceLabel = ctx.addLabel("Loss surface", -1.9, 1.3, -1.9);
	const ballLabel = ctx.addLabel("Ball", 0, 0.4, 0);
	const gradLabel = ctx.addLabel("Descent −∇f", 0, 0.4, 0);

	let builtSurface: SurfaceKind | null = null;
	let trailCount = 0;
	let lastStep = -1;
	const lowColor = new T.Color(0x16324f);
	const midColor = new T.Color(0x2a9d8f);
	const highColor = new T.Color(0xf4a261);
	const tmpColor = new T.Color();

	function rebuildSurface(kind: SurfaceKind) {
		const pos = surfaceGeo.attributes.position as T.BufferAttribute;
		const col = surfaceGeo.attributes.color as T.BufferAttribute;
		let minH = Infinity, maxH = -Infinity;
		const heights = new Float32Array(pos.count);
		for (let i = 0; i < pos.count; i++) {
			const h = surfaceHeight(kind, pos.getX(i), pos.getZ(i));
			heights[i] = h;
			if (h < minH) minH = h;
			if (h > maxH) maxH = h;
		}
		const span = Math.max(0.001, maxH - minH);
		for (let i = 0; i < pos.count; i++) {
			const h = heights[i]!;
			pos.setY(i, h);
			const f = (h - minH) / span;
			if (f < 0.5) tmpColor.lerpColors(lowColor, midColor, f * 2);
			else tmpColor.lerpColors(midColor, highColor, (f - 0.5) * 2);
			col.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
		}
		pos.needsUpdate = true;
		col.needsUpdate = true;
		surfaceGeo.computeVertexNormals();
		builtSurface = kind;
		trailCount = 0;
		lastStep = -1;
		trailGeo.setDrawRange(0, 0);
		surfaceLabel.el.textContent = "Surface · " + kind;
	}

	function pushTrail(x: number, y: number, z: number) {
		if (trailCount >= maxTrail) {
			trailPositions.copyWithin(0, 3, maxTrail * 3);
			trailCount = maxTrail - 1;
		}
		const base = trailCount * 3;
		trailPositions[base] = x;
		trailPositions[base + 1] = y + 0.04;
		trailPositions[base + 2] = z;
		trailCount++;
		trailGeo.attributes.position!.needsUpdate = true;
		trailGeo.setDrawRange(0, trailCount);
	}

	return () => {
		if (builtSurface !== state.surface) rebuildSurface(state.surface);
		const y = surfaceHeight(state.surface, state.x, state.z);
		ball.position.set(state.x, y + 0.14, state.z);
		if (state.step === 0 && lastStep !== 0) {
			trailCount = 0;
			pushTrail(state.x, y, state.z);
			lastStep = 0;
		} else if (state.step !== lastStep) {
			pushTrail(state.x, y, state.z);
			lastStep = state.step;
		}
		const { gx, gz } = surfaceGradient(state.surface, state.x, state.z);
		const norm = Math.hypot(gx, gz);
		if (norm > 0.02) {
			const dir = new V(-gx / norm, 0, -gz / norm);
			const len = Math.min(1.4, 0.35 + norm * 0.45);
			arrow.visible = true;
			arrow.position.set(state.x, y + 0.18, state.z);
			arrow.setDirection(dir);
			arrow.setLength(len, 0.22, 0.12);
			gradLabel.visible = true;
			gradLabel.anchor.set(state.x + dir.x * len, y + 0.38, state.z + dir.z * len);
		} else {
			arrow.visible = false;
			gradLabel.visible = false;
		}
		ballLabel.anchor.set(state.x, y + 0.42, state.z);
		surfaceLabel.anchor.set(-1.9, surfaceHeight(state.surface, -1.9, -1.9) + 0.35, -1.9);
	};
}
