import * as T from "three";
import { lerpMatrix, linearTransform, type LinearProgress } from "../sims/linear.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

export function buildLinearScene(ctx: SceneBuildContext, state: LinearProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(4, 6, 5);
	ctx.poses.Overview = [new V(3.8, 3.0, 4.8), new V(0.5, 0.5, 0.35)];
	ctx.poses.Top = [new V(0.5, 0.5, 5.8), new V(0.5, 0.5, 0.35)];
	ctx.poses.Axes = [new V(2.9, 1.5, 3.6), new V(0.4, 0.4, 0.25)];

	// Reference XY grid at z = 0.
	const grid = new T.GridHelper(6, 12, 0x334155, 0x1e293b);
	grid.rotation.x = Math.PI / 2;
	ctx.scene.add(grid);

	// Unit cube [0, 1]^3 geometry.
	const unitBox = new T.BoxGeometry(1, 1, 1);
	unitBox.translate(0.5, 0.5, 0.5);
	const unitEdges = new T.LineSegments(
		new T.EdgesGeometry(unitBox),
		new T.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55 }),
	);
	ctx.scene.add(unitEdges);

	// Transformed parallelepiped using direct Matrix4.
	const solidMat = new T.MeshStandardMaterial({
		color: 0x38bdf8, transparent: true, opacity: 0.38, roughness: 0.3, side: T.DoubleSide, depthWrite: false,
	});
	const transformedMesh = new T.Mesh(unitBox, solidMat);
	transformedMesh.matrixAutoUpdate = false;
	const transformedEdges = new T.LineSegments(
		new T.EdgesGeometry(unitBox),
		new T.LineBasicMaterial({ color: 0xe0f2fe }),
	);
	transformedEdges.matrixAutoUpdate = false;
	ctx.scene.add(transformedMesh, transformedEdges);

	const origin = new V(0, 0, 0);
	const e1Arrow = new T.ArrowHelper(new V(1, 0, 0), origin, 1, 0xff595e, 0.2, 0.11);
	const e2Arrow = new T.ArrowHelper(new V(0, 1, 0), origin, 1, 0x8ac926, 0.2, 0.11);
	const e3Arrow = new T.ArrowHelper(new V(0, 0, 1), origin, 1, 0x38bdf8, 0.2, 0.11);
	ctx.scene.add(e1Arrow, e2Arrow, e3Arrow);

	const e1Label = ctx.addLabel("î (e1)", 1.15, 0, 0);
	const e2Label = ctx.addLabel("ĵ (e2)", 0, 1.15, 0);
	const e3Label = ctx.addLabel("k̂ (e3)", 0, 0, 1.15);
	const cubeLabel = ctx.addLabel("Transformed", 0.5, 0.5, 1.2);

	const mat4 = new T.Matrix4();
	const v1 = new V(), v2 = new V(), v3 = new V();

	function setBasisArrow(arrow: T.ArrowHelper, vec: T.Vector3, label: { visible: boolean; anchor: T.Vector3 }) {
		const len = vec.length();
		if (len < 0.04) {
			arrow.visible = false;
			label.visible = false;
			return;
		}
		arrow.visible = true;
		arrow.setDirection(vec.clone().normalize());
		arrow.setLength(len, Math.min(0.24, len * 0.32), Math.min(0.13, len * 0.18));
		label.visible = true;
		label.anchor.copy(vec).multiplyScalar(1.12);
	}

	return (simTime, _view, _dt, playing) => {
		const { matrix, determinant } = linearTransform(state);
		const morph = playing ? 0.5 - 0.5 * Math.cos(simTime * 1.4) : 1;
		const m = lerpMatrix(morph, matrix);
		mat4.set(
			m[0][0], m[0][1], m[0][2], 0,
			m[1][0], m[1][1], m[1][2], 0,
			m[2][0], m[2][1], m[2][2], 0,
			0, 0, 0, 1,
		);
		transformedMesh.matrix.copy(mat4);
		transformedEdges.matrix.copy(mat4);

		const curDet = m[0][0] * m[1][1] - m[0][1] * m[1][0];
		if (Math.abs(curDet) < 0.02) solidMat.color.setHex(0xffd166);
		else if (curDet < 0) solidMat.color.setHex(0xff6b6b);
		else solidMat.color.setHex(0x38bdf8);

		v1.set(m[0][0], m[1][0], m[2][0]);
		v2.set(m[0][1], m[1][1], m[2][1]);
		v3.set(m[0][2], m[1][2], m[2][2]);
		setBasisArrow(e1Arrow, v1, e1Label);
		setBasisArrow(e2Arrow, v2, e2Label);
		setBasisArrow(e3Arrow, v3, e3Label);

		cubeLabel.el.textContent = "det = " + determinant.toFixed(2);
		cubeLabel.anchor.set((v1.x + v2.x + v3.x) * 0.5, (v1.y + v2.y + v3.y) * 0.5 + 0.3, (v1.z + v2.z + v3.z) * 0.5 + 0.15);
	};
}
