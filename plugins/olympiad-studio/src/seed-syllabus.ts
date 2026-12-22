import {
	TIER_DEFINITIONS,
	isValidNodeSoloMinutes,
	type SyllabiByTrack,
	type SyllabusNode,
	type TierId,
} from "./domain.ts";

interface SeedNodeSpec {
	id: string;
	title: string;
	tier: TierId;
	notes: string;
	keywords: readonly string[];
	children?: readonly SeedNodeSpec[];
}

const IMO_SEED: readonly SeedNodeSpec[] = [
	{
		id: "imo-alg",
		title: "Algebra",
		tier: "T2",
		notes: "Polynomial structure, classical inequalities, and functional equations.",
		keywords: ["olympiad algebra", "polynomial algebra", "algebraic inequality"],
		children: [
			{
				id: "imo-alg-poly",
				title: "Polynomials & Vieta's Formulas",
				tier: "T1",
				notes: "Roots, factorization, symmetric sums, and polynomial division.",
				keywords: ["vieta formula", "polynomial roots", "factor theorem", "symmetric polynomial"],
			},
			{
				id: "imo-alg-ineq",
				title: "Classical Inequalities: AM-GM, Cauchy-Schwarz & Jensen",
				tier: "T2",
				notes: "Weighted means, convexity, Holder, and algebraic homogenization.",
				keywords: ["am-gm inequality", "cauchy-schwarz", "jensen inequality", "holder inequality"],
			},
			{
				id: "imo-alg-func",
				title: "Functional Equations & Injectivity/Surjectivity",
				tier: "T3",
				notes: "Cauchy's equation, substitutions, fixed points, and monotonicity.",
				keywords: ["functional equation", "cauchy functional equation", "injective", "surjective"],
			},
			{
				id: "imo-alg-adv-poly",
				title: "Irreducibility, Interpolation & Roots of Unity",
				tier: "T4",
				notes: "Lagrange interpolation, Eisenstein criterion, and cyclotomic polynomials.",
				keywords: ["lagrange interpolation", "eisenstein criterion", "roots of unity", "cyclotomic polynomial"],
			},
			{
				id: "imo-alg-peak",
				title: "Extremal Inequalities & Subtle Functional Equations",
				tier: "T5",
				notes: "Smoothing, Karamata majorization, Schur, and structural rigidity.",
				keywords: ["smoothing method", "karamata inequality", "schur inequality", "majorization"],
			},
		],
	},
	{
		id: "imo-comb",
		title: "Combinatorics",
		tier: "T2",
		notes: "Counting arguments, invariants, discrete graphs, and extremal constructions.",
		keywords: ["olympiad combinatorics", "discrete combinatorics", "double counting"],
		children: [
			{
				id: "imo-comb-pigeon",
				title: "Pigeonhole Principle & Double Counting",
				tier: "T1",
				notes: "Bijections, binomial identities, and extremal counting bounds.",
				keywords: ["pigeonhole principle", "double counting", "bijection", "binomial coefficient"],
			},
			{
				id: "imo-comb-inv",
				title: "Invariants, Monovariants & Coloring",
				tier: "T2",
				notes: "Parity arguments, modular invariants, and tiling obstructions.",
				keywords: ["combinatorial invariant", "game invariant", "monovariant", "parity argument", "coloring argument"],
			},
			{
				id: "imo-comb-graph",
				title: "Graph Theory, Hall's Marriage & Extremal Bounds",
				tier: "T3",
				notes: "Matchings, Turan bounds, Eulerian tours, and tree decompositions.",
				keywords: ["graph theory", "hall marriage theorem", "turan theorem", "eulerian path"],
			},
			{
				id: "imo-comb-prob",
				title: "Probabilistic Method & Combinatorial Games",
				tier: "T4",
				notes: "Linearity of expectation, alteration, and impartial game strategies.",
				keywords: ["probabilistic method", "linearity of expectation", "combinatorial game", "nim strategy"],
			},
			{
				id: "imo-comb-peak",
				title: "Combinatorial Nullstellensatz & Ramsey Constructions",
				tier: "T5",
				notes: "Polynomial method in combinatorics and Ramsey-type thresholds.",
				keywords: ["combinatorial nullstellensatz", "ramsey theorem", "extremal combinatorics"],
			},
		],
	},
	{
		id: "imo-geom",
		title: "Geometry",
		tier: "T2",
		notes: "Synthetic Euclidean configurations, circle transformations, and projective methods.",
		keywords: ["euclidean geometry", "synthetic geometry", "circle geometry"],
		children: [
			{
				id: "imo-geom-angle",
				title: "Angle Chasing, Cyclic Quadrilaterals & Power of a Point",
				tier: "T1",
				notes: "Inscribed angles, radical axes, and tangency configurations.",
				keywords: ["cyclic quadrilateral", "power of a point", "inscribed angle", "radical axis"],
			},
			{
				id: "imo-geom-tri",
				title: "Triangle Centers, Ceva & Menelaus",
				tier: "T2",
				notes: "Orthocenter, Euler line, nine-point circle, and concurrency criteria.",
				keywords: ["ceva theorem", "menelaus theorem", "nine-point circle", "orthocenter"],
			},
			{
				id: "imo-geom-trans",
				title: "Homothety, Spiral Similarity & Inversion",
				tier: "T3",
				notes: "Circle inversion, symmedians, and Miquel configurations.",
				keywords: ["spiral similarity", "geometric inversion", "homothety", "symmedian"],
			},
			{
				id: "imo-geom-proj",
				title: "Projective Geometry, Cross-Ratio & Harmonic Bundles",
				tier: "T4",
				notes: "Poles and polars, Pascal and Brianchon, and projective invariance.",
				keywords: ["harmonic bundle", "cross-ratio", "pascal theorem", "pole and polar"],
			},
			{
				id: "imo-geom-peak",
				title: "Moving Points, Mixtilinear Incircles & Configuration Synthesis",
				tier: "T5",
				notes: "Degeneration checks, linearity of moving points, and complex/barycentric interplay.",
				keywords: ["mixtilinear incircle", "moving points", "projective transformation", "radical center"],
			},
		],
	},
	{
		id: "imo-nt",
		title: "Number Theory",
		tier: "T2",
		notes: "Divisibility, modular structure, multiplicative orders, and Diophantine analysis.",
		keywords: ["number theory", "divisibility", "modular arithmetic"],
		children: [
			{
				id: "imo-nt-mod",
				title: "Divisibility, Euclidean Algorithm & Modular Arithmetic",
				tier: "T1",
				notes: "GCD properties, Bezout's identity, and fundamental prime factorization.",
				keywords: ["euclidean algorithm", "modular arithmetic", "bezout identity", "prime factorization"],
			},
			{
				id: "imo-nt-fermat",
				title: "Fermat's Little Theorem, Euler's Totient & Chinese Remainder",
				tier: "T2",
				notes: "Modular inverses, multiplicative orders, and simultaneous congruences.",
				keywords: ["fermat little theorem", "euler totient", "chinese remainder theorem", "multiplicative order"],
			},
			{
				id: "imo-nt-lte",
				title: "Lifting the Exponent, Primitive Roots & Quadratic Residues",
				tier: "T3",
				notes: "p-adic valuations, Legendre symbols, and quadratic reciprocity.",
				keywords: ["lifting the exponent", "primitive root", "quadratic residue", "legendre symbol"],
			},
			{
				id: "imo-nt-dioph",
				title: "Diophantine Equations, Pell Equations & Vieta Jumping",
				tier: "T4",
				notes: "Infinite descent, root-flipping bounds, and modular obstructions.",
				keywords: ["diophantine equation", "pell equation", "vieta jumping", "infinite descent"],
			},
			{
				id: "imo-nt-peak",
				title: "Zsigmondy's Theorem, Algebraic Integers & Bounding Divisors",
				tier: "T5",
				notes: "Cyclotomic prime divisors, Thue's lemma, and deep valuation estimates.",
				keywords: ["zsigmondy theorem", "cyclotomic divisor", "p-adic valuation", "thue lemma"],
			},
		],
	},
];

const IPHO_SEED: readonly SeedNodeSpec[] = [
	{
		id: "ipho-mech",
		title: "Classical Mechanics",
		tier: "T2",
		notes: "Newtonian dynamics, rigid bodies, oscillations, and analytical formulations.",
		keywords: ["classical mechanics", "newtonian dynamics", "rigid body mechanics"],
		children: [
			{
				id: "ipho-mech-cons",
				title: "Kinematics, Newton's Laws & Conservation Laws",
				tier: "T1",
				notes: "Free-body analysis, work-energy, impulse, and center-of-mass frames.",
				keywords: ["newton second law", "conservation of momentum", "work-energy theorem", "center of mass"],
			},
			{
				id: "ipho-mech-rot",
				title: "Rigid Body Rotation, Torque & Moment of Inertia",
				tier: "T2",
				notes: "Rolling constraints, parallel/perpendicular axis theorems, and angular impulse.",
				keywords: ["moment of inertia", "angular momentum", "rolling without slipping", "parallel axis theorem"],
			},
			{
				id: "ipho-mech-nonin",
				title: "Non-Inertial Frames, Small Oscillations & Normal Modes",
				tier: "T3",
				notes: "Coriolis and centrifugal forces, coupled oscillators, and stability analysis.",
				keywords: ["coriolis force", "normal modes", "coupled oscillators", "centrifugal force"],
			},
			{
				id: "ipho-mech-lagr",
				title: "Lagrangian Mechanics, Central Forces & Virial Theorem",
				tier: "T4",
				notes: "Generalized coordinates, Kepler orbits, effective potentials, and invariants.",
				keywords: ["lagrangian mechanics", "euler-lagrange equation", "kepler orbit", "virial theorem"],
			},
			{
				id: "ipho-mech-peak",
				title: "Continuous Media, Gyroscopic Precession & Adiabatic Invariants",
				tier: "T5",
				notes: "Euler equations for gyroscopes, elastic waves, and slow parameter shifts.",
				keywords: ["gyroscopic precession", "adiabatic invariant", "elasticity", "fluid dynamics"],
			},
		],
	},
	{
		id: "ipho-em",
		title: "Electromagnetism",
		tier: "T2",
		notes: "Electrostatics, magnetostatics, electromagnetic induction, and Maxwell fields.",
		keywords: ["electromagnetism", "maxwell equations", "electrodynamics"],
		children: [
			{
				id: "ipho-em-stat",
				title: "Electrostatics, Gauss's Law & Conductors",
				tier: "T1",
				notes: "Flux symmetry, electrostatic potential, capacitance, and field energy.",
				keywords: ["gauss law", "electric potential", "capacitance", "electrostatic equilibrium"],
			},
			{
				id: "ipho-em-mag",
				title: "Magnetostatics, Biot-Savart, Ampere & Lorentz Force",
				tier: "T2",
				notes: "Charged-particle trajectories, current distributions, and magnetic dipoles.",
				keywords: ["biot-savart law", "ampere law", "lorentz force", "magnetic dipole"],
			},
			{
				id: "ipho-em-ind",
				title: "Faraday Induction, Inductance & AC Circuits",
				tier: "T3",
				notes: "Motional EMF, eddy damping, mutual inductance, and RLC resonance.",
				keywords: ["faraday law", "lenz law", "mutual inductance", "rlc resonance"],
			},
			{
				id: "ipho-em-img",
				title: "Method of Images, Dielectrics & Boundary Value Problems",
				tier: "T4",
				notes: "Conducting spheres/planes, bound charges, and multipole approximations.",
				keywords: ["method of images", "dielectric polarization", "bound charge", "multipole expansion"],
			},
			{
				id: "ipho-em-peak",
				title: "Maxwell Stress Tensor, Poynting Flux & Relativistic Electrodynamics",
				tier: "T5",
				notes: "Field momentum, radiation pressure, waveguides, and Lorentz-boosted fields.",
				keywords: ["poynting vector", "maxwell stress tensor", "electromagnetic wave", "radiation pressure"],
			},
		],
	},
	{
		id: "ipho-thermo",
		title: "Thermodynamics & Statistical Physics",
		tier: "T2",
		notes: "Heat engines, entropy bounds, kinetic transport, and phase equilibria.",
		keywords: ["thermodynamics", "statistical mechanics", "kinetic theory"],
		children: [
			{
				id: "ipho-thermo-ideal",
				title: "Ideal Gas, First Law & Polytropic Processes",
				tier: "T1",
				notes: "State variables, adiabatic expansion, heat capacities, and work integrals.",
				keywords: ["ideal gas law", "first law of thermodynamics", "adiabatic process", "heat capacity"],
			},
			{
				id: "ipho-thermo-ent",
				title: "Entropy, Carnot Cycles & Second Law Bounds",
				tier: "T2",
				notes: "Reversible vs irreversible entropy change and maximum work extraction.",
				keywords: [
					"second law of thermodynamics",
					"carnot cycle",
					"thermodynamic entropy",
					"entropy change",
					"heat engine",
				],
			},
			{
				id: "ipho-thermo-kin",
				title: "Kinetic Theory, Maxwell-Boltzmann Distribution & Transport",
				tier: "T3",
				notes: "Equipartition, effusion, mean free path, and thermal diffusion.",
				keywords: ["maxwell-boltzmann distribution", "mean free path", "equipartition theorem", "thermal conductivity"],
			},
			{
				id: "ipho-thermo-phase",
				title: "Phase Transitions, Clausius-Clapeyron & Blackbody Radiation",
				tier: "T4",
				notes: "Vapor pressure curves, Gibbs free energy, and Stefan-Boltzmann radiative balance.",
				keywords: ["clausius-clapeyron", "stefan-boltzmann law", "planck radiation", "gibbs free energy"],
			},
			{
				id: "ipho-thermo-peak",
				title: "Non-Equilibrium Cycles, Surface Tension & Degenerate Gases",
				tier: "T5",
				notes: "Capillary equilibria, Laplace pressure, chemical potential, and Fermi pressure.",
				keywords: ["surface tension", "laplace pressure", "fermi energy", "chemical potential"],
			},
		],
	},
	{
		id: "ipho-modern",
		title: "Waves, Optics & Modern Physics",
		tier: "T2",
		notes: "Ray and wave optics, special relativity, and foundational quantum mechanics.",
		keywords: ["wave optics", "special relativity", "quantum physics"],
		children: [
			{
				id: "ipho-modern-geo",
				title: "Geometrical Optics, Thin Lenses & Fermat's Principle",
				tier: "T1",
				notes: "Snell's law, imaging systems, prisms, and total internal reflection.",
				keywords: ["snell law", "fermat principle", "thin lens equation", "total internal reflection"],
			},
			{
				id: "ipho-modern-int",
				title: "Interference, Diffraction Gratings & Polarization",
				tier: "T2",
				notes: "Coherence, thin films, Fraunhofer diffraction, and Brewster angle.",
				keywords: ["young double slit", "diffraction grating", "brewster angle", "thin film interference"],
			},
			{
				id: "ipho-modern-rel",
				title: "Special Relativity, Lorentz Transformations & Four-Vectors",
				tier: "T3",
				notes: "Spacetime intervals, relativistic Doppler shift, and threshold kinematics.",
				keywords: ["lorentz transformation", "time dilation", "relativistic four-momentum", "doppler shift"],
			},
			{
				id: "ipho-modern-qm",
				title: "Wave-Particle Duality, Bohr Model & Quantum Wells",
				tier: "T4",
				notes: "Photoelectric effect, de Broglie waves, uncertainty bounds, and bound states.",
				keywords: ["de broglie wavelength", "photoelectric effect", "heisenberg uncertainty", "schrodinger equation"],
			},
			{
				id: "ipho-modern-peak",
				title: "Coupled Waveguides, Relativistic Collisions & Semiclassical Quantization",
				tier: "T5",
				notes: "Dispersion relations, Compton kinematics, Fabry-Perot cavities, and WKB estimates.",
				keywords: ["wkb approximation", "compton scattering", "dispersion relation", "fabry-perot"],
			},
		],
	},
];

const IOI_SEED: readonly SeedNodeSpec[] = [
	{
		id: "ioi-ds",
		title: "Data Structures",
		tier: "T2",
		notes: "Range query structures, tree decompositions, persistence, and dynamic maintenance.",
		keywords: ["data structures", "range queries", "balanced search tree"],
		children: [
			{
				id: "ioi-ds-basic",
				title: "Prefix Sums, Binary Search & Disjoint Set Union",
				tier: "T1",
				notes: "Monotonic predicates, two pointers, difference arrays, and union-find.",
				keywords: ["prefix sum", "binary search", "disjoint set union", "two pointers"],
			},
			{
				id: "ioi-ds-seg",
				title: "Fenwick Trees, Segment Trees & Sparse Tables",
				tier: "T2",
				notes: "Point/range updates, lazy propagation, and idempotent range queries.",
				keywords: ["segment tree", "fenwick tree", "sparse table", "lazy propagation"],
			},
			{
				id: "ioi-ds-tree",
				title: "Heavy-Light Decomposition, Euler Tour & Offline Queries",
				tier: "T3",
				notes: "Subtree flattening, LCA binary lifting, and offline sweep queries.",
				keywords: ["heavy-light decomposition", "euler tour", "lowest common ancestor", "mo algorithm"],
			},
			{
				id: "ioi-ds-adv",
				title: "Persistent Segment Trees, Treaps & Li Chao Trees",
				tier: "T4",
				notes: "Versioned trees, implicit treaps, small-to-large merging, and line envelopes.",
				keywords: ["persistent segment tree", "treap", "li chao tree", "small to large merging"],
			},
			{
				id: "ioi-ds-peak",
				title: "Link-Cut Trees, Segment Tree Beats & Dynamic Connectivity",
				tier: "T5",
				notes: "Amortized splay paths, tag-min beats analysis, and rollback DSU divide-and-conquer.",
				keywords: ["link-cut tree", "segment tree beats", "dynamic connectivity", "centroid decomposition"],
			},
		],
	},
	{
		id: "ioi-graph",
		title: "Graph Algorithms",
		tier: "T2",
		notes: "Traversals, shortest paths, connectivity decompositions, and network flows.",
		keywords: ["graph algorithms", "shortest path", "network flow"],
		children: [
			{
				id: "ioi-graph-trav",
				title: "BFS, DFS, Topological Sort & Minimum Spanning Trees",
				tier: "T1",
				notes: "Graph traversal invariants, DAG ordering, Kruskal, and Prim.",
				keywords: ["breadth-first search", "depth-first search", "topological sort", "kruskal algorithm"],
			},
			{
				id: "ioi-graph-sp",
				title: "Dijkstra, Bellman-Ford, Floyd-Warshall & 0-1 BFS",
				tier: "T2",
				notes: "Shortest-path potentials, negative-cycle checks, and state-space graphs.",
				keywords: ["dijkstra algorithm", "bellman-ford", "shortest path", "minimum spanning tree"],
			},
			{
				id: "ioi-graph-comp",
				title: "Bridges, Articulation Points, SCC & 2-SAT",
				tier: "T3",
				notes: "Tarjan low-link values, condensation DAGs, block-cut trees, and implication graphs.",
				keywords: ["strongly connected components", "tarjan algorithm", "biconnected components", "2-sat"],
			},
			{
				id: "ioi-graph-flow",
				title: "Maximum Flow, Min-Cut & Bipartite Matching",
				tier: "T4",
				notes: "Dinic blocking flows, min-cut modeling, Konig's theorem, and min-cost flow.",
				keywords: ["dinic algorithm", "max-flow min-cut", "bipartite matching", "minimum cost flow"],
			},
			{
				id: "ioi-graph-peak",
				title: "Dominator Trees, Matroid Intersection & Planar Duals",
				tier: "T5",
				notes: "Lengauer-Tarjan dominators, Gomory-Hu cut trees, and matroid exchange graphs.",
				keywords: ["matroid intersection", "dominator tree", "gomory-hu tree", "planar graph dual"],
			},
		],
	},
	{
		id: "ioi-dp",
		title: "Dynamic Programming & Optimization",
		tier: "T2",
		notes: "State formulation, greedy exchange proofs, and sub-quadratic transition speedups.",
		keywords: ["dynamic programming", "greedy algorithm", "combinatorial optimization"],
		children: [
			{
				id: "ioi-dp-core",
				title: "Knapsack, Interval DP & Greedy Exchange Arguments",
				tier: "T1",
				notes: "Optimal substructure, LIS patience sorting, and exchange proofs.",
				keywords: ["knapsack", "greedy exchange", "longest increasing subsequence", "memoization"],
			},
			{
				id: "ioi-dp-tree",
				title: "Tree DP, Bitmask DP & Digit DP",
				tier: "T2",
				notes: "Rerooting transitions, subset states, and bounded digit counting.",
				keywords: ["tree dp", "bitmask dp", "rerooting dp", "digit dp"],
			},
			{
				id: "ioi-dp-opt",
				title: "Convex Hull Trick & Divide-and-Conquer DP Optimization",
				tier: "T3",
				notes: "Quadrangle inequality, monotonic decision points, and deque speedups.",
				keywords: ["convex hull trick", "divide and conquer dp", "knuth optimization", "monotonic queue"],
			},
			{
				id: "ioi-dp-aliens",
				title: "Aliens Trick (Lagrangian Relaxation) & Slope Trick",
				tier: "T4",
				notes: "Parametric penalty binary search and piecewise-linear convex DP maintenance.",
				keywords: ["aliens trick", "slope trick", "lagrangian relaxation", "matrix exponentiation"],
			},
			{
				id: "ioi-dp-peak",
				title: "Connected Component DP, SOS DP & Polylog DP Transitions",
				tier: "T5",
				notes: "Sum over subsets, permutation component insertions, and Monge min-plus convolutions.",
				keywords: ["sum over subsets", "connected component dp", "min-plus convolution", "monge array"],
			},
		],
	},
	{
		id: "ioi-strgeom",
		title: "Strings, Math & Computational Geometry",
		tier: "T2",
		notes: "Linear-time string automata, polynomial transforms, and planar geometry sweeps.",
		keywords: ["string algorithms", "computational geometry", "fast fourier transform"],
		children: [
			{
				id: "ioi-sg-basic",
				title: "Prefix Function (KMP), Z-Algorithm & Polynomial Hashing",
				tier: "T1",
				notes: "Linear pattern matching, periodicity lemmas, and double-modulus hashes.",
				keywords: ["kmp algorithm", "z-algorithm", "rolling hash", "modular inverse"],
			},
			{
				id: "ioi-sg-geom",
				title: "Orientation Tests, Convex Hull & Line Sweep",
				tier: "T2",
				notes: "Cross-product predicates, Andrew monotone chain, and event-point sweeps.",
				keywords: ["convex hull", "line sweep", "cross product", "closest pair"],
			},
			{
				id: "ioi-sg-str",
				title: "Aho-Corasick, Suffix Arrays & Manacher's Algorithm",
				tier: "T3",
				notes: "Multi-pattern failure links, Kasai LCP arrays, and palindromic radii.",
				keywords: ["aho-corasick", "suffix array", "manacher algorithm", "lcp array"],
			},
			{
				id: "ioi-sg-fft",
				title: "Suffix Automaton, FFT / NTT & Half-Plane Intersection",
				tier: "T4",
				notes: "Endpos equivalence classes, polynomial convolution, and convex polygon intersections.",
				keywords: ["suffix automaton", "fast fourier transform", "number theoretic transform", "half-plane intersection"],
			},
			{
				id: "ioi-sg-peak",
				title: "Minkowski Sums, Voronoi / Delaunay & Generating Function Algorithms",
				tier: "T5",
				notes: "Formal power series inversion, Delaunay duals, and geometric divide-and-conquer.",
				keywords: ["minkowski sum", "delaunay triangulation", "generating function", "polygonal visibility"],
			},
		],
	},
];

const IAIO_SEED: readonly SeedNodeSpec[] = [
	{
		id: "iaio-math",
		title: "ML Math & Convex Optimization",
		tier: "T2",
		notes: "Linear algebra, probability, information theory, and convergence analysis.",
		keywords: ["machine learning math", "convex optimization", "matrix calculus"],
		children: [
			{
				id: "iaio-math-la",
				title: "Matrix Decompositions, Eigenvalues & SVD",
				tier: "T1",
				notes: "Spectral decomposition, low-rank approximations, and positive semidefinite matrices.",
				keywords: ["singular value decomposition", "eigenvalue", "positive semidefinite", "matrix rank"],
			},
			{
				id: "iaio-math-prob",
				title: "Bayes' Rule, Expectation, Variance & Information Entropy",
				tier: "T2",
				notes: "Conditional distributions, KL divergence, mutual information, and cross-entropy.",
				keywords: ["bayes theorem", "kl divergence", "cross-entropy", "conditional expectation"],
			},
			{
				id: "iaio-math-opt",
				title: "Convexity, Gradient Descent, Momentum & KKT Conditions",
				tier: "T3",
				notes: "Smoothness/strong-convexity rates, Lagrangian duality, and constrained optima.",
				keywords: ["gradient descent", "convex optimization", "kkt conditions", "lagrange multiplier"],
			},
			{
				id: "iaio-math-stat",
				title: "Concentration Inequalities, MLE/MAP & Bias-Variance Tradeoff",
				tier: "T4",
				notes: "Hoeffding/Chernoff tails, Fisher information, and estimator risk decomposition.",
				keywords: ["hoeffding inequality", "maximum likelihood", "bias-variance tradeoff", "fisher information"],
			},
			{
				id: "iaio-math-peak",
				title: "Spectral Convergence, Second-Order Methods & Optimal Transport",
				tier: "T5",
				notes: "Wasserstein metrics, Hessian conditioning, mirror descent, and PAC-Bayes bounds.",
				keywords: ["wasserstein distance", "hessian conditioning", "mirror descent", "pac-bayes"],
			},
		],
	},
	{
		id: "iaio-ml",
		title: "Classical ML & Probabilistic Modeling",
		tier: "T2",
		notes: "Supervised estimators, ensemble trees, kernel machines, and latent-variable inference.",
		keywords: ["statistical learning", "probabilistic model", "supervised learning"],
		children: [
			{
				id: "iaio-ml-lin",
				title: "Linear & Logistic Regression, Regularization (L1/L2)",
				tier: "T1",
				notes: "Closed-form normal equations, log-loss convexity, ridge shrinkage, and sparsity.",
				keywords: ["linear regression", "logistic regression", "ridge regularization", "lasso"],
			},
			{
				id: "iaio-ml-tree",
				title: "Decision Trees, Bagging & Gradient Boosted Trees",
				tier: "T2",
				notes: "Impurity criteria, variance reduction via bagging, and functional residual boosting.",
				keywords: ["decision tree", "random forest", "gradient boosting", "gini impurity"],
			},
			{
				id: "iaio-ml-kern",
				title: "Support Vector Machines, Kernel Trick & PCA",
				tier: "T3",
				notes: "Margin maximization, Mercer kernels, dual formulations, and variance projection.",
				keywords: ["support vector machine", "kernel trick", "principal component analysis", "margin maximization"],
			},
			{
				id: "iaio-ml-em",
				title: "Gaussian Mixtures, EM Algorithm & Variational Inference",
				tier: "T4",
				notes: "Evidence lower bound (ELBO), latent responsibilities, and mean-field updates.",
				keywords: ["expectation maximization", "gaussian mixture", "variational inference", "elbo"],
			},
			{
				id: "iaio-ml-peak",
				title: "Graphical Models, Belief Propagation & Causal Identification",
				tier: "T5",
				notes: "D-separation, factor-graph message passing, and structural causal do-calculus.",
				keywords: ["bayesian network", "belief propagation", "markov random field", "do-calculus"],
			},
		],
	},
	{
		id: "iaio-dl",
		title: "Deep Learning & Representation Architectures",
		tier: "T2",
		notes: "Neural network differentiation, inductive biases, attention, and generative objectives.",
		keywords: ["deep learning", "neural network", "representation learning"],
		children: [
			{
				id: "iaio-dl-bp",
				title: "Multilayer Perceptrons, Backpropagation & Activation Functions",
				tier: "T1",
				notes: "Reverse-mode autodiff, Jacobian shapes, initialization, and gradient stability.",
				keywords: ["backpropagation", "chain rule", "activation function", "vanishing gradient"],
			},
			{
				id: "iaio-dl-cnn",
				title: "Convolutions, Normalization & Residual Connections",
				tier: "T2",
				notes: "Receptive fields, translation equivariance, batch/layer norm, and skip paths.",
				keywords: ["convolutional neural network", "batch normalization", "residual connection", "receptive field"],
			},
			{
				id: "iaio-dl-attn",
				title: "Self-Attention, Transformers & Positional Encodings",
				tier: "T3",
				notes: "Scaled dot-product attention, multi-head projections, causal masking, and RoPE.",
				keywords: ["self-attention", "transformer architecture", "positional encoding", "layer normalization"],
			},
			{
				id: "iaio-dl-gen",
				title: "Contrastive Learning, VAEs & Diffusion Objectives",
				tier: "T4",
				notes: "InfoNCE loss, reparameterization trick, denoising score matching, and sampling.",
				keywords: ["contrastive learning", "variational autoencoder", "diffusion model", "score matching"],
			},
			{
				id: "iaio-dl-peak",
				title: "Scaling Laws, Mechanistic Interpretability & Multi-Modal Alignment",
				tier: "T5",
				notes: "Compute-optimal tradeoffs, attention circuit analysis, KV caching, and LoRA.",
				keywords: ["scaling laws", "attention head", "kv cache", "low-rank adaptation"],
			},
		],
	},
	{
		id: "iaio-eval",
		title: "Evaluation, Generalization & Empirical Workflow",
		tier: "T2",
		notes: "Validation discipline, shift robustness, reinforcement learning, and ablations.",
		keywords: ["model evaluation", "model generalization", "generalization error", "experimental design"],
		children: [
			{
				id: "iaio-eval-met",
				title: "Classification/Regression Metrics, Precision-Recall & ROC-AUC",
				tier: "T1",
				notes: "Metric alignment with task objectives, thresholds, and calibration diagnostics.",
				keywords: ["roc auc", "f1 score", "confusion matrix", "mean squared error"],
			},
			{
				id: "iaio-eval-cv",
				title: "Cross-Validation, Data Leakage Guards & Calibration",
				tier: "T2",
				notes: "Stratified/grouped folds, preprocessing isolation, and temperature scaling.",
				keywords: ["cross-validation", "data leakage", "probability calibration", "stratified split"],
			},
			{
				id: "iaio-eval-shift",
				title: "Distribution Shift, Imbalanced Data & Feature Engineering",
				tier: "T3",
				notes: "Covariate/label shift, importance reweighting, and domain-informed features.",
				keywords: ["distribution shift", "class imbalance", "importance weighting", "feature selection"],
			},
			{
				id: "iaio-eval-rl",
				title: "Markov Decision Processes, Policy Gradients & Bandits",
				tier: "T4",
				notes: "Bellman optimality, value iteration, REINFORCE variance reduction, and UCB.",
				keywords: ["markov decision process", "policy gradient", "bellman equation", "multi-armed bandit"],
			},
			{
				id: "iaio-eval-peak",
				title: "Error Analysis, Ablation Studies & Sample-Efficient Search",
				tier: "T5",
				notes: "Systematic failure slicing, Bayesian hyperparameter search, and generalization bounds.",
				keywords: ["ablation study", "bayesian optimization", "active learning", "generalization bound"],
			},
		],
	},
];

function materializeNodes(
	specs: readonly SeedNodeSpec[],
	tierSoloMinutes?: Readonly<Record<TierId, number>>,
): SyllabusNode[] {
	return specs.map((spec) => {
		const configured = tierSoloMinutes?.[spec.tier];
		const soloMinutes =
			configured !== undefined && isValidNodeSoloMinutes(configured)
				? configured
				: TIER_DEFINITIONS[spec.tier].defaultSoloMinutes;
		return {
			id: spec.id,
			title: spec.title,
			tier: spec.tier,
			soloMinutes,
			notes: spec.notes,
			keywords: [...spec.keywords],
			seed: true,
			children: spec.children ? materializeNodes(spec.children, tierSoloMinutes) : [],
		};
	});
}

export function createSeedSyllabi(tierSoloMinutes?: Readonly<Record<TierId, number>>): SyllabiByTrack {
	return {
		IMO: materializeNodes(IMO_SEED, tierSoloMinutes),
		IPhO: materializeNodes(IPHO_SEED, tierSoloMinutes),
		IOI: materializeNodes(IOI_SEED, tierSoloMinutes),
		IAIO: materializeNodes(IAIO_SEED, tierSoloMinutes),
	};
}
