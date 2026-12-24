import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export interface MoleculeProgress {
	moduleId: string;
	tour: Tour;
	bondingPairs: number;
	lonePairs: number;
	completedChallenges?: string[];
}

export type Vec3 = [number, number, number];

export function initialMolecule(moduleId: string, tour: Tour): MoleculeProgress {
	return { moduleId, tour, bondingPairs: 4, lonePairs: 0 };
}

export function clampMolecule(bondingPairs: number, lonePairs: number, changed: "bonding" | "lone") {
	let b = Math.min(6, Math.max(2, Math.round(bondingPairs)));
	let l = Math.min(3, Math.max(0, Math.round(lonePairs)));
	if (b + l > 6) {
		if (changed === "bonding") l = Math.max(0, 6 - b);
		else b = Math.max(2, 6 - l);
	}
	return { bondingPairs: b, lonePairs: l };
}

function unit(x: number, y: number, z: number): Vec3 {
	const len = Math.hypot(x, y, z) || 1;
	return [x / len, y / len, z / len];
}

// Electron domain positions ordered so lone pairs take the first slots
// (equatorial first for steric 5, opposite axial first for steric 6).
function domainDirections(steric: number): Vec3[] {
	if (steric === 2) return [[1, 0, 0], [-1, 0, 0]];
	if (steric === 3) {
		return [
			[0, 1, 0],
			unit(Math.sqrt(3) / 2, -0.5, 0),
			unit(-Math.sqrt(3) / 2, -0.5, 0),
		];
	}
	if (steric === 4) {
		return [
			unit(0, 1, 0),
			unit(Math.sqrt(8 / 9), -1 / 3, 0),
			unit(-Math.sqrt(2 / 9), -1 / 3, Math.sqrt(2 / 3)),
			unit(-Math.sqrt(2 / 9), -1 / 3, -Math.sqrt(2 / 3)),
		];
	}
	if (steric === 5) {
		// 3 equatorial first (so lone pairs occupy equatorial positions), then 2 axial.
		return [
			[1, 0, 0],
			unit(-0.5, 0, Math.sqrt(3) / 2),
			unit(-0.5, 0, -Math.sqrt(3) / 2),
			[0, 1, 0],
			[0, -1, 0],
		];
	}
	// Steric 6: axial trans pair first (so 2 lone pairs sit 180° apart -> square planar).
	return [
		[0, 1, 0],
		[0, -1, 0],
		[1, 0, 0],
		[-1, 0, 0],
		[0, 0, 1],
		[0, 0, -1],
	];
}

interface VseprMeta {
	shape: string;
	electronGeometry: string;
	idealAngle: string;
	polar: boolean;
}

const table: Record<string, VseprMeta> = {
	"2-0": { shape: "Linear", electronGeometry: "Linear", idealAngle: "180°", polar: false },
	"3-0": { shape: "Trigonal planar", electronGeometry: "Trigonal planar", idealAngle: "120°", polar: false },
	"2-1": { shape: "Bent", electronGeometry: "Trigonal planar", idealAngle: "~118°", polar: true },
	"4-0": { shape: "Tetrahedral", electronGeometry: "Tetrahedral", idealAngle: "109.5°", polar: false },
	"3-1": { shape: "Trigonal pyramidal", electronGeometry: "Tetrahedral", idealAngle: "~107°", polar: true },
	"2-2": { shape: "Bent", electronGeometry: "Tetrahedral", idealAngle: "~104.5°", polar: true },
	"5-0": { shape: "Trigonal bipyramidal", electronGeometry: "Trigonal bipyramidal", idealAngle: "90° / 120°", polar: false },
	"4-1": { shape: "Seesaw", electronGeometry: "Trigonal bipyramidal", idealAngle: "<90° / <120°", polar: true },
	"3-2": { shape: "T-shaped", electronGeometry: "Trigonal bipyramidal", idealAngle: "<90°", polar: true },
	"2-3": { shape: "Linear", electronGeometry: "Trigonal bipyramidal", idealAngle: "180°", polar: false },
	"6-0": { shape: "Octahedral", electronGeometry: "Octahedral", idealAngle: "90°", polar: false },
	"5-1": { shape: "Square pyramidal", electronGeometry: "Octahedral", idealAngle: "<90°", polar: true },
	"4-2": { shape: "Square planar", electronGeometry: "Octahedral", idealAngle: "90°", polar: false },
	"3-3": { shape: "T-shaped", electronGeometry: "Octahedral", idealAngle: "90°", polar: true },
};

export function moleculeGeometry(bondingPairs: number, lonePairs: number) {
	const clamped = clampMolecule(bondingPairs, lonePairs, "bonding");
	const steric = clamped.bondingPairs + clamped.lonePairs;
	const dirs = domainDirections(steric);
	const loneVectors = dirs.slice(0, clamped.lonePairs);
	const bondVectors = dirs.slice(clamped.lonePairs, steric);
	const meta = table[clamped.bondingPairs + "-" + clamped.lonePairs] ?? {
		shape: "Symmetric",
		electronGeometry: "Steric " + steric,
		idealAngle: "90°",
		polar: false,
	};
	return { ...clamped, steric, ...meta, bondVectors, loneVectors };
}

export function validMoleculeProgress(value: unknown, moduleId: string, steps: number): value is MoleculeProgress {
	return fields(value, ["moduleId", "tour", "bondingPairs", "lonePairs", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		typeof value.bondingPairs === "number" && Number.isInteger(value.bondingPairs) && value.bondingPairs >= 2 && value.bondingPairs <= 6 &&
		typeof value.lonePairs === "number" && Number.isInteger(value.lonePairs) && value.lonePairs >= 0 && value.lonePairs <= 3 &&
		value.bondingPairs + value.lonePairs >= 2 && value.bondingPairs + value.lonePairs <= 6;
}
