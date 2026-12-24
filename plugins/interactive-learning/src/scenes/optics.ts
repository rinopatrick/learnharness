import * as T from "three";
import { refract, type OpticsProgress } from "../sims/optics.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

function orientRay(mesh: T.Mesh, from: T.Vector3, to: T.Vector3) {
	const dir = to.clone().sub(from);
	const len = dir.length();
	if (len < 1e-4) { mesh.visible = false; return; }
	mesh.visible = true;
	mesh.position.copy(from).add(to).multiplyScalar(0.5);
	mesh.scale.set(1, len, 1);
	mesh.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
}

export function buildOpticsScene(ctx: SceneBuildContext, state: OpticsProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(3, 6, 5);
	ctx.poses.Overview = [new V(2.8, 1.9, 6.2), new V(0, 0, 0)];
	ctx.poses.Interface = [new V(0, 0.15, 4.8), new V(0, 0, 0)];
	ctx.poses.Side = [new V(5.2, 0.8, 2.4), new V(0, 0, 0)];

	const upperMat = new T.MeshStandardMaterial({
		color: 0x3b82f6, transparent: true, opacity: 0.14, roughness: 0.25, depthWrite: false,
	});
	const lowerMat = new T.MeshStandardMaterial({
		color: 0x06b6d4, transparent: true, opacity: 0.24, roughness: 0.2, depthWrite: false,
	});
	ctx.mesh(new T.BoxGeometry(6.8, 2.4, 2.2), upperMat, 0, 1.2, 0);
	ctx.mesh(new T.BoxGeometry(6.8, 2.4, 2.2), lowerMat, 0, -1.2, 0);
	ctx.mesh(new T.BoxGeometry(6.9, 0.025, 2.3), new T.MeshBasicMaterial({ color: 0x94a3b8 }), 0, 0, 0);

	// Normal line at x = 0.
	const normalGeo = new T.BufferGeometry().setFromPoints([new V(0, -2.3, 0), new V(0, 2.3, 0)]);
	ctx.scene.add(new T.Line(normalGeo, new T.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.7 })));

	const rayGeo = new T.CylinderGeometry(0.036, 0.036, 1, 16);
	const incidentMat = new T.MeshBasicMaterial({ color: 0xffe066 });
	const reflectedMat = new T.MeshBasicMaterial({ color: 0xff9f68, transparent: true, opacity: 0.6 });
	const refractedMat = new T.MeshBasicMaterial({ color: 0x72efdd });
	const incidentRay = ctx.mesh(rayGeo, incidentMat);
	const reflectedRay = ctx.mesh(rayGeo, reflectedMat);
	const refractedRay = ctx.mesh(rayGeo, refractedMat);

	const pulseGeo = new T.SphereGeometry(0.075, 16, 12);
	const incPulse = ctx.mesh(pulseGeo, incidentMat);
	const refPulse = ctx.mesh(pulseGeo, reflectedMat);
	const fraPulse = ctx.mesh(pulseGeo, refractedMat);

	const m1Label = ctx.addLabel("Medium 1", -2.5, 1.75, 0);
	const m2Label = ctx.addLabel("Medium 2", -2.5, -1.75, 0);
	const normalLabel = ctx.addLabel("Normal", 0, 2.1, 0);
	const incLabel = ctx.addLabel("Incident ray", -1.4, 1.4, 0);
	const refLabel = ctx.addLabel("Reflected ray", 1.4, 1.4, 0);
	const fraLabel = ctx.addLabel("Refracted ray", 1.4, -1.4, 0);

	const origin = new V(0, 0, 0);
	const len = 2.55;

	return t => {
		const res = refract(state.incidence, state.n1, state.n2);
		const th1 = state.incidence * Math.PI / 180;
		const incStart = new V(-len * Math.sin(th1), len * Math.cos(th1), 0);
		const refEnd = new V(len * Math.sin(th1), len * Math.cos(th1), 0);

		upperMat.opacity = 0.08 + ((state.n1 - 1) / 1.42) * 0.24;
		lowerMat.opacity = 0.08 + ((state.n2 - 1) / 1.42) * 0.28;
		orientRay(incidentRay, incStart, origin);
		orientRay(reflectedRay, origin, refEnd);
		reflectedMat.opacity = res.totalInternalReflection ? 1 : Math.max(0.28, res.reflectance);

		const phase = (t * 0.85) % 1;
		incPulse.position.lerpVectors(incStart, origin, phase);
		refPulse.position.lerpVectors(origin, refEnd, phase);
		refPulse.visible = true;

		if (!res.totalInternalReflection && res.refractedDeg !== null) {
			const th2 = res.refractedDeg * Math.PI / 180;
			const fraEnd = new V(len * Math.sin(th2), -len * Math.cos(th2), 0);
			orientRay(refractedRay, origin, fraEnd);
			fraPulse.visible = true;
			fraPulse.position.lerpVectors(origin, fraEnd, phase);
			fraLabel.visible = true;
			fraLabel.el.textContent = "Refracted · " + res.refractedDeg.toFixed(1) + "°";
			fraLabel.anchor.copy(fraEnd).multiplyScalar(0.68).add(new V(0, -0.18, 0));
		} else {
			refractedRay.visible = false;
			fraPulse.visible = false;
			fraLabel.visible = true;
			fraLabel.el.textContent = "Total internal reflection";
			fraLabel.anchor.set(1.2, -0.5, 0);
		}

		m1Label.el.textContent = "Medium 1 · n = " + state.n1.toFixed(2);
		m2Label.el.textContent = "Medium 2 · n = " + state.n2.toFixed(2);
		normalLabel.visible = true;
		incLabel.anchor.copy(incStart).multiplyScalar(0.68).add(new V(0, 0.22, 0));
		refLabel.anchor.copy(refEnd).multiplyScalar(0.68).add(new V(0, 0.22, 0));
	};
}
