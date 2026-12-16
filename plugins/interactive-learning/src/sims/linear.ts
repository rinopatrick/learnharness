import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export interface LinearProgress {
	moduleId: string;
	tour: Tour;
	scaleX: number;
	scaleY: number;
	shearXY: number;
	rotateZ: number;
	completedChallenges?: string[];
}

export type Mat3 = [
	[number, number, number],
	[number, number, number],
	[number, number, number],
];

export function initialLinear(moduleId: string, tour: Tour): LinearProgress {
	return { moduleId, tour, scaleX: 1.5, scaleY: 1.0, shearXY: 0.5, rotateZ: 20 };
}

export function resetLinearIdentity(state: LinearProgress): LinearProgress {
	return { ...state, scaleX: 1.0, scaleY: 1.0, shearXY: 0, rotateZ: 0 };
}

export function linearMatrix(params: Pick<LinearProgress, "scaleX" | "scaleY" | "shearXY" | "rotateZ">): Mat3 {
	const rad = params.rotateZ * Math.PI / 180;
	const c = Math.cos(rad);
	const s = Math.sin(rad);
	// M = Rz(rotateZ) * ShearXY(shearXY) * Scale(scaleX, scaleY, 1)
	const m00 = c * params.scaleX;
	const m01 = (c * params.shearXY - s) * params.scaleY;
	const m10 = s * params.scaleX;
	const m11 = (s * params.shearXY + c) * params.scaleY;
	return [
		[m00, m01, 0],
		[m10, m11, 0],
		[0, 0, 1],
	];
}

export function lerpMatrix(t: number, target: Mat3): Mat3 {
	const f = Math.min(1, Math.max(0, t));
	const u = 1 - f;
	return [
		[u + f * target[0][0], f * target[0][1], f * target[0][2]],
		[f * target[1][0], u + f * target[1][1], f * target[1][2]],
		[f * target[2][0], f * target[2][1], u + f * target[2][2]],
	];
}

export function linearTransform(params: Pick<LinearProgress, "scaleX" | "scaleY" | "shearXY" | "rotateZ">) {
	const matrix = linearMatrix(params);
	const determinant = matrix[0][0] * matrix[1][1] - matrix[0][1] * matrix[1][0];
	const orientation = Math.abs(determinant) < 1e-6 ? "Collapsed" : determinant > 0 ? "Preserved" : "Flipped";
	const basis: [[number, number, number], [number, number, number], [number, number, number]] = [
		[matrix[0][0], matrix[1][0], matrix[2][0]],
		[matrix[0][1], matrix[1][1], matrix[2][1]],
		[matrix[0][2], matrix[1][2], matrix[2][2]],
	];
	return { matrix, basis, determinant, orientation };
}

export function validLinearProgress(value: unknown, moduleId: string, steps: number): value is LinearProgress {
	return fields(value, ["moduleId", "tour", "scaleX", "scaleY", "shearXY", "rotateZ", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		typeof value.scaleX === "number" && Number.isFinite(value.scaleX) && value.scaleX >= -2 && value.scaleX <= 2 &&
		typeof value.scaleY === "number" && Number.isFinite(value.scaleY) && value.scaleY >= -2 && value.scaleY <= 2 &&
		typeof value.shearXY === "number" && Number.isFinite(value.shearXY) && value.shearXY >= -1.5 && value.shearXY <= 1.5 &&
		typeof value.rotateZ === "number" && Number.isFinite(value.rotateZ) && value.rotateZ >= -180 && value.rotateZ <= 180;
}
