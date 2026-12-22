import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createSeedSyllabi } from "../src/seed-syllabus.ts";
import {
	ALLOWED_DIAGRAM_MIME_TYPES,
	CURATED_ONLY_TIERS,
	MAX_DIAGRAM_BYTES,
	TASK_PROVENANCE_LABELS,
	TASK_STATUS_LABELS,
	assertTaskProvenanceAllowed,
	assertValidDiagramAttachment,
	completeAttemptRecord,
	createAttemptRecord,
	createTaskRecord,
	deriveTaskProvenance,
	deriveTaskStatus,
	filterPublicTasks,
	getRevealedSpoiler,
	isSourceKindAllowedForTier,
	isValidAttemptList,
	isValidCspImageSrc,
	isValidStoredTaskList,
	isValidStoredTaskRecord,
	toPublicTaskView,
	unlockTaskSpoiler,
	updateTaskRecord,
	validateTaskProvenance,
	type AttemptRecord,
	type StoredTaskRecord,
	type TaskDiagramAttachment,
} from "../src/tasks.ts";

const T0 = "2026-12-22T10:00:00.000Z";
const T1 = "2026-12-22T11:00:00.000Z";
const T2 = "2026-12-22T12:00:00.000Z";
const T3 = "2026-12-22T13:00:00.000Z";

const TINY_PNG_DATA_URI = "data:image/png;base64,iVBORw0KGgo=";
const TINY_JPEG_DATA_URI = "data:image/jpeg;base64,/9j/4AAQSkZJ";
const TINY_WEBP_DATA_URI = "data:image/webp;base64,UklGRh4AAABX";
const TINY_GIF_DATA_URI = "data:image/gif;base64,R0lGODlhAQAB";

describe("split provenance guard and task creation", () => {
	test("allows curated_external, general_textbook, and ai_generated for T1-T2 while restricting T3-T5 strictly to curated_external", () => {
		assert.deepEqual([...CURATED_ONLY_TIERS].sort(), ["T3", "T4", "T5"]);
		assert.equal(TASK_PROVENANCE_LABELS.official, "Official");
		assert.equal(TASK_PROVENANCE_LABELS.ungrounded, "Ungrounded (AI-derived)");
		assert.equal(TASK_PROVENANCE_LABELS.ai_generated, "AI-generated");

		for (const tier of ["T1", "T2"] as const) {
			assert.equal(isSourceKindAllowedForTier(tier, "curated_external"), true);
			assert.equal(isSourceKindAllowedForTier(tier, "general_textbook"), true);
			assert.equal(isSourceKindAllowedForTier(tier, "ai_generated"), true);
		}

		for (const tier of ["T3", "T4", "T5"] as const) {
			assert.equal(isSourceKindAllowedForTier(tier, "curated_external"), true);
			assert.equal(isSourceKindAllowedForTier(tier, "general_textbook"), false);
			assert.equal(isSourceKindAllowedForTier(tier, "ai_generated"), false);

			assert.throws(
				() =>
					assertTaskProvenanceAllowed({
						tier,
						sourceKind: "general_textbook",
						hasSpoilerVault: true,
					}),
				new RegExp(tier),
			);
			assert.throws(
				() =>
					assertTaskProvenanceAllowed({
						tier,
						sourceKind: "ai_generated",
						hasSpoilerVault: false,
					}),
				new RegExp(tier),
			);
		}

		assert.equal(deriveTaskProvenance("curated_external", true), "official");
		assert.equal(deriveTaskProvenance("curated_external", false), "ungrounded");
		assert.equal(deriveTaskProvenance("general_textbook", true), "official");
		assert.equal(deriveTaskProvenance("general_textbook", false), "ungrounded");
		assert.equal(deriveTaskProvenance("ai_generated", true), "ai_generated");
		assert.equal(deriveTaskProvenance("ai_generated", false), "ai_generated");

		const mismatched = validateTaskProvenance({
			tier: "T4",
			sourceKind: "curated_external",
			hasSpoilerVault: false,
			provenance: "official",
		});
		assert.equal(mismatched.ok, false);
	});

	test("creates and updates tasks while enforcing syllabus links, subparts, workspace links, and non-leaking spoiler vault validation", () => {
		const syllabi = createSeedSyllabi();

		const iphoTask = createTaskRecord({
			id: "task-ipho-1",
			trackId: "IPhO",
			tier: "T4",
			title: "  Rotating Magnetic Cylinder  ",
			statement: "A conducting cylinder rotates in a uniform axial magnetic field.",
			subparts: [
				{ id: "part-a1", label: "A.1", prompt: "Find the radial electric field inside the cylinder.", maxPoints: 3 },
				{ id: "part-a2", label: "A.2", prompt: "Determine the surface charge density.", maxPoints: 4.5 },
			],
			syllabusNodeIds: ["ipho-em-ind", "ipho-mech-rot"],
			diagrams: [
				{
					id: "diag-1",
					src: TINY_PNG_DATA_URI,
					mimeType: "image/png",
					caption: "Cross-section diagram",
				},
			],
			sourceKind: "curated_external",
			originFormat: "pdf",
			sourceCitation: "IPhO 2024 Theoretical Problem 1",
			importedFileName: "ipho-2024-t1.pdf",
			soloMinutes: 150,
			createdAt: T0,
			syllabi,
		});

		assert.equal(iphoTask.title, "Rotating Magnetic Cylinder");
		assert.equal(iphoTask.provenance, "ungrounded");
		assert.equal(iphoTask.solutionViewedAt, null);
		assert.equal(iphoTask.subparts.length, 2);
		assert.equal(isValidStoredTaskRecord(iphoTask), true);

		const ioiTask = createTaskRecord({
			id: "task-ioi-1",
			trackId: "IOI",
			tier: "T3",
			title: "Dynamic Tree Queries",
			statement: "Maintain path aggregates under edge weight updates.",
			syllabusNodeIds: ["ioi-ds-tree"],
			workspaceLinks: { ioiTestdataPath: "C:\\olympiad\\ioi\\testdata\\tree-queries" },
			sourceKind: "curated_external",
			originFormat: "markdown",
			soloMinutes: 60,
			spoilerVault: {
				referenceSolution: "Decompose the tree with heavy-light decomposition.",
				markingScheme: "Subtask 1 (20 pts): O(NQ). Full (100 pts): O(Q log^2 N).",
			},
			createdAt: T0,
			syllabi,
		});
		assert.equal(ioiTask.provenance, "official");
		assert.equal(ioiTask.workspaceLinks?.ioiTestdataPath, "C:\\olympiad\\ioi\\testdata\\tree-queries");

		const iaioTask = createTaskRecord({
			id: "task-iaio-1",
			trackId: "IAIO",
			tier: "T2",
			title: "Calibration Under Label Shift",
			statement: "Derive temperature scaling and evaluate ECE on the local validation split.",
			syllabusNodeIds: ["iaio-eval-cv"],
			workspaceLinks: { iaioWorkspacePath: "/home/learner/iaio/calibration-lab" },
			sourceKind: "general_textbook",
			originFormat: "manual",
			soloMinutes: 35,
			createdAt: T0,
			syllabi,
		});
		assert.equal(iaioTask.provenance, "ungrounded");
		assert.equal(iaioTask.workspaceLinks?.iaioWorkspacePath, "/home/learner/iaio/calibration-lab");

		assert.throws(
			() =>
				createTaskRecord({
					id: "task-bad-track-link",
					trackId: "IMO",
					tier: "T3",
					title: "Bad Workspace Link",
					statement: "Proof task.",
					workspaceLinks: { ioiTestdataPath: "/tmp/testdata" },
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
				}),
			/IOI/,
		);

		assert.throws(
			() =>
				createTaskRecord({
					id: "task-bad-iaio-link",
					trackId: "IOI",
					tier: "T3",
					title: "Bad IAIO Link",
					statement: "Algorithm task.",
					workspaceLinks: { iaioWorkspacePath: "/tmp/workspace" },
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
				}),
			/IAIO/,
		);

		for (const badPath of ["https://example.com/data", "file:///etc/passwd", "blob:https://x/1", "bad\u0000path", "   "]) {
			assert.throws(() =>
				createTaskRecord({
					id: "task-bad-path",
					trackId: "IOI",
					tier: "T3",
					title: "URL Path",
					statement: "Statement",
					workspaceLinks: { ioiTestdataPath: badPath },
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
				}),
			);
		}

		assert.throws(
			() =>
				createTaskRecord({
					id: "task-bad-syllabus",
					trackId: "IMO",
					tier: "T3",
					title: "Cross-track syllabus link",
					statement: "Statement",
					syllabusNodeIds: ["ipho-mech-cons"],
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
					syllabi,
				}),
			/Track IMO/,
		);

		assert.throws(
			() =>
				createTaskRecord({
					id: "task-dup-subpart",
					trackId: "IPhO",
					tier: "T3",
					title: "Duplicate Subparts",
					statement: "Statement",
					subparts: [
						{ id: "a1", label: "A.1", prompt: "First" },
						{ id: "a1", label: "A.2", prompt: "Second" },
					],
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
				}),
			/Duplicate/,
		);

		const secretText = "TOP_SECRET_SPOILER_TOKEN_98765";
		const overlongSecret = `${secretText}${"x".repeat(60_000)}`;
		assert.throws(
			() =>
				createTaskRecord({
					id: "task-overlong-spoiler",
					trackId: "IMO",
					tier: "T3",
					title: "Overlong Spoiler",
					statement: "Statement",
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					spoilerVault: { referenceSolution: overlongSecret },
					createdAt: T0,
				}),
			(error: unknown) => error instanceof Error && !error.message.includes(secretText),
		);

		assert.throws(
			() =>
				createTaskRecord({
					id: "task-empty-vault",
					trackId: "IMO",
					tier: "T3",
					title: "Empty Vault",
					statement: "Statement",
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					spoilerVault: {},
					createdAt: T0,
				}),
			/vault/i,
		);

		const upgraded = updateTaskRecord(iphoTask, {
			spoilerVault: { referenceSolution: "Integrate v x B radially from 0 to R." },
			updatedAt: T1,
			syllabi,
		});
		assert.equal(upgraded.provenance, "official");
		assert.equal(iphoTask.provenance, "ungrounded");

		assert.throws(
			() =>
				updateTaskRecord(iaioTask, {
					tier: "T4",
					updatedAt: T1,
					syllabi,
				}),
			/T4/,
		);
	});
});

describe("CSP-safe diagram validation", () => {
	test("accepts base64 raster data URIs up to 2 MiB and same-origin raster paths, rejecting unsafe schemes and mismatches", () => {
		assert.deepEqual(ALLOWED_DIAGRAM_MIME_TYPES, ["image/png", "image/jpeg", "image/webp", "image/gif"]);

		assert.equal(isValidCspImageSrc(TINY_PNG_DATA_URI, "image/png"), true);
		assert.equal(isValidCspImageSrc(TINY_JPEG_DATA_URI, "image/jpeg"), true);
		assert.equal(isValidCspImageSrc(TINY_WEBP_DATA_URI, "image/webp"), true);
		assert.equal(isValidCspImageSrc(TINY_GIF_DATA_URI, "image/gif"), true);

		assert.equal(isValidCspImageSrc("/diagrams/ipho-circuit.png", "image/png"), true);
		assert.equal(isValidCspImageSrc("/assets/sub_dir/fig-1.jpg", "image/jpeg"), true);
		assert.equal(isValidCspImageSrc("/assets/fig-2.JPEG", "image/jpeg"), true);
		assert.equal(isValidCspImageSrc("/assets/fig-3.webp", "image/webp"), true);
		assert.equal(isValidCspImageSrc("/assets/fig-4.gif", "image/gif"), true);

		const exactMaxBase64 = Buffer.alloc(MAX_DIAGRAM_BYTES, 1).toString("base64");
		assert.equal(isValidCspImageSrc(`data:image/png;base64,${exactMaxBase64}`, "image/png"), true);

		const overMaxBase64 = Buffer.alloc(MAX_DIAGRAM_BYTES + 1, 1).toString("base64");
		assert.equal(isValidCspImageSrc(`data:image/png;base64,${overMaxBase64}`, "image/png"), false);

		const rejected: Array<{ src: string; mime?: "image/png" | "image/jpeg" | "image/webp" | "image/gif" }> = [
			{ src: "blob:https://localhost/abc-123" },
			{ src: "http://example.com/a.png" },
			{ src: "https://example.com/a.png" },
			{ src: "//cdn.example.com/a.png" },
			{ src: "javascript:alert(1)" },
			{ src: "file:///C:/diagrams/a.png" },
			{ src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
			{ src: "data:image/png,not-base64" },
			{ src: "data:image/png;base64," },
			{ src: "data:image/png;base64,abc" },
			{ src: "data:image/png;base64,AA BB" },
			{ src: TINY_JPEG_DATA_URI, mime: "image/png" },
			{ src: "/diagrams/vector.svg" },
			{ src: "/diagrams/../secret.png" },
			{ src: "/diagrams/./a.png" },
			{ src: "/diagrams/a.png?token=1" },
			{ src: "/diagrams/a.png#frag" },
			{ src: "/diagrams/a\\b.png" },
			{ src: "/diagrams/a.png", mime: "image/jpeg" },
			{ src: "diagrams/relative-without-leading-slash.png" },
		];
		for (const item of rejected) {
			assert.equal(isValidCspImageSrc(item.src, item.mime), false, `Expected rejection for ${item.src}`);
		}

		const validDiagram = assertValidDiagramAttachment({
			id: "fig-1",
			src: "/diagrams/circuit.png",
			mimeType: "image/png",
			caption: "  Circuit schematic  ",
		});
		assert.equal(validDiagram.caption, "Circuit schematic");

		assert.throws(
			() =>
				assertValidDiagramAttachment({
					id: "fig-bad",
					src: "blob:https://localhost/1",
					mimeType: "image/png",
					caption: "Bad",
				}),
			/img-src/i,
		);

		const nineDiagrams: TaskDiagramAttachment[] = Array.from({ length: 9 }, (_, index) => ({
			id: `d-${index}`,
			src: TINY_PNG_DATA_URI,
			mimeType: "image/png",
			caption: `Figure ${index}`,
		}));
		assert.throws(
			() =>
				createTaskRecord({
					id: "task-too-many-diagrams",
					trackId: "IPhO",
					tier: "T3",
					title: "Nine Figures",
					statement: "Statement",
					diagrams: nineDiagrams,
					sourceKind: "curated_external",
					originFormat: "manual",
					soloMinutes: 60,
					createdAt: T0,
				}),
			/8/,
		);
	});
});

describe("spoiler lock, public projection, attempt ledger, and status derivation", () => {
	test("projects PublicTaskView without leaking spoiler fields and enforces permanent monotonic unlock", () => {
		const secretSolution = "UNIQUE_SECRET_PROOF_STEP_XYZ";
		const secretRubric = "UNIQUE_SECRET_RUBRIC_POINT_ABC";
		const task = createTaskRecord({
			id: "task-imo-1",
			trackId: "IMO",
			tier: "T4",
			title: "Functional Equation Rigidity",
			statement: "Find all functions f: R -> R satisfying f(x + f(y)) = f(x) + y.",
			sourceKind: "curated_external",
			originFormat: "manual",
			soloMinutes: 150,
			spoilerVault: {
				referenceSolution: secretSolution,
				markingScheme: secretRubric,
			},
			createdAt: T0,
		});

		const lockedPublic = toPublicTaskView(task, []);
		assert.equal(lockedPublic.spoilerLock.state, "locked");
		if (lockedPublic.spoilerLock.state === "locked") {
			assert.equal(lockedPublic.spoilerLock.hasReferenceSolution, true);
			assert.equal(lockedPublic.spoilerLock.hasMarkingScheme, true);
		}
		assert.equal(lockedPublic.nextAttemptProvenance, "blind_solo");
		assert.equal("spoilerVault" in lockedPublic, false);
		assert.equal("referenceSolution" in lockedPublic, false);
		assert.equal("markingScheme" in lockedPublic, false);
		const serializedLocked = JSON.stringify(lockedPublic);
		assert.equal(serializedLocked.includes(secretSolution), false);
		assert.equal(serializedLocked.includes(secretRubric), false);

		assert.throws(() => getRevealedSpoiler(task), /locked/i);

		const unlocked = unlockTaskSpoiler(task, T1);
		assert.equal(task.solutionViewedAt, null, "unlockTaskSpoiler must not mutate input");
		assert.equal(unlocked.solutionViewedAt, T1);

		const unlockedAgain = unlockTaskSpoiler(unlocked, T3);
		assert.equal(unlockedAgain.solutionViewedAt, T1, "unlock timestamp must be permanent and idempotent");

		const updatedAfterUnlock = updateTaskRecord(unlocked, {
			title: "Functional Equation Rigidity (Edited)",
			updatedAt: T2,
		});
		assert.equal(updatedAfterUnlock.solutionViewedAt, T1, "updateTaskRecord must preserve solutionViewedAt");

		const unlockedPublic = toPublicTaskView(updatedAfterUnlock, []);
		assert.equal(unlockedPublic.spoilerLock.state, "unlocked");
		assert.equal(unlockedPublic.nextAttemptProvenance, "re_attempt_after_solution");
		assert.equal(JSON.stringify(unlockedPublic).includes(secretSolution), false);

		const revealed = getRevealedSpoiler(updatedAfterUnlock);
		assert.equal(revealed.referenceSolution, secretSolution);
		assert.equal(revealed.markingScheme, secretRubric);
		assert.equal(revealed.solutionViewedAt, T1);

		const ungroundedTask = createTaskRecord({
			id: "task-no-vault",
			trackId: "IMO",
			tier: "T3",
			title: "No Vault Task",
			statement: "Prove the inequality.",
			sourceKind: "curated_external",
			originFormat: "manual",
			soloMinutes: 60,
			createdAt: T0,
		});
		assert.equal(toPublicTaskView(ungroundedTask, []).spoilerLock.state, "none");
		assert.throws(() => unlockTaskSpoiler(ungroundedTask, T1), /no stored reference solution/i);
		assert.throws(() => getRevealedSpoiler(ungroundedTask), /no stored reference solution/i);
	});

	test("forces re_attempt_after_solution after unlock and derives all five canonical TaskStatus values", () => {
		assert.deepEqual(Object.keys(TASK_STATUS_LABELS).sort(), [
			"blind_solo_solved",
			"in_progress",
			"needs_re_attempt",
			"solved_with_hints",
			"untried",
		]);

		const task = createTaskRecord({
			id: "task-status-1",
			trackId: "IMO",
			tier: "T3",
			title: "Cyclic Quadrilateral Lemma",
			statement: "Prove that the four points are concyclic.",
			sourceKind: "curated_external",
			originFormat: "manual",
			soloMinutes: 60,
			spoilerVault: { referenceSolution: "Angle chase via power of a point." },
			createdAt: T0,
		});

		assert.equal(deriveTaskStatus(task, []), "untried");

		const a1 = createAttemptRecord(task, { id: "att-1", createdAt: T0 });
		assert.equal(a1.provenance, "blind_solo");
		assert.equal(deriveTaskStatus(task, [a1]), "in_progress");

		const a1Partial = completeAttemptRecord(task, a1, {
			outcome: "partial",
			hintsUsed: 0,
			notes: "Found angle relation but missed converse.",
			completedAt: T1,
		});
		assert.equal(a1Partial.provenance, "blind_solo");
		assert.equal(deriveTaskStatus(task, [a1Partial]), "needs_re_attempt");

		const a2 = createAttemptRecord(task, { id: "att-2", createdAt: T1 });
		const a2WithHints = completeAttemptRecord(task, a2, {
			outcome: "solved",
			hintsUsed: 2,
			completedAt: T2,
		});
		assert.equal(deriveTaskStatus(task, [a1Partial, a2WithHints]), "solved_with_hints");

		const a3 = createAttemptRecord(task, { id: "att-3", createdAt: T2 });
		const a3BlindSolo = completeAttemptRecord(task, a3, {
			outcome: "solved",
			hintsUsed: 0,
			completedAt: T2,
		});
		assert.equal(deriveTaskStatus(task, [a1Partial, a2WithHints, a3BlindSolo]), "blind_solo_solved");

		const unlockedAfterSolve = unlockTaskSpoiler(task, T3);
		assert.equal(deriveTaskStatus(unlockedAfterSolve, [a3BlindSolo]), "blind_solo_solved");

		const unlockedAtExactSolve = unlockTaskSpoiler(task, T2);
		assert.equal(deriveTaskStatus(unlockedAtExactSolve, [a3BlindSolo]), "blind_solo_solved");
		assert.equal(deriveTaskStatus(unlockedAtExactSolve, [a2WithHints]), "solved_with_hints");

		const unlockedBeforeHints = unlockTaskSpoiler(task, T1);
		assert.equal(deriveTaskStatus(unlockedBeforeHints, [a2WithHints]), "needs_re_attempt");

		const a4PostUnlock = createAttemptRecord(unlockedAfterSolve, { id: "att-4", createdAt: T3 });
		assert.equal(a4PostUnlock.provenance, "re_attempt_after_solution");
		assert.equal(deriveTaskStatus(unlockedAfterSolve, [a3BlindSolo, a4PostUnlock]), "in_progress");

		const freshTask = createTaskRecord({
			id: "task-mid-unlock",
			trackId: "IMO",
			tier: "T3",
			title: "Mid-Attempt Unlock",
			statement: "Solve the equation.",
			sourceKind: "curated_external",
			originFormat: "manual",
			soloMinutes: 60,
			spoilerVault: { referenceSolution: "Substitute x = 0." },
			createdAt: T0,
		});
		const midAttempt = createAttemptRecord(freshTask, { id: "att-mid", createdAt: T0 });
		assert.equal(midAttempt.provenance, "blind_solo");
		const unlockedMid = unlockTaskSpoiler(freshTask, T1);
		const completedAfterMidUnlock = completeAttemptRecord(unlockedMid, midAttempt, {
			outcome: "solved",
			hintsUsed: 0,
			completedAt: T2,
		});
		assert.equal(completedAfterMidUnlock.provenance, "re_attempt_after_solution");
		assert.equal(deriveTaskStatus(unlockedMid, [completedAfterMidUnlock]), "needs_re_attempt");

		const view = toPublicTaskView(unlockedMid, [completedAfterMidUnlock]);
		assert.equal(view.status, "needs_re_attempt");
		assert.equal(view.attemptCount, 1);
		assert.equal(view.blindSoloAttemptCount, 0);
		assert.equal(view.reAttemptCount, 1);

		assert.throws(
			() =>
				completeAttemptRecord(unlockedMid, completedAfterMidUnlock, {
					outcome: "solved",
					completedAt: T3,
				}),
			/already completed/i,
		);
	});
});

describe("task bank filtering and disk validators", () => {
	test("filters by Track, Tier, syllabus subtree, provenance, status, and case-insensitive search without matching spoilers", () => {
		const syllabi = createSeedSyllabi();

		const imoPolyTask = createTaskRecord({
			id: "t-imo-poly",
			trackId: "IMO",
			tier: "T3",
			title: "Symmetric Root Product",
			statement: "Prove the polynomial identity for all monic quadratics.",
			syllabusNodeIds: ["imo-alg-poly"],
			sourceKind: "curated_external",
			originFormat: "manual",
			sourceCitation: "USAMO 2021 P1",
			soloMinutes: 60,
			spoilerVault: { referenceSolution: "HIDDEN_SPOILER_KEYWORD_OMEGA" },
			createdAt: T0,
			syllabi,
		});

		const iphoWaveTask = createTaskRecord({
			id: "t-ipho-wave",
			trackId: "IPhO",
			tier: "T4",
			title: "Fabry-Perot Etalon",
			statement: "Analyze the optical cavity transmission.",
			subparts: [
				{ id: "p-a1", label: "A.1", prompt: "Derive finesse for high reflectivity mirrors." },
			],
			syllabusNodeIds: ["ipho-modern-peak"],
			sourceKind: "curated_external",
			originFormat: "pdf",
			soloMinutes: 150,
			createdAt: T0,
			syllabi,
		});

		const aiWarmupTask = createTaskRecord({
			id: "t-iaio-ai",
			trackId: "IAIO",
			tier: "T1",
			title: "SVD Rank-1 Approximation",
			statement: "Compute the Frobenius error of truncating singular values.",
			syllabusNodeIds: ["iaio-math-la"],
			sourceKind: "ai_generated",
			originFormat: "ai_generated",
			soloMinutes: 20,
			createdAt: T0,
			syllabi,
		});

		const solvedAttempt = completeAttemptRecord(
			imoPolyTask,
			createAttemptRecord(imoPolyTask, { id: "att-sol", createdAt: T0 }),
			{ outcome: "solved", hintsUsed: 0, completedAt: T1 },
		);

		const views = [
			toPublicTaskView(imoPolyTask, [solvedAttempt]),
			toPublicTaskView(iphoWaveTask, []),
			toPublicTaskView(aiWarmupTask, []),
		];

		assert.deepEqual(
			filterPublicTasks(views, { trackId: "IMO" }, syllabi).map((t) => t.id),
			["t-imo-poly"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { tier: "T4" }, syllabi).map((t) => t.id),
			["t-ipho-wave"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { provenance: "ungrounded" }, syllabi).map((t) => t.id),
			["t-ipho-wave"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { provenance: "ai_generated" }, syllabi).map((t) => t.id),
			["t-iaio-ai"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { status: "blind_solo_solved" }, syllabi).map((t) => t.id),
			["t-imo-poly"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { syllabusNodeId: "imo-alg" }, syllabi).map((t) => t.id),
			["t-imo-poly"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { query: "finesse" }, syllabi).map((t) => t.id),
			["t-ipho-wave"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { query: "usamo 2021" }, syllabi).map((t) => t.id),
			["t-imo-poly"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { query: "vieta's formulas" }, syllabi).map((t) => t.id),
			["t-imo-poly"],
		);
		assert.deepEqual(
			filterPublicTasks(views, { query: "HIDDEN_SPOILER_KEYWORD_OMEGA" }, syllabi),
			[],
		);
	});

	test("validates stored task lists and attempt lists strictly at disk boundary", () => {
		const validTask = createTaskRecord({
			id: "task-valid",
			trackId: "IMO",
			tier: "T3",
			title: "Valid Task",
			statement: "Prove n^2 + 1 is not divisible by 3.",
			sourceKind: "curated_external",
			originFormat: "manual",
			soloMinutes: 60,
			createdAt: T0,
		});
		const validAttempt = createAttemptRecord(validTask, { id: "att-valid", createdAt: T0 });

		assert.equal(isValidStoredTaskList([validTask]), true);
		assert.equal(isValidStoredTaskList([validTask, validTask]), false);

		const tamperedTierTask: StoredTaskRecord = {
			...validTask,
			sourceKind: "ai_generated",
			provenance: "ai_generated",
		};
		assert.equal(isValidStoredTaskRecord(tamperedTierTask), false);

		const tamperedProvenanceTask: StoredTaskRecord = {
			...validTask,
			provenance: "official",
		};
		assert.equal(isValidStoredTaskRecord(tamperedProvenanceTask), false);

		assert.equal(isValidAttemptList([validAttempt]), true);
		assert.equal(isValidAttemptList([validAttempt, validAttempt]), false);

		const badAttempt: AttemptRecord = {
			...validAttempt,
			status: "completed",
			outcome: "in_progress",
			completedAt: null,
		};
		assert.equal(isValidAttemptList([badAttempt]), false);
	});
});
