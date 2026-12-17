import assert from "node:assert/strict";
import { test } from "node:test";
import {
	changeSettings, energyEV, initialSettings, intensity, intensityProfile, makeSampler, newPattern, resetDetector, validPattern,
} from "../src/double-slit.ts";
import { advanceOrbitPosition } from "../src/orbit.ts";

test("coherent minima disappear under measurement while the diffraction envelope remains", () => {
	const measured = { ...initialSettings, whichPath: true };
	assert.equal(intensity(initialSettings, 0), 1);
	assert.ok(intensity(initialSettings, 1.1) < 1e-9);
	assert.ok(intensity(measured, 1.1) > 0.97);
	assert.ok(intensity(measured, 13.75) < 1e-7);
	assert.ok(intensity(initialSettings, 2.2) > 0.9);
	assert.ok(intensity({ ...initialSettings, wavelengthNm: 700 }, 2.8) > 0.9);
	assert.ok(Math.abs(energyEV(initialSettings) - 2.25426) < 0.00001);
	assert.ok(Math.abs(energyEV({ ...initialSettings, particle: "electron" }) - 4.9724e-6) < 1e-9);
});

test("500 photons freeze alongside 120 electrons and reset preserves the reference", () => {
	const photons = { ...newPattern(initialSettings), count: 500 };
	const next = changeSettings({ active: photons }, { particle: "electron" });
	assert.deepEqual(next.frozen, photons);
	assert.deepEqual(next.active, { ...photons, count: 0, seed: next.active.seed, particle: "electron" });
	next.active.count = 120;
	const restored = JSON.parse(JSON.stringify(next));
	for (const key of ["active", "frozen"] as const) {
		const pattern = next[key]!;
		const before = makeSampler(pattern, 30), after = makeSampler(restored[key], 30);
		for (let i = 0; i < pattern.count; i++) assert.deepEqual(after(i), before(i));
	}
	const reset = resetDetector(restored);
	assert.equal(reset.active.count, 0);
	assert.deepEqual(reset.frozen, photons);
	assert.equal(changeSettings(next, { wavelengthNm: 550 }), next);
	for (const changes of [{ wavelengthNm: 700 }, { separationMm: 0.1 }, { whichPath: true }]) {
		const changed = changeSettings(next, changes);
		assert.equal(changed.active.count, 0);
		assert.deepEqual(changed.frozen, next.active);
	}
});

test("seeds reconstruct a normalized distribution with dark and bright bands", () => {
	const pattern = { ...newPattern(initialSettings), seed: 123 };
	const sample = makeSampler(pattern, 30);
	let central = 0, dark = 0;
	for (let i = 0; i < 10000; i++) {
		const { x, y } = sample(i);
		assert.ok(x >= 0 && x < 1 && y >= 0 && y < 1);
		const offset = (x - 0.5) * 30;
		if (Math.abs(offset) < 0.15) central++;
		if (Math.abs(offset - 1.1) < 0.15) dark++;
	}
	assert.ok(central > 300 && dark < 30);
	for (const change of [{ wavelengthNm: NaN }, { separationMm: 0.9 }, { count: -1 }, { sampler: 2 }, { text: "transcript" }]) {
		assert.ok(!validPattern({ ...pattern, ...change }));
	}
});

test("theoretical intensity profile and orbital playback angle wrap stay bounded and exact", () => {
	const coherent = intensityProfile(initialSettings, 30, 301);
	const measured = intensityProfile({ ...initialSettings, whichPath: true }, 30, 301);
	assert.equal(coherent.length, 301);
	assert.equal(coherent[150], 1);
	assert.equal(measured[150], 1);
	// First coherent minimum is at 1.1 mm => index ~ 150 + 11 = 161.
	assert.ok(coherent[161]! < 0.01);
	assert.ok(measured[161]! > 0.97);
	assert.ok(coherent.every(v => v >= 0 && v <= 1));
	assert.equal(advanceOrbitPosition(0, 1, 1), 30);
	assert.equal(advanceOrbitPosition(0, 1, 2), 60);
	assert.equal(advanceOrbitPosition(350, 1, 1), 20);
	assert.equal(advanceOrbitPosition(355, 0.5, 5), 70);
});
