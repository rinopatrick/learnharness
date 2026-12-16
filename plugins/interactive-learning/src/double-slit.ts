export interface Settings {
	particle: "photon" | "electron";
	wavelengthNm: number;
	separationMm: number;
	whichPath: boolean;
}

export interface Pattern extends Settings {
	sampler: 1;
	seed: number;
	count: number;
}

export interface Detector {
	active: Pattern;
	frozen?: Pattern;
}

export const initialSettings: Settings = {
	particle: "photon", wavelengthNm: 550, separationMm: 0.25, whichPath: false,
};

export const doubleSlitTour = [
	"Watch individual hits build a pattern on the detector.",
	"Increase the wavelength. How does the spacing between bright bands change?",
	"Switch from photons to electrons. Compare the energy at the same wavelength.",
	"Turn on which-path measurement. Compare the new pattern with the frozen one.",
];

export const slitWidthMm = 0.04;
export const screenDistanceM = 1;
const planck = 6.62607015e-34;
const lightSpeed = 299792458;
const electronMass = 9.1093837139e-31;
const joulesPerEV = 1.602176634e-19;

export function energyEV({ particle, wavelengthNm }: Settings) {
	const momentum = planck / (wavelengthNm * 1e-9);
	return (particle === "photon" ? momentum * lightSpeed : momentum ** 2 / (2 * electronMass)) / joulesPerEV;
}

// Far-field intensity, normalized over the visible detector in makeSampler.
// Distinguishable paths lose the cross term but retain single-slit diffraction.
export function intensity(settings: Settings, offsetMm: number) {
	const sinTheta = offsetMm / Math.hypot(screenDistanceM * 1000, offsetMm);
	const phase = Math.PI * sinTheta / (settings.wavelengthNm * 1e-6);
	const beta = phase * slitWidthMm;
	const envelope = beta === 0 ? 1 : (Math.sin(beta) / beta) ** 2;
	return settings.whichPath ? envelope : envelope * Math.cos(phase * settings.separationMm) ** 2;
}

export function intensityProfile(settings: Settings, widthMm: number, samples = 360) {
	const values: number[] = [];
	const count = Math.max(2, Math.floor(samples));
	for (let i = 0; i < count; i++) {
		const offsetMm = (i / (count - 1) - 0.5) * widthMm;
		values.push(intensity(settings, offsetMm));
	}
	return values;
}

function validSettings(s: Settings) {
	return (s.particle === "photon" || s.particle === "electron") && typeof s.whichPath === "boolean" &&
		Number.isFinite(s.wavelengthNm) && s.wavelengthNm >= 400 && s.wavelengthNm <= 700 &&
		Number.isFinite(s.separationMm) && s.separationMm >= 0.1 && s.separationMm <= 0.5;
}

export function validPattern(value: unknown): value is Pattern {
	if (!value || typeof value !== "object") return false;
	const p = value as Pattern;
	return validSettings(p) && p.sampler === 1 && Number.isSafeInteger(p.count) && p.count >= 0 &&
		Number.isInteger(p.seed) && p.seed >= 0 && p.seed <= 0xffffffff &&
		Object.keys(value).every(k => Object.hasOwn(initialSettings, k) || ["sampler", "count", "seed"].includes(k));
}

export function newPattern({ particle, wavelengthNm, separationMm, whichPath }: Settings): Pattern {
	const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
	const pattern = { particle, wavelengthNm, separationMm, whichPath, seed, count: 0, sampler: 1 } as const;
	if (!validPattern(pattern)) throw new Error("Invalid double-slit settings.");
	return pattern;
}

export function changeSettings(detector: Detector, changes: Partial<Settings>): Detector {
	const previous = detector.active;
	const settings = { ...previous, ...changes };
	if ((Object.keys(initialSettings) as (keyof Settings)[]).every(key => settings[key] === previous[key])) return detector;
	return { active: newPattern(settings), frozen: { ...previous } };
}

export function resetDetector(detector: Detector): Detector {
	return { ...detector, active: newPattern(detector.active) };
}

// Counter-based mixing gives each hit two stable coordinates independent of
// frame rate, window size and whether earlier hits have already been drawn.
function uniform(seed: number, index: number) {
	let x = seed + Math.imul(index, 0x9e3779b9);
	x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
	x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
	return ((x ^ (x >>> 16)) >>> 0) / 2 ** 32;
}

export function makeSampler(pattern: Pattern, widthMm: number) {
	const cdf = new Float64Array(4096);
	let sum = 0;
	for (let i = 0; i < cdf.length; i++) {
		sum += intensity(pattern, ((i + 0.5) / cdf.length - 0.5) * widthMm);
		cdf[i] = sum;
	}
	return (index: number) => {
		const target = uniform(pattern.seed, index * 2) * sum;
		let low = 0, high = cdf.length - 1;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (cdf[mid]! <= target) low = mid + 1;
			else high = mid;
		}
		return { x: (low + 0.5) / cdf.length, y: uniform(pattern.seed, index * 2 + 1) };
	};
}
