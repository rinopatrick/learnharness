import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { GraphChain, GraphNode, GraphSnapshot } from "learnharness-plugin-api";
import { computeGraphCoverageByTrack } from "../src/coverage.ts";
import { addSyllabusNode } from "../src/domain.ts";
import { createSeedSyllabi } from "../src/seed-syllabus.ts";

function makeProposition(
	id: string,
	name: string,
	statement: string,
	aliases: string[] = [],
): GraphNode {
	return {
		id,
		name,
		statement,
		aliases,
		createdAt: "2026-12-22T00:00:00.000Z",
		provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
	};
}

function makeChain(id: string, premises: string[], conclusion: string): GraphChain {
	return {
		id,
		premises,
		conclusion,
		provenance: [{ chatId: "chat-1", messageId: "msg-1" }],
		createdAt: "2026-12-22T00:00:00.000Z",
	};
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object") {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child);
		}
	}
	return value;
}

describe("read-only Knowledge graph coverage matching", () => {
	test("matches propositions across name, statement, and aliases for all four Tracks and learner-added custom nodes without mutating inputs", () => {
		let syllabi = createSeedSyllabi();
		syllabi = addSyllabusNode(syllabi, {
			trackId: "IMO",
			parentId: "imo-nt",
			id: "imo-custom-sylow",
			title: "Sylow Theorems",
			tier: "T4",
			soloMinutes: 150,
		});
		syllabi = addSyllabusNode(syllabi, {
			trackId: "IMO",
			parentId: "imo-comb",
			id: "imo-custom-gf",
			title: "Generating Functions",
			tier: "T3",
			soloMinutes: 60,
		});
		syllabi = addSyllabusNode(syllabi, {
			trackId: "IOI",
			parentId: "ioi-graph",
			id: "ioi-custom-spectral",
			title: "Spectral Graph Partitioning",
			tier: "T5",
			soloMinutes: 210,
		});

		const graph: Pick<GraphSnapshot, "propositions" | "chains"> = {
			propositions: [
				makeProposition(
					"n_vieta",
					"Vieta's Formulas",
					"Elementary symmetric sums of roots equal signed coefficient ratios.",
				),
				makeProposition(
					"n_gauss",
					"Electric Flux Symmetry",
					"Gauss's law equates closed-surface electric flux to enclosed charge over permittivity.",
				),
				makeProposition(
					"n_dinic",
					"Layered Blocking Flows",
					"Level graphs accelerate augmenting-path discovery in unit networks.",
					["Dinic algorithm for max flow"],
				),
				makeProposition(
					"n_attn",
					"Scaled Dot-Product Weights",
					"Self-attention normalizes query-key inner products by the square root of head dimension.",
				),
				makeProposition(
					"n_sylow",
					"Sylow p-Subgroup Existence",
					"Every finite group contains a subgroup of maximal prime-power order dividing its size.",
				),
				makeProposition(
					"n_gf",
					"Formal Power Series Counting",
					"An ordinary generating function encodes a sequence as polynomial coefficients.",
				),
				makeProposition(
					"n_func_only",
					"Continuous Real Functions",
					"A continuous function on a compact interval attains its maximum.",
				),
				makeProposition(
					"n_spectral",
					"Fiedler Cut Bound",
					"Spectral partitioning uses the second Laplacian eigenvector to bound cut conductance.",
				),
			],
			chains: [
				makeChain("arg_vieta", ["n_vieta"], "n_sylow"),
				makeChain("arg_gauss", ["n_gauss"], "n_attn"),
			],
		};

		deepFreeze(syllabi);
		deepFreeze(graph);

		const coverage = computeGraphCoverageByTrack(syllabi, graph);

		assert.equal(coverage.IMO["imo-alg-poly"]?.directPropositionCount, 1);
		assert.equal(coverage.IMO["imo-alg-poly"]?.directChainCount, 1);
		assert.equal(coverage.IMO["imo-alg-poly"]?.status, "partial");

		assert.equal(coverage.IPhO["ipho-em-stat"]?.directPropositionCount, 1);
		assert.equal(coverage.IPhO["ipho-em-stat"]?.directChainCount, 1);
		assert.equal(coverage.IPhO["ipho-em-stat"]?.status, "partial");

		assert.equal(coverage.IOI["ioi-graph-flow"]?.directPropositionCount, 1);
		assert.equal(coverage.IOI["ioi-graph-flow"]?.status, "partial");

		assert.equal(coverage.IAIO["iaio-dl-attn"]?.directPropositionCount, 1);
		assert.equal(coverage.IAIO["iaio-dl-attn"]?.directChainCount, 1);
		assert.equal(coverage.IAIO["iaio-dl-attn"]?.status, "partial");

		assert.equal(coverage.IMO["imo-custom-sylow"]?.directPropositionCount, 1);
		assert.equal(coverage.IMO["imo-custom-gf"]?.directPropositionCount, 1);
		assert.deepEqual(
			coverage.IMO["imo-custom-gf"]?.matchedPropositions.map((p) => p.id),
			["n_gf"],
			"two-token custom title must require both tokens and ignore n_func_only",
		);
		assert.equal(coverage.IOI["ioi-custom-spectral"]?.directPropositionCount, 1);
	});

	test("rolls up unique propositions and chains across subtrees without double-counting and classifies none, partial, and covered accurately", () => {
		const syllabi = createSeedSyllabi();
		const graph: Pick<GraphSnapshot, "propositions" | "chains"> = {
			propositions: [
				makeProposition(
					"n_shared",
					"Symmetric Polynomials and Cauchy-Schwarz",
					"Cauchy Schwarz bounds symmetric polynomials derived from Vieta's formulas.",
				),
				makeProposition(
					"n_ineq_2",
					"AM-GM Inequality",
					"The arithmetic mean of non-negative reals is at least their geometric mean.",
				),
				makeProposition(
					"n_nt_1",
					"Modular Arithmetic Congruence",
					"Modular arithmetic preserves addition and multiplication modulo n.",
				),
				makeProposition(
					"n_nt_2",
					"Euclidean Algorithm",
					"The Euclidean algorithm computes greatest common divisors in logarithmic steps.",
				),
				makeProposition(
					"n_nt_3",
					"Bezout Identity",
					"Bezout identity expresses gcd(a, b) as an integer linear combination.",
				),
				makeProposition(
					"n_geom_1",
					"Cyclic Quadrilateral Angles",
					"Opposite angles in a cyclic quadrilateral sum to 180 degrees.",
				),
				makeProposition(
					"n_geom_2",
					"Power of a Point",
					"Intersecting chords satisfy the power of a point invariant.",
				),
			],
			chains: [
				makeChain("arg_alg", ["n_shared"], "n_ineq_2"),
			],
		};

		const coverage = computeGraphCoverageByTrack(syllabi, graph);

		const poly = coverage.IMO["imo-alg-poly"]!;
		const ineq = coverage.IMO["imo-alg-ineq"]!;
		const alg = coverage.IMO["imo-alg"]!;

		assert.equal(poly.directPropositionCount, 1);
		assert.equal(ineq.directPropositionCount, 2);
		assert.equal(ineq.directChainCount, 1);
		assert.equal(ineq.status, "covered", "2 propositions + 1 chain should be covered");

		assert.equal(alg.directPropositionCount, 0);
		assert.equal(alg.subtreePropositionCount, 2, "shared proposition across children must not be double-counted");
		assert.equal(alg.subtreeChainCount, 1, "chain touching two children must not be double-counted");
		assert.equal(alg.status, "covered");

		const ntMod = coverage.IMO["imo-nt-mod"]!;
		assert.equal(ntMod.directPropositionCount, 3);
		assert.equal(ntMod.directChainCount, 0);
		assert.equal(ntMod.status, "covered", "3 propositions even with 0 chains should be covered");

		const geomAngle = coverage.IMO["imo-geom-angle"]!;
		assert.equal(geomAngle.directPropositionCount, 2);
		assert.equal(geomAngle.directChainCount, 0);
		assert.equal(geomAngle.status, "partial", "2 propositions with 0 chains should be partial");

		const untouched = coverage.IMO["imo-comb-peak"]!;
		assert.equal(untouched.subtreePropositionCount, 0);
		assert.equal(untouched.subtreeChainCount, 0);
		assert.equal(untouched.status, "none");
	});

	test("prefers direct matches before subtree matches, sorts deterministically by name then id, and caps at 6 refs", () => {
		const syllabi = createSeedSyllabi();
		const graph: Pick<GraphSnapshot, "propositions" | "chains"> = {
			propositions: [
				makeProposition("n_d2", "Zebra Olympiad Algebra", "Olympiad algebra structural overview."),
				makeProposition("n_d1", "Alpha Olympiad Algebra", "Olympiad algebra opening lemma."),
				makeProposition("n_s1", "Beta Vieta", "Vieta formula application 1."),
				makeProposition("n_s2", "Delta Vieta", "Vieta formula application 2."),
				makeProposition("n_s3", "Gamma Vieta", "Vieta formula application 3."),
				makeProposition("n_s4", "Epsilon Vieta", "Vieta formula application 4."),
				makeProposition("n_s5", "Omega Vieta", "Vieta formula application 5."),
				makeProposition("n_s0", "Beta Vieta", "Vieta formula tie-breaker on id."),
			],
			chains: [],
		};

		const coverage = computeGraphCoverageByTrack(syllabi, graph);
		const alg = coverage.IMO["imo-alg"]!;

		assert.equal(alg.directPropositionCount, 2);
		assert.equal(alg.subtreePropositionCount, 8);
		assert.equal(alg.matchedPropositions.length, 6);
		assert.deepEqual(alg.matchedPropositions, [
			{ id: "n_d1", name: "Alpha Olympiad Algebra" },
			{ id: "n_d2", name: "Zebra Olympiad Algebra" },
			{ id: "n_s0", name: "Beta Vieta" },
			{ id: "n_s1", name: "Beta Vieta" },
			{ id: "n_s2", name: "Delta Vieta" },
			{ id: "n_s4", name: "Epsilon Vieta" },
		]);
	});

	test("ignores unrelated generic words such as problem, theory, and system", () => {
		let syllabi = createSeedSyllabi();
		syllabi = addSyllabusNode(syllabi, {
			trackId: "IMO",
			parentId: null,
			id: "imo-generic-custom",
			title: "Problem Theory System",
			tier: "T1",
			soloMinutes: 20,
		});

		const graph: Pick<GraphSnapshot, "propositions" | "chains"> = {
			propositions: [
				makeProposition(
					"n_gen_1",
					"General Problem Theory",
					"Every system presents a general problem in theory with many numbers and first laws.",
					["problem theory system"],
				),
			],
			chains: [],
		};

		const coverage = computeGraphCoverageByTrack(syllabi, graph);
		for (const trackMap of Object.values(coverage)) {
			for (const [nodeId, nodeCov] of Object.entries(trackMap)) {
				assert.equal(
					nodeCov.directPropositionCount,
					0,
					`generic proposition must not match node ${nodeId}`,
				);
			}
		}
	});

	test("prevents cross-domain false positives for narrowed seed keywords (invariant, entropy, generalization)", () => {
		const syllabi = createSeedSyllabi();
		const graph: Pick<GraphSnapshot, "propositions" | "chains"> = {
			propositions: [
				makeProposition(
					"n_pow_point",
					"Power of a Point",
					"Intersecting chords satisfy the power of a point invariant.",
				),
				makeProposition(
					"n_unrelated_gen",
					"Algebraic Generalization Note",
					"This lemma states a generalization of a classic ring-theoretic identity.",
				),
				makeProposition(
					"n_info_entropy",
					"Shannon Source Coding Bound",
					"Expected code length is bounded below by the binary entropy of the source alphabet.",
				),
				makeProposition(
					"n_comb_inv",
					"Board Parity Preserved",
					"A combinatorial invariant under tile flips proves the target state is unreachable.",
				),
				makeProposition(
					"n_thermo_ent",
					"Clausius Inequality",
					"Thermodynamic entropy cannot decrease in an isolated adiabatic enclosure.",
				),
				makeProposition(
					"n_ml_gen",
					"Rademacher Complexity Bound",
					"Uniform convergence bounds generalization error on held-out samples.",
				),
			],
			chains: [],
		};

		const coverage = computeGraphCoverageByTrack(syllabi, graph);

		assert.deepEqual(
			coverage.IMO["imo-geom-angle"]?.matchedPropositions.map((p) => p.id),
			["n_pow_point"],
		);
		assert.deepEqual(
			coverage.IMO["imo-comb-inv"]?.matchedPropositions.map((p) => p.id),
			["n_comb_inv"],
			"Power of a Point mentioning 'invariant' must not match imo-comb-inv",
		);
		assert.deepEqual(
			coverage.IPhO["ipho-thermo-ent"]?.matchedPropositions.map((p) => p.id),
			["n_thermo_ent"],
			"Information-theoretic 'entropy' must not match ipho-thermo-ent",
		);
		assert.deepEqual(
			coverage.IAIO["iaio-eval"]?.matchedPropositions.map((p) => p.id),
			["n_ml_gen"],
			"Unrelated proposition mentioning bare 'generalization' must not match iaio-eval",
		);
	});
});
