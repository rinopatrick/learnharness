import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export interface FieldsProgress {
	moduleId: string;
	tour: Tour;
	charge1: number;
	charge2: number;
	separation: number;
	probeX: number;
	completedChallenges?: string[];
}

// k_e in kN·m² / (C·μC) so q in μC and r in m yields E in kN/C and V in kV.
const COULOMB_K = 8.98755;
const SOFTENING_SQ = 0.04;

export function initialFields(moduleId: string, tour: Tour): FieldsProgress {
	return { moduleId, tour, charge1: 2, charge2: -2, separation: 2.4, probeX: 0 };
}

export function electricFieldAt(
	params: Pick<FieldsProgress, "charge1" | "charge2" | "separation">,
	px: number,
	py: number,
	pz: number,
) {
	const half = params.separation / 2;
	const sources = [
		{ q: params.charge1, x: -half, y: 0, z: 0 },
		{ q: params.charge2, x: half, y: 0, z: 0 },
	];
	let ex = 0, ey = 0, ez = 0, potential = 0;
	for (const s of sources) {
		const dx = px - s.x;
		const dy = py - s.y;
		const dz = pz - s.z;
		const r2 = dx * dx + dy * dy + dz * dz + SOFTENING_SQ;
		const r = Math.sqrt(r2);
		const factor = COULOMB_K * s.q / (r2 * r);
		ex += factor * dx;
		ey += factor * dy;
		ez += factor * dz;
		potential += COULOMB_K * s.q / r;
	}
	const magnitude = Math.hypot(ex, ey, ez);
	const angleDeg = magnitude > 1e-6 ? Math.atan2(ey, ex) * 180 / Math.PI : 0;
	return { ex, ey, ez, magnitude, angleDeg, potential };
}

export function validFieldsProgress(value: unknown, moduleId: string, steps: number): value is FieldsProgress {
	return fields(value, ["moduleId", "tour", "charge1", "charge2", "separation", "probeX", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		typeof value.charge1 === "number" && Number.isFinite(value.charge1) && value.charge1 >= -3 && value.charge1 <= 3 &&
		typeof value.charge2 === "number" && Number.isFinite(value.charge2) && value.charge2 >= -3 && value.charge2 <= 3 &&
		typeof value.separation === "number" && Number.isFinite(value.separation) && value.separation >= 1 && value.separation <= 4 &&
		typeof value.probeX === "number" && Number.isFinite(value.probeX) && value.probeX >= -2.5 && value.probeX <= 2.5;
}
