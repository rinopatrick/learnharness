import * as T from "three";
import { moleculeGeometry, type MoleculeProgress } from "../sims/molecule.ts";
import type { SceneBuildContext, SceneDrawFn } from "./context.ts";

export function buildMoleculeScene(ctx: SceneBuildContext, state: MoleculeProgress): SceneDrawFn {
	const V = T.Vector3;
	ctx.directional.position.set(4, 6, 5);
	ctx.poses.Overview = [new V(3.6, 2.4, 4.2), new V(0, 0, 0)];
	ctx.poses.Equatorial = [new V(0, 5.2, 0.01), new V(0, 0, 0)];
	ctx.poses.Axial = [new V(5.0, 0.3, 0.4), new V(0, 0, 0)];

	const group = new T.Group();
	ctx.scene.add(group);

	const centerMat = new T.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, metalness: 0.15 });
	const atomMat = new T.MeshStandardMaterial({ color: 0xf4f1de, roughness: 0.4, metalness: 0.1 });
	const bondMat = new T.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.45, metalness: 0.3 });
	const lobeMat = new T.MeshStandardMaterial({
		color: 0xffd166, transparent: true, opacity: 0.34, roughness: 0.25, depthWrite: false,
	});
	const electronMat = new T.MeshBasicMaterial({ color: 0xffe066 });

	const center = new T.Mesh(new T.SphereGeometry(0.42, 40, 32), centerMat);
	group.add(center);

	const bondLen = 1.68;
	const stickGeo = new T.CylinderGeometry(0.08, 0.08, bondLen, 20);
	const outerGeo = new T.SphereGeometry(0.28, 32, 24);
	const bonds = Array.from({ length: 6 }, () => {
		const stick = new T.Mesh(stickGeo, bondMat);
		const atom = new T.Mesh(outerGeo, atomMat);
		group.add(stick, atom);
		return { stick, atom };
	});

	const lobeGeo = new T.SphereGeometry(0.36, 28, 20);
	const dotGeo = new T.SphereGeometry(0.075, 16, 12);
	const lobes = Array.from({ length: 3 }, () => {
		const holder = new T.Group();
		const shell = new T.Mesh(lobeGeo, lobeMat);
		shell.scale.set(0.72, 1.35, 0.72);
		shell.position.y = 0.92;
		const e1 = new T.Mesh(dotGeo, electronMat);
		const e2 = new T.Mesh(dotGeo, electronMat);
		e1.position.set(-0.11, 1.05, 0);
		e2.position.set(0.11, 1.05, 0);
		holder.add(shell, e1, e2);
		group.add(holder);
		return holder;
	});

	const centerLabel = ctx.addLabel("Central atom", 0, -0.58, 0);
	const bondLabel = ctx.addLabel("Bonding atom", 0, 1.8, 0);
	const loneLabel = ctx.addLabel("Lone pair", 0, 1.4, 0);
	const up = new V(0, 1, 0);
	const worldPos = new V();

	return t => {
		group.rotation.y = t * 0.55;
		const geom = moleculeGeometry(state.bondingPairs, state.lonePairs);
		for (let i = 0; i < bonds.length; i++) {
			const pair = bonds[i]!;
			const vec = geom.bondVectors[i];
			if (!vec) {
				pair.stick.visible = pair.atom.visible = false;
				continue;
			}
			const dir = new V(vec[0], vec[1], vec[2]);
			pair.stick.visible = pair.atom.visible = true;
			pair.stick.position.copy(dir).multiplyScalar(bondLen / 2);
			pair.stick.quaternion.setFromUnitVectors(up, dir);
			pair.atom.position.copy(dir).multiplyScalar(bondLen);
		}
		for (let i = 0; i < lobes.length; i++) {
			const holder = lobes[i]!;
			const vec = geom.loneVectors[i];
			if (!vec) { holder.visible = false; continue; }
			const dir = new V(vec[0], vec[1], vec[2]);
			holder.visible = true;
			holder.quaternion.setFromUnitVectors(up, dir);
		}

		group.updateMatrixWorld();
		centerLabel.anchor.set(0, -0.62, 0);
		centerLabel.el.textContent = geom.shape + " · " + geom.idealAngle;
		const firstBond = geom.bondVectors[0];
		if (firstBond) {
			worldPos.set(firstBond[0] * (bondLen + 0.35), firstBond[1] * (bondLen + 0.35), firstBond[2] * (bondLen + 0.35))
				.applyMatrix4(group.matrixWorld);
			bondLabel.visible = true;
			bondLabel.anchor.copy(worldPos);
		} else {
			bondLabel.visible = false;
		}
		const firstLone = geom.loneVectors[0];
		if (firstLone) {
			worldPos.set(firstLone[0] * 1.45, firstLone[1] * 1.45, firstLone[2] * 1.45)
				.applyMatrix4(group.matrixWorld);
			loneLabel.visible = true;
			loneLabel.anchor.copy(worldPos);
		} else {
			loneLabel.visible = false;
		}
	};
}
