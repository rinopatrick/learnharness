import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export type SurfaceKind = "bowl" | "saddle" | "ripples";

export interface GradientProgress {
	moduleId: string;
	tour: Tour;
	surface: SurfaceKind;
	learningRate: number;
	momentum: number;
	x: number;
	z: number;
	vx: number;
	vz: number;
	step: number;
	completedChallenges?: string[];
}

export const gradientLimit = 2.4;

function clamp(v: number, min: number, max: number) {
	return Math.min(max, Math.max(min, v));
}

export function startPoint(surface: SurfaceKind) {
	if (surface === "bowl") return { x: 1.9, z: 1.5 };
	if (surface === "saddle") return { x: 1.8, z: 0.25 };
	return { x: -1.85, z: 1.65 };
}

export function initialGradient(moduleId: string, tour: Tour, surface: SurfaceKind = "ripples"): GradientProgress {
	const start = startPoint(surface);
	return { moduleId, tour, surface, learningRate: 0.12, momentum: 0.4, x: start.x, z: start.z, vx: 0, vz: 0, step: 0 };
}

export function surfaceHeight(surface: SurfaceKind, x: number, z: number) {
	if (surface === "bowl") return 0.26 * (x * x + z * z);
	if (surface === "saddle") return 0.26 * (x * x - z * z) + 0.045 * (x ** 4 + z ** 4);
	return 0.16 * (x * x + z * z) + 0.42 * Math.sin(1.4 * x) * Math.cos(1.4 * z);
}

export function surfaceGradient(surface: SurfaceKind, x: number, z: number) {
	if (surface === "bowl") return { gx: 0.52 * x, gz: 0.52 * z };
	if (surface === "saddle") {
		return { gx: 0.52 * x + 0.18 * x ** 3, gz: -0.52 * z + 0.18 * z ** 3 };
	}
	return {
		gx: 0.32 * x + 0.588 * Math.cos(1.4 * x) * Math.cos(1.4 * z),
		gz: 0.32 * z - 0.588 * Math.sin(1.4 * x) * Math.sin(1.4 * z),
	};
}

export function gradientMetrics(state: Pick<GradientProgress, "surface" | "x" | "z">) {
	const loss = surfaceHeight(state.surface, state.x, state.z);
	const { gx, gz } = surfaceGradient(state.surface, state.x, state.z);
	return { loss, gx, gz, gradNorm: Math.hypot(gx, gz) };
}

export function stepGradient(state: GradientProgress): GradientProgress {
	const { gx, gz } = surfaceGradient(state.surface, state.x, state.z);
	const vx = clamp(state.momentum * state.vx - state.learningRate * gx, -2, 2);
	const vz = clamp(state.momentum * state.vz - state.learningRate * gz, -2, 2);
	const x = clamp(state.x + vx, -gradientLimit, gradientLimit);
	const z = clamp(state.z + vz, -gradientLimit, gradientLimit);
	return { ...state, x, z, vx, vz, step: state.step + 1 };
}

export function resetGradientBall(state: GradientProgress, surface = state.surface): GradientProgress {
	const start = startPoint(surface);
	return { ...state, surface, x: start.x, z: start.z, vx: 0, vz: 0, step: 0 };
}

export function validGradientProgress(value: unknown, moduleId: string, steps: number): value is GradientProgress {
	return fields(value, ["moduleId", "tour", "surface", "learningRate", "momentum", "x", "z", "vx", "vz", "step", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		(value.surface === "bowl" || value.surface === "saddle" || value.surface === "ripples") &&
		typeof value.learningRate === "number" && Number.isFinite(value.learningRate) && value.learningRate >= 0.02 && value.learningRate <= 0.5 &&
		typeof value.momentum === "number" && Number.isFinite(value.momentum) && value.momentum >= 0 && value.momentum <= 0.95 &&
		typeof value.x === "number" && Number.isFinite(value.x) && value.x >= -gradientLimit && value.x <= gradientLimit &&
		typeof value.z === "number" && Number.isFinite(value.z) && value.z >= -gradientLimit && value.z <= gradientLimit &&
		typeof value.vx === "number" && Number.isFinite(value.vx) && value.vx >= -2 && value.vx <= 2 &&
		typeof value.vz === "number" && Number.isFinite(value.vz) && value.vz >= -2 && value.vz <= 2 &&
		typeof value.step === "number" && Number.isSafeInteger(value.step) && value.step >= 0;
}
