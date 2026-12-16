import type { Progress } from "./backend.ts";
import type { Scene } from "./catalog.ts";
import { orbit } from "./orbit.ts";
import { gradientMetrics } from "./sims/gradient.ts";
import { linearTransform } from "./sims/linear.ts";
import { refract } from "./sims/optics.ts";
import { oscillatorMetrics } from "./sims/oscillator.ts";

export interface Challenge {
	id: string;
	scene: Scene;
	requiredControls: string[];
	view?: string;
	prompt: string;
	choices: [string, string, string];
	correctIndex: 0 | 1 | 2;
	instruction: string;
	explanation: string;
	verify(state: Progress): boolean;
}

export const allChallenges: readonly Challenge[] = [
	// 1. Double-slit interference
	{
		id: "interference-wavelength",
		scene: "interference",
		requiredControls: ["wavelength"],
		view: "Detector",
		prompt: "If you increase wavelength above 640 nm while keeping slit separation fixed, how does the interference fringe spacing change?",
		choices: [
			"Bright bands move farther apart",
			"Bright bands crowd closer together",
			"Bright bands disappear completely",
		],
		correctIndex: 0,
		instruction: "Drag the Wavelength slider to 640 nm or higher (with which-path measurement off) and compare the live curve with the frozen pattern.",
		explanation: "Fringe spacing is proportional to wavelength divided by slit separation, so longer wavelengths spread bright interference bands farther apart.",
		verify: s => "detector" in s && s.detector.active.wavelengthNm >= 640 && !s.detector.active.whichPath,
	},
	{
		id: "interference-particle",
		scene: "interference",
		requiredControls: ["particle"],
		view: "Overview",
		prompt: "Switch from photons to electrons at the same wavelength. What happens to the interference spacing and particle energy?",
		choices: [
			"Electrons show no interference bands at all",
			"Fringe spacing stays the same while particle energy drops sharply",
			"Electrons have higher energy than photons at equal wavelength",
		],
		correctIndex: 1,
		instruction: "Click Electrons in the controls and compare the live energy readout and detector curve with the frozen photon pattern.",
		explanation: "Interference geometry depends on de Broglie wavelength, so matching wavelength gives the same fringe spacing while massive electrons carry far less kinetic energy than photons.",
		verify: s => "detector" in s && s.detector.active.particle === "electron",
	},
	{
		id: "interference-which-path",
		scene: "interference",
		requiredControls: ["whichPath"],
		view: "Detector",
		prompt: "Turn on which-path measurement. What happens to the bright and dark interference bands?",
		choices: [
			"Twice as many narrow bright bands appear",
			"Particles stop reaching the detector screen",
			"Interference bands vanish into a broad single-slit diffraction envelope",
		],
		correctIndex: 2,
		instruction: "Check Which-path measurement in the controls and compare the new pattern against the frozen interference pattern.",
		explanation: "Learning which slit each particle traverses destroys phase coherence between the two paths, removing the interference cross-term while leaving the single-slit diffraction envelope.",
		verify: s => "detector" in s && s.detector.active.whichPath === true,
	},

	// 2. Orbital shadow (solar eclipses)
	{
		id: "shadow-zero-tilt",
		scene: "shadow",
		requiredControls: ["inclination"],
		view: "Orbit",
		prompt: "With the Moon near conjunction (0°), reduce orbital inclination to 1.0° or less. What happens to the Moon's shadow?",
		choices: [
			"The shadow reaches Earth, producing a solar eclipse",
			"The shadow still misses above Earth",
			"The Moon stops casting a shadow",
		],
		correctIndex: 0,
		instruction: "Slide Orbital inclination down to 1.0° or lower (near orbital position 0°) until the readout confirms the shadow hits Earth.",
		explanation: "When the lunar orbit aligns closely with the ecliptic plane at conjunction, the Moon passes directly along the Sun–Earth line so its shadow lands on Earth.",
		verify: s => "inclination" in s && s.inclination <= 1.0 && orbit(s.inclination, s.position).hits,
	},
	{
		id: "shadow-tilted",
		scene: "shadow",
		requiredControls: ["inclination"],
		view: "Orbit",
		prompt: "Increase orbital inclination to 5.0° or more at conjunction. What happens to the Moon's shadow?",
		choices: [
			"The shadow covers the entire Earth",
			"The tilted orbit shifts the shadow past Earth so it misses",
			"Earth moves out of sunlight",
		],
		correctIndex: 1,
		instruction: "Raise Orbital inclination to at least 5.0° and check the shadow readout.",
		explanation: "Because the Moon's orbit is tilted by roughly 5°, at most new moons its shadow passes north or south of Earth instead of striking the planet.",
		verify: s => "inclination" in s && s.inclination >= 5.0 && !orbit(s.inclination, s.position).hits,
	},

	// 3. Lunar phases
	{
		id: "phase-full-moon",
		scene: "phase",
		requiredControls: ["position"],
		view: "Observer",
		prompt: "Move the Moon to orbital position near 180° (opposite the Sun from Earth). What illuminated fraction do you see?",
		choices: [
			"Nearly 100% illuminated (Full Moon)",
			"0% illuminated (New Moon)",
			"Exactly 50% illuminated (Quarter Moon)",
		],
		correctIndex: 0,
		instruction: "Move Orbital position near 180° (or press Play simulation until it approaches 180°) and inspect the Observer view and readout.",
		explanation: "Opposite the Sun, Earth views the entire sunlit hemisphere of the Moon, producing a Full Moon near 100% illumination.",
		verify: s => "inclination" in s && orbit(s.inclination, s.position).illuminated >= 0.95,
	},
	{
		id: "phase-quarter",
		scene: "phase",
		requiredControls: ["position"],
		view: "Observer",
		prompt: "Move the Moon to orbital position near 90° or 270°. What illuminated fraction is visible from Earth?",
		choices: [
			"100% illuminated (Full Moon)",
			"0% illuminated (New Moon)",
			"About 50% illuminated (Quarter Moon)",
		],
		correctIndex: 2,
		instruction: "Set Orbital position near 90° or 270° and observe the illuminated half in the Observer view.",
		explanation: "At 90° or 270° the Sun–Earth–Moon angle is a right angle, so Earth sees half of the sunlit side and half of the dark side (~50%).",
		verify: s => "inclination" in s && Math.abs(orbit(s.inclination, s.position).illuminated - 0.5) <= 0.08,
	},

	// 4. Gradient descent
	{
		id: "gradient-converge-bowl",
		scene: "gradient",
		requiredControls: ["surface"],
		view: "Overview",
		prompt: "Switch to the Bowl surface and run Play simulation for several steps. Where does the ball move?",
		choices: [
			"Downhill toward the single global minimum near Loss = 0",
			"Uphill toward the outer boundary",
			"It stays frozen at the starting point",
		],
		correctIndex: 0,
		instruction: "Select Bowl, press Play simulation, and let it run at least 5 steps toward the bottom of the bowl.",
		explanation: "A convex bowl has only one global minimum and its negative gradient points inward everywhere, guiding gradient descent smoothly toward zero loss.",
		verify: s => "surface" in s && s.surface === "bowl" && s.step >= 5 && gradientMetrics(s).loss < 0.7,
	},
	{
		id: "gradient-high-lr",
		scene: "gradient",
		requiredControls: ["learningRate"],
		view: "Top",
		prompt: "Raise Learning rate to 0.36 or higher and run Play simulation. How does the descent step behavior change?",
		choices: [
			"The loss surface becomes completely flat",
			"Steps become large and can overshoot across valleys",
			"Steps shrink to zero and stop moving",
		],
		correctIndex: 1,
		instruction: "Raise Learning rate to at least 0.36 and press Play simulation for at least 3 steps.",
		explanation: "Each update scales the gradient by the learning rate; overly large learning rates jump across steep valleys instead of settling smoothly.",
		verify: s => "surface" in s && s.learningRate >= 0.36 && s.step >= 3,
	},
	{
		id: "gradient-saddle",
		scene: "gradient",
		requiredControls: ["surface", "momentum"],
		view: "Slope",
		prompt: "Switch to the Saddle surface with Momentum at least 0.60 and run Play simulation. What happens near the saddle?",
		choices: [
			"Momentum reverses the gradient uphill",
			"The ball climbs straight up the x-axis ridge",
			"The ball curves off the saddle ridge into a lower valley",
		],
		correctIndex: 2,
		instruction: "Select Saddle, raise Momentum to at least 0.60, and press Play simulation for at least 5 steps.",
		explanation: "A saddle point slopes downward along one axis and upward along the other; accumulated momentum helps carry the iterate through shallow saddle curvature into a descending valley.",
		verify: s => "surface" in s && s.surface === "saddle" && s.momentum >= 0.6 && s.step >= 5,
	},

	// 5. Snell's law optics
	{
		id: "optics-tir",
		scene: "optics",
		requiredControls: ["incidence"],
		view: "Interface",
		prompt: "With glass (n1 = 1.50) over air (n2 = 1.00), increase Incidence angle past 45°. What happens to the refracted ray?",
		choices: [
			"It disappears — 100% reflects back inside (total internal reflection)",
			"It bends straight down along the normal",
			"It splits into two refracted rays in air",
		],
		correctIndex: 0,
		instruction: "Set Upper index n1 higher than Lower index n2 and increase Incidence angle past the critical angle until total internal reflection occurs.",
		explanation: "When n1 > n2 and n1·sin(θ1)/n2 exceeds 1, Snell's law has no real refracted angle, so all optical power reflects back into the denser medium.",
		verify: s => "incidence" in s && refract(s.incidence, s.n1, s.n2).totalInternalReflection,
	},
	{
		id: "optics-denser-below",
		scene: "optics",
		requiredControls: ["incidence", "n1", "n2"],
		view: "Interface",
		prompt: "Set Lower index n2 higher than Upper index n1 (for example air into glass) with incidence at least 30°. Which way does the refracted ray bend?",
		choices: [
			"Away from the normal until it reflects totally",
			"Toward the normal (refracted angle < incidence angle)",
			"Straight through with zero bending",
		],
		correctIndex: 1,
		instruction: "Make Lower index n2 at least 0.2 higher than Upper index n1 with Incidence angle ≥ 30°, and compare the incidence and refracted angles.",
		explanation: "Entering an optically denser medium slows the wave and bends the ray toward the normal, so θ2 is smaller than θ1 and no critical angle exists.",
		verify: s => "incidence" in s && s.n2 > s.n1 + 0.15 && s.incidence >= 30 && !refract(s.incidence, s.n1, s.n2).totalInternalReflection,
	},
	{
		id: "optics-normal-incidence",
		scene: "optics",
		requiredControls: ["incidence"],
		view: "Interface",
		prompt: "Set Incidence angle to 0° (straight along the normal). What is the refracted angle?",
		choices: [
			"90° along the boundary",
			"Total internal reflection regardless of n1 and n2",
			"0° — light enters straight without bending",
		],
		correctIndex: 2,
		instruction: "Slide Incidence angle down to 0° and read the refracted angle.",
		explanation: "Since sin(0°) = 0, Snell's law gives sin(θ2) = 0 for any refractive indices, so a normal ray continues straight across the boundary.",
		verify: s => "incidence" in s && s.incidence === 0,
	},

	// 6. VSEPR molecular geometry
	{
		id: "molecule-pyramidal",
		scene: "molecule",
		requiredControls: ["bondingPairs", "lonePairs"],
		view: "Overview",
		prompt: "Set 3 bonding pairs and 1 lone pair (steric number 4). What molecular shape and polarity result?",
		choices: [
			"Trigonal pyramidal and polar (~107°)",
			"Trigonal planar and nonpolar (120°)",
			"Tetrahedral and nonpolar (109.5°)",
		],
		correctIndex: 0,
		instruction: "Set Bonding pairs to 3 and Lone pairs to 1 and inspect the 3D shape and readout.",
		explanation: "Four electron domains form a tetrahedral arrangement, and one lone pair pushes the three bonds downward into a polar trigonal pyramidal shape.",
		verify: s => "bondingPairs" in s && s.bondingPairs === 3 && s.lonePairs === 1,
	},
	{
		id: "molecule-bent",
		scene: "molecule",
		requiredControls: ["bondingPairs", "lonePairs"],
		view: "Overview",
		prompt: "Set 2 bonding pairs and 2 lone pairs (like H₂O). What molecular shape and bond angle result?",
		choices: [
			"Linear and nonpolar (180°)",
			"Bent and polar (~104.5°)",
			"Square planar and nonpolar (90°)",
		],
		correctIndex: 1,
		instruction: "Set Bonding pairs to 2 and Lone pairs to 2 and inspect the readout.",
		explanation: "Two lone pairs on a tetrahedral electron geometry repel the two bonding pairs closer together, producing a polar bent shape near 104.5°.",
		verify: s => "bondingPairs" in s && s.bondingPairs === 2 && s.lonePairs === 2,
	},
	{
		id: "molecule-square-planar",
		scene: "molecule",
		requiredControls: ["bondingPairs", "lonePairs"],
		view: "Equatorial",
		prompt: "Set 4 bonding pairs and 2 lone pairs (steric number 6). Where do the two lone pairs sit, and is the molecule polar?",
		choices: [
			"Adjacent (90° apart), forming a polar seesaw",
			"Inside a tetrahedral ring",
			"Opposite each other (180° trans), leaving a nonpolar square planar shape",
		],
		correctIndex: 2,
		instruction: "Set Bonding pairs to 4 and Lone pairs to 2 and view from Equatorial or Overview.",
		explanation: "Placing the two lone pairs 180° apart minimizes lone-pair/lone-pair repulsion, leaving four symmetric equatorial bonds in a nonpolar square plane.",
		verify: s => "bondingPairs" in s && s.bondingPairs === 4 && s.lonePairs === 2,
	},

	// 7. Damped harmonic oscillator
	{
		id: "oscillator-overdamped",
		scene: "oscillator",
		requiredControls: ["stiffness", "mass", "damping"],
		view: "Side",
		prompt: "Set low stiffness (≤ 10 N/m), small mass (≤ 0.8 kg), and high damping (≥ 3.5 N·s/m). What damping regime appears?",
		choices: [
			"Overdamped — returns slowly toward equilibrium without oscillating",
			"Underdamped — oscillates faster and higher",
			"Mechanical energy increases over time",
		],
		correctIndex: 0,
		instruction: "Lower Spring stiffness and Mass and raise Damping until the regime readout switches to Overdamped.",
		explanation: "When the damping ratio ζ = c / (2√(km)) exceeds 1, dissipative drag dominates over the spring's restoring force, preventing overshooting oscillations.",
		verify: s => "stiffness" in s && oscillatorMetrics(s).regime === "Overdamped",
	},
	{
		id: "oscillator-undamped",
		scene: "oscillator",
		requiredControls: ["damping"],
		view: "Overview",
		prompt: "Set Damping to 0.0 N·s/m. What happens to total mechanical energy E as the mass oscillates?",
		choices: [
			"Total energy drops rapidly to zero",
			"Total energy stays constant while kinetic and potential energy trade back and forth",
			"The mass stops moving immediately",
		],
		correctIndex: 1,
		instruction: "Slide Damping down to 0.0 N·s/m and watch the waveform and energy readout E.",
		explanation: "With zero damping, no energy is dissipated as heat, so the spring and mass exchange potential and kinetic energy at constant amplitude and total energy.",
		verify: s => "stiffness" in s && s.damping === 0,
	},

	// 8. Electric field & charges
	{
		id: "fields-like-charges",
		scene: "fields",
		requiredControls: ["charge1", "charge2", "probeX"],
		view: "Overview",
		prompt: "Set both charges equal and positive (q1 = q2 ≥ +1.5 μC) and place the probe near x = 0. What happens to the horizontal electric field between them?",
		choices: [
			"Their horizontal components double in the +X direction",
			"Electric potential drops to zero",
			"Their horizontal components oppose and cancel symmetrically at x = 0",
		],
		correctIndex: 2,
		instruction: "Set q1 and q2 to the same positive value (≥ +1.5 μC) and place Probe X near 0.0 m.",
		explanation: "Equal like charges push outward symmetrically in opposite horizontal directions at the midpoint, cancelling Ex while their scalar potentials add positively.",
		verify: s => "charge1" in s && s.charge1 >= 1.5 && Math.abs(s.charge1 - s.charge2) < 0.01 && Math.abs(s.probeX) <= 0.2,
	},
	{
		id: "fields-dipole-midpoint",
		scene: "fields",
		requiredControls: ["charge1", "charge2", "probeX"],
		view: "Probe",
		prompt: "Set opposite equal charges (q1 ≥ +1.5 μC, q2 = −q1) and place the probe near x = 0. What happens to electric potential V and field |E|?",
		choices: [
			"V cancels near 0 kV while |E| stays strong pointing from + to −",
			"Both |E| and V equal zero",
			"V reaches its maximum positive value",
		],
		correctIndex: 0,
		instruction: "Set equal opposite charges (q1 ≥ +1.5 μC, q2 = −q1) and place Probe X near 0.0 m.",
		explanation: "Equidistant opposite charges produce equal and opposite scalar potentials that sum to zero at x = 0, while their field vectors both point from +q1 toward −q2 and reinforce.",
		verify: s => "charge1" in s && s.charge1 >= 1.5 && Math.abs(s.charge1 + s.charge2) < 0.01 && Math.abs(s.probeX) <= 0.2,
	},

	// 9. 3D linear transformations
	{
		id: "linear-flip-orientation",
		scene: "linear",
		requiredControls: ["scaleX", "scaleY"],
		view: "Overview",
		prompt: "Set X scale negative (≤ −0.5) while keeping Y scale positive (≥ 0.5). What happens to det(A) and orientation?",
		choices: [
			"det(A) stays positive and orientation is unchanged",
			"det(A) becomes negative and space flips orientation",
			"The cube always collapses to zero volume",
		],
		correctIndex: 1,
		instruction: "Slide X scale to −0.5 or lower (with Y scale ≥ 0.5) and check the color and determinant readout.",
		explanation: "A negative determinant reflects space across an axis, reversing the handedness (orientation) of the basis vectors while scaling volume by |det(A)|.",
		verify: s => "scaleX" in s && linearTransform(s).orientation === "Flipped",
	},
	{
		id: "linear-collapse",
		scene: "linear",
		requiredControls: ["scaleX"],
		view: "Top",
		prompt: "Set X scale to 0 (or Y scale to 0). What happens to the transformed cube and determinant?",
		choices: [
			"det(A) becomes 1 with unchanged cube",
			"The cube rotates 90° with unchanged volume",
			"det(A) = 0 and the 3D volume collapses flat (singular transformation)",
		],
		correctIndex: 2,
		instruction: "Set X scale (or Y scale) to 0.0 and observe the collapsed volume and det(A) = 0.00 readout.",
		explanation: "A zero scale factor sends a basis vector to zero, making the matrix singular (det = 0) and squashing 3D volume onto a lower-dimensional plane.",
		verify: s => "scaleX" in s && linearTransform(s).orientation === "Collapsed",
	},
];

export function challengesForModule(scene: Scene, enabledControls: string[]): Challenge[] {
	return allChallenges.filter(c => c.scene === scene && c.requiredControls.every(ctrl => enabledControls.includes(ctrl)));
}
