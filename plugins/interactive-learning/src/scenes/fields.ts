import * as T from "three";
import { electricFieldAt, type FieldsProgress } from "../sims/fields.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

function chargeColor(q: number) {
	if (q > 0.01) return 0xff5d73;
	if (q < -0.01) return 0x4ea8de;
	return 0x94a3b8;
}

export function buildFieldsScene(ctx: SceneBuildContext, state: FieldsProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(3, 6, 5);
	ctx.poses.Overview = [new V(2.4, 3.6, 5.8), new V(0, 0.15, 0)];
	ctx.poses.Top = [new V(0, 6.8, 0.01), new V(0, 0, 0)];
	ctx.poses.Probe = [new V(0.6, 1.5, 3.3), new V(0, 0.45, 0)];

	const q1Mat = new T.MeshStandardMaterial({ color: 0xff5d73, roughness: 0.3 });
	const q2Mat = new T.MeshStandardMaterial({ color: 0x4ea8de, roughness: 0.3 });
	const q1Mesh = ctx.mesh(new T.SphereGeometry(0.28, 32, 24), q1Mat);
	const q2Mesh = ctx.mesh(new T.SphereGeometry(0.28, 32, 24), q2Mat);

	// 3D grid of field sample arrows (5 × 3 × 3 = 45 points).
	const samples: { pos: T.Vector3; arrow: T.ArrowHelper }[] = [];
	for (const x of [-2.2, -1.1, 0, 1.1, 2.2]) {
		for (const y of [-1.0, 0, 1.0]) {
			for (const z of [-1.2, 0, 1.2]) {
				const pos = new V(x, y, z);
				const arrow = new T.ArrowHelper(new V(1, 0, 0), pos, 0.35, 0x93c5fd, 0.12, 0.07);
				ctx.scene.add(arrow);
				samples.push({ pos, arrow });
			}
		}
	}

	const probeY = 0.65;
	const probeMesh = ctx.sphere(0.14, 0xffd166, true);
	const probeArrow = new T.ArrowHelper(new V(1, 0, 0), new V(0, probeY, 0), 0.7, 0x72efdd, 0.22, 0.13);
	ctx.scene.add(probeArrow);

	const q1Label = ctx.addLabel("q1", -1.2, 0.48, 0);
	const q2Label = ctx.addLabel("q2", 1.2, 0.48, 0);
	const probeLabel = ctx.addLabel("Test probe", 0, probeY + 0.35, 0);
	const netLabel = ctx.addLabel("Net E-field", 0, probeY + 0.35, 0);

	const weakColor = new T.Color(0x60a5fa);
	const strongColor = new T.Color(0xfbbf24);
	const arrowColor = new T.Color();
	const dirVec = new V();

	return t => {
		const half = state.separation / 2;
		q1Mesh.position.set(-half, 0, 0);
		q2Mesh.position.set(half, 0, 0);
		q1Mat.color.setHex(chargeColor(state.charge1));
		q2Mat.color.setHex(chargeColor(state.charge2));
		q1Mesh.scale.setScalar(0.68 + Math.abs(state.charge1) * 0.15);
		q2Mesh.scale.setScalar(0.68 + Math.abs(state.charge2) * 0.15);

		const pulse = 1 + 0.1 * Math.sin(t * 3.2);
		for (const sample of samples) {
			const dist1 = sample.pos.distanceTo(q1Mesh.position);
			const dist2 = sample.pos.distanceTo(q2Mesh.position);
			if (dist1 < 0.48 || dist2 < 0.48) {
				sample.arrow.visible = false;
				continue;
			}
			const field = electricFieldAt(state, sample.pos.x, sample.pos.y, sample.pos.z);
			if (field.magnitude < 0.05) {
				sample.arrow.visible = false;
				continue;
			}
			sample.arrow.visible = true;
			dirVec.set(field.ex, field.ey, field.ez).normalize();
			const strength = Math.min(1, Math.log10(1 + field.magnitude) / 2.2);
			const len = (0.2 + strength * 0.42) * pulse;
			sample.arrow.setDirection(dirVec);
			sample.arrow.setLength(len, Math.min(0.16, len * 0.38), Math.min(0.09, len * 0.22));
			arrowColor.lerpColors(weakColor, strongColor, strength);
			sample.arrow.setColor(arrowColor);
		}

		probeMesh.position.set(state.probeX, probeY, 0);
		const atProbe = electricFieldAt(state, state.probeX, probeY, 0);
		if (atProbe.magnitude > 0.05) {
			dirVec.set(atProbe.ex, atProbe.ey, atProbe.ez).normalize();
			const len = Math.min(1.5, 0.35 + Math.log10(1 + atProbe.magnitude) * 0.55);
			probeArrow.visible = true;
			probeArrow.position.set(state.probeX, probeY, 0);
			probeArrow.setDirection(dirVec);
			probeArrow.setLength(len, 0.22, 0.12);
			netLabel.visible = true;
			netLabel.anchor.set(state.probeX + dirVec.x * len, probeY + dirVec.y * len + 0.2, dirVec.z * len);
		} else {
			probeArrow.visible = false;
			netLabel.visible = false;
		}

		q1Label.el.textContent = "q1 · " + (state.charge1 > 0 ? "+" : "") + state.charge1.toFixed(1) + " μC";
		q2Label.el.textContent = "q2 · " + (state.charge2 > 0 ? "+" : "") + state.charge2.toFixed(1) + " μC";
		q1Label.anchor.set(-half, -0.52, 0);
		q2Label.anchor.set(half, -0.52, 0);
		probeLabel.anchor.set(state.probeX, probeY + 0.34, 0);
	};
}
