import { fields, optionalCompletedChallenges, validTour, type Tour } from "../progress.ts";

export interface OscillatorProgress {
	moduleId: string;
	tour: Tour;
	stiffness: number;
	mass: number;
	damping: number;
	displacement: number;
	velocity: number;
	elapsed: number;
	completedChallenges?: string[];
}

export function initialOscillator(moduleId: string, tour: Tour): OscillatorProgress {
	return { moduleId, tour, stiffness: 20, mass: 1.0, damping: 0.4, displacement: 1.0, velocity: 0, elapsed: 0 };
}

function rk4Substep(x: number, v: number, k: number, m: number, c: number, h: number) {
	const acc = (pos: number, vel: number) => (-k * pos - c * vel) / m;
	const k1x = v;
	const k1v = acc(x, v);
	const k2x = v + 0.5 * h * k1v;
	const k2v = acc(x + 0.5 * h * k1x, v + 0.5 * h * k1v);
	const k3x = v + 0.5 * h * k2v;
	const k3v = acc(x + 0.5 * h * k2x, v + 0.5 * h * k2v);
	const k4x = v + h * k3v;
	const k4v = acc(x + h * k3x, v + h * k3v);
	return {
		x: x + (h / 6) * (k1x + 2 * k2x + 2 * k3x + k4x),
		v: v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v),
	};
}

export function stepOscillator(state: OscillatorProgress, dtSeconds: number): OscillatorProgress {
	const total = Math.min(Math.max(0, dtSeconds), 0.5);
	const substeps = Math.max(1, Math.ceil(total / 0.01));
	const h = total / substeps;
	let x = state.displacement;
	let v = state.velocity;
	for (let i = 0; i < substeps; i++) {
		const next = rk4Substep(x, v, state.stiffness, state.mass, state.damping, h);
		x = next.x;
		v = next.v;
	}
	return {
		...state,
		displacement: Math.min(4, Math.max(-4, x)),
		velocity: Math.min(50, Math.max(-50, v)),
		elapsed: state.elapsed + total,
	};
}

export function resetOscillator(state: OscillatorProgress): OscillatorProgress {
	return { ...state, displacement: 1.0, velocity: 0, elapsed: 0 };
}

export function oscillatorMetrics(state: Pick<OscillatorProgress, "stiffness" | "mass" | "damping" | "displacement" | "velocity">) {
	const omega0 = Math.sqrt(state.stiffness / state.mass);
	const freqHz = omega0 / (2 * Math.PI);
	const zeta = state.damping / (2 * Math.sqrt(state.stiffness * state.mass));
	const regime = Math.abs(zeta - 1) < 0.05 ? "Critically damped" : zeta < 1 ? "Underdamped" : "Overdamped";
	const force = -state.stiffness * state.displacement;
	const kinetic = 0.5 * state.mass * state.velocity * state.velocity;
	const potential = 0.5 * state.stiffness * state.displacement * state.displacement;
	return { omega0, freqHz, zeta, regime, force, kinetic, potential, energy: kinetic + potential };
}

export function sampleOscillatorWaveform(
	params: Pick<OscillatorProgress, "stiffness" | "mass" | "damping">,
	durationSec = 10,
	samples = 240,
) {
	const count = Math.max(2, Math.floor(samples));
	const dt = durationSec / (count - 1);
	let x = 1.0, v = 0;
	const points: { t: number; x: number }[] = [{ t: 0, x }];
	for (let i = 1; i < count; i++) {
		const substeps = Math.max(1, Math.ceil(dt / 0.01));
		const h = dt / substeps;
		for (let j = 0; j < substeps; j++) {
			const next = rk4Substep(x, v, params.stiffness, params.mass, params.damping, h);
			x = next.x;
			v = next.v;
		}
		points.push({ t: i * dt, x });
	}
	return points;
}

export function validOscillatorProgress(value: unknown, moduleId: string, steps: number): value is OscillatorProgress {
	return fields(value, ["moduleId", "tour", "stiffness", "mass", "damping", "displacement", "velocity", "elapsed", "completedChallenges"]) &&
		value.moduleId === moduleId &&
		validTour(value.tour, steps) &&
		optionalCompletedChallenges(value.completedChallenges) &&
		typeof value.stiffness === "number" && Number.isFinite(value.stiffness) && value.stiffness >= 5 && value.stiffness <= 50 &&
		typeof value.mass === "number" && Number.isFinite(value.mass) && value.mass >= 0.5 && value.mass <= 5 &&
		typeof value.damping === "number" && Number.isFinite(value.damping) && value.damping >= 0 && value.damping <= 4 &&
		typeof value.displacement === "number" && Number.isFinite(value.displacement) && value.displacement >= -4 && value.displacement <= 4 &&
		typeof value.velocity === "number" && Number.isFinite(value.velocity) && value.velocity >= -50 && value.velocity <= 50 &&
		typeof value.elapsed === "number" && Number.isFinite(value.elapsed) && value.elapsed >= 0;
}
