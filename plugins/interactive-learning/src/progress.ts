import { validPattern, type Detector } from "./double-slit.ts";

export interface Tour {
	status: "free" | "playing" | "paused" | "skipped" | "finished";
	step: number;
}

export interface SlitProgress {
	moduleId: string;
	tour: Tour;
	detector: Detector;
}

export function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value) &&
		Object.keys(value).every(key => keys.includes(key));
}

export function validTour(value: unknown, steps: number): value is Tour {
	return fields(value, ["step", "status"]) && typeof value.status === "string" &&
		["free", "playing", "paused", "skipped", "finished"].includes(value.status) &&
		typeof value.step === "number" && Number.isInteger(value.step) && value.step >= 0 && value.step < steps;
}

export function validSlitProgress(value: unknown, moduleId: string, steps: number): value is SlitProgress {
	return fields(value, ["moduleId", "tour", "detector"]) && value.moduleId === moduleId &&
		validTour(value.tour, steps) && fields(value.detector, ["active", "frozen"]) &&
		validPattern(value.detector.active) && (value.detector.frozen === undefined || validPattern(value.detector.frozen));
}
