import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export interface OpticsProgress {
	moduleId: string;
	tour: Tour;
	incidence: number;
	n1: number;
	n2: number;
	completedChallenges?: string[];
}

export function initialOptics(moduleId: string, tour: Tour): OpticsProgress {
	return { moduleId, tour, incidence: 40, n1: 1.5, n2: 1.0 };
}

export function refract(incidenceDeg: number, n1: number, n2: number) {
	const theta1 = incidenceDeg * Math.PI / 180;
	const sin1 = Math.sin(theta1);
	const cos1 = Math.cos(theta1);
	const sin2 = (n1 / n2) * sin1;
	const criticalAngleDeg = n1 > n2 ? Math.asin(n2 / n1) * 180 / Math.PI : null;
	if (sin2 >= 1) {
		return {
			incidenceDeg,
			n1,
			n2,
			sinRefracted: sin2,
			refractedDeg: null as number | null,
			totalInternalReflection: true,
			criticalAngleDeg,
			reflectance: 1,
		};
	}
	const theta2 = Math.asin(sin2);
	const cos2 = Math.cos(theta2);
	const rs = ((n1 * cos1 - n2 * cos2) / (n1 * cos1 + n2 * cos2)) ** 2;
	const rp = ((n1 * cos2 - n2 * cos1) / (n1 * cos2 + n2 * cos1)) ** 2;
	return {
		incidenceDeg,
		n1,
		n2,
		sinRefracted: sin2,
		refractedDeg: theta2 * 180 / Math.PI,
		totalInternalReflection: false,
		criticalAngleDeg,
		reflectance: 0.5 * (rs + rp),
	};
}

export function validOpticsProgress(value: unknown, moduleId: string, steps: number): value is OpticsProgress {
	return fields(value, ["moduleId", "tour", "incidence", "n1", "n2", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		typeof value.incidence === "number" && Number.isFinite(value.incidence) && value.incidence >= 0 && value.incidence <= 85 &&
		typeof value.n1 === "number" && Number.isFinite(value.n1) && value.n1 >= 1 && value.n1 <= 2.42 &&
		typeof value.n2 === "number" && Number.isFinite(value.n2) && value.n2 >= 1 && value.n2 <= 2.42;
}
