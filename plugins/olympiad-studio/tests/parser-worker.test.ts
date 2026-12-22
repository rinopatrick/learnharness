import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";
import {
	PARSER_DRAFT_STATUSES,
	PARSER_RESULT_SCHEMA,
	PARSER_WORKER_ID,
	buildParserWorkerInput,
	buildParserWorkerPrompt,
	computeParserRequestHash,
	createParserWorkerDefinition,
	isValidStoredParserDraftList,
	isValidStoredParserDraftRecord,
	normalizeParsedProposal,
	toPublicParserDraftView,
	validateParserResult,
	type StoredParserDraftRecord,
} from "../src/parser-worker.ts";
import { createSeedSyllabi } from "../src/seed-syllabus.ts";

const require = createRequire(import.meta.url);
const { Compile } = require("typebox/compile") as {
	Compile(schema: unknown): { Check(value: unknown): boolean };
};

const T0 = "2026-12-22T10:00:00.000Z";
const TINY_PNG_DATA_URI = "data:image/png;base64,iVBORw0KGgo=";

function assertNoUnionCombinators(node: unknown): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) assertNoUnionCombinators(item);
		return;
	}
	const record = node as Record<string, unknown>;
	assert.equal("anyOf" in record, false, "PARSER_RESULT_SCHEMA must not use anyOf");
	assert.equal("oneOf" in record, false, "PARSER_RESULT_SCHEMA must not use oneOf");
	for (const value of Object.values(record)) {
		assertNoUnionCombinators(value);
	}
}

describe("parser worker schema, prompt, and result validation", () => {
	test("compiles PARSER_RESULT_SCHEMA with TypeBox and rejects unexpected properties or invalid enum values", () => {
		assert.equal(PARSER_WORKER_ID, "olympiad-task-parser-v1");
		assert.deepEqual(PARSER_DRAFT_STATUSES, [
			"queued",
			"running",
			"ready",
			"failed",
			"cancelled",
			"interrupted",
			"committed",
			"discarded",
		]);
		assert.equal(PARSER_RESULT_SCHEMA.additionalProperties, false);
		assert.equal(PARSER_RESULT_SCHEMA.properties.subparts.items.additionalProperties, false);
		assertNoUnionCombinators(PARSER_RESULT_SCHEMA);

		const validator = Compile(PARSER_RESULT_SCHEMA);
		const validPayload = {
			title: "Conducting Sphere in External Field",
			statement: "A grounded conducting sphere of radius R sits near a point charge q.",
			suggestedTrackId: "IPhO",
			suggestedTier: "T4",
			syllabusNodeIds: ["ipho-em-img"],
			subparts: [
				{
					id: "part-a1",
					label: "A.1",
					prompt: "Locate the image charge and determine its magnitude.",
					maxPoints: 4,
				},
			],
			suggestedSourceCitation: "IPhO 2022 T2",
			warnings: ["Diagram 1 referenced in PDF text was not embedded."],
		};
		assert.equal(validator.Check(validPayload), true);

		assert.equal(validator.Check({ ...validPayload, extraField: 123 }), false);
		assert.equal(validator.Check({ ...validPayload, suggestedTrackId: "IChO" }), false);
		assert.equal(validator.Check({ ...validPayload, suggestedTier: "T9" }), false);
		assert.equal(
			validator.Check({
				...validPayload,
				subparts: [{ id: "part-a1", label: "A.1", prompt: "Test", maxPoints: 0 }],
			}),
			false,
		);
	});

	test("builds deterministic spoiler-free prompts and worker inputs with syllabus catalog IDs", () => {
		const syllabi = createSeedSyllabi();
		const workerInput = buildParserWorkerInput({
			draftId: "draft-1",
			preferredTrackId: "IPhO",
			sourceKind: "curated_external",
			originFormat: "pdf",
			importedFileName: "ipho-2023-p1.pdf",
			preferredTier: "T4",
			syllabi,
			rawStatementMarkdown: "Part A.1: Derive the oscillation period.\nPart A.2: Estimate damping.",
		});

		assert.equal("spoilerVault" in workerInput, false);
		assert.equal("diagrams" in workerInput, false);

		const prompt1 = buildParserWorkerPrompt(workerInput);
		const prompt2 = buildParserWorkerPrompt(workerInput);
		assert.equal(prompt1, prompt2, "prompt generation must be deterministic");
		assert.match(prompt1, /ipho-mech-nonin/);
		assert.match(prompt1, /A\.1, A\.2/);
		assert.match(prompt1, /Do NOT write solutions/i);
		assert.match(prompt1, /ipho-2023-p1\.pdf/);
	});

	test("validates proposals against real syllabus node IDs and split provenance rules", () => {
		const syllabi = createSeedSyllabi();
		const definition = createParserWorkerDefinition();
		assert.equal(definition.id, PARSER_WORKER_ID);

		const curatedInput = buildParserWorkerInput({
			draftId: "draft-curated",
			preferredTrackId: "IPhO",
			sourceKind: "curated_external",
			originFormat: "pdf",
			syllabi,
			rawStatementMarkdown: "A.1 Find the electric field. A.2 Find the stored energy.",
		});

		const validResult = {
			title: "  Cylindrical Capacitor  ",
			statement: "  Consider two coaxial conducting cylinders of length L.  ",
			suggestedTrackId: "IPhO",
			suggestedTier: "T3",
			syllabusNodeIds: ["ipho-em-stat"],
			subparts: [
				{ id: "part-a1", label: " A.1 ", prompt: " Find the electric field. ", maxPoints: 3 },
				{ id: "part-a2", label: "A.2", prompt: "Find the stored energy.", maxPoints: 5 },
			],
			suggestedSourceCitation: "  National Physics Olympiad 2023  ",
			warnings: ["  Check units on L.  "],
		};

		validateParserResult(validResult, { input: curatedInput });
		const normalized = normalizeParsedProposal(validResult, curatedInput);
		assert.equal(normalized.title, "Cylindrical Capacitor");
		assert.equal(normalized.subparts[0]?.label, "A.1");
		assert.equal(normalized.suggestedSourceCitation, "National Physics Olympiad 2023");
		assert.deepEqual(normalized.warnings, ["Check units on L."]);

		assert.throws(
			() =>
				validateParserResult(
					{ ...validResult, syllabusNodeIds: ["invented-node-id"] },
					{ input: curatedInput },
				),
			/invented-node-id/,
		);

		assert.throws(
			() =>
				validateParserResult(
					{ ...validResult, syllabusNodeIds: ["imo-alg-poly"] },
					{ input: curatedInput },
				),
			/IPhO/,
		);

		const textbookInput = buildParserWorkerInput({
			draftId: "draft-textbook",
			preferredTrackId: "IMO",
			sourceKind: "general_textbook",
			originFormat: "markdown",
			syllabi,
			rawStatementMarkdown: "Prove AM-GM for three positive reals.",
		});

		assert.throws(
			() =>
				validateParserResult(
					{
						...validResult,
						suggestedTrackId: "IMO",
						suggestedTier: "T3",
						syllabusNodeIds: ["imo-alg-ineq"],
					},
					{ input: textbookInput },
				),
			/T3.*general_textbook|not allowed/i,
		);

		validateParserResult(
			{
				...validResult,
				suggestedTrackId: "IMO",
				suggestedTier: "T2",
				syllabusNodeIds: ["imo-alg-ineq"],
			},
			{ input: textbookInput },
		);
	});

	test("computes deterministic request hashes, projects spoiler-free PublicParserDraftView, and validates stored drafts", () => {
		const hashA = computeParserRequestHash({
			preferredTrackId: "IMO",
			sourceKind: "curated_external",
			originFormat: "markdown",
			rawStatementMarkdown: "Find all primes p.",
			model: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "low" },
		});
		const hashA2 = computeParserRequestHash({
			preferredTrackId: "IMO",
			sourceKind: "curated_external",
			originFormat: "markdown",
			rawStatementMarkdown: "Find all primes p.",
			model: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "low" },
		});
		const hashB = computeParserRequestHash({
			preferredTrackId: "IMO",
			sourceKind: "curated_external",
			originFormat: "markdown",
			rawStatementMarkdown: "Find all primes p > 2.",
			model: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "low" },
		});

		assert.match(hashA, /^[a-f0-9]{64}$/);
		assert.equal(hashA, hashA2);
		assert.notEqual(hashA, hashB);

		const secretSolution = "DRAFT_SECRET_SOLUTION_777";
		const secretMarking = "DRAFT_SECRET_MARKING_888";

		const storedDraft: StoredParserDraftRecord = {
			id: "draft-1",
			targetTaskId: "task-preallocated-1",
			requestId: "req-1",
			requestHash: hashA,
			workerTaskId: "worker-task-1",
			status: "ready",
			preferredTrackId: "IMO",
			sourceKind: "curated_external",
			originFormat: "markdown",
			rawStatementMarkdown: "Find all primes p.",
			diagrams: [
				{
					id: "d-1",
					src: TINY_PNG_DATA_URI,
					mimeType: "image/png",
					caption: "Figure",
				},
			],
			spoilerVault: {
				referenceSolution: secretSolution,
				markingScheme: secretMarking,
			},
			proposal: {
				title: "Prime Characterization",
				statement: "Find all primes p.",
				suggestedTrackId: "IMO",
				suggestedTier: "T3",
				syllabusNodeIds: ["imo-nt-mod"],
				subparts: [],
				warnings: [],
			},
			createdAt: T0,
			updatedAt: T0,
		};

		assert.equal(isValidStoredParserDraftRecord(storedDraft), true);
		assert.equal(isValidStoredParserDraftList([storedDraft]), true);

		const publicDraft = toPublicParserDraftView(storedDraft);
		assert.equal(publicDraft.hasReferenceSolution, true);
		assert.equal(publicDraft.hasMarkingScheme, true);
		assert.equal(publicDraft.provenancePreview, "official");
		assert.equal("spoilerVault" in publicDraft, false);
		assert.equal("requestHash" in publicDraft, false);
		const serialized = JSON.stringify(publicDraft);
		assert.equal(serialized.includes(secretSolution), false);
		assert.equal(serialized.includes(secretMarking), false);

		const ungroundedDraft: StoredParserDraftRecord = {
			...storedDraft,
			id: "draft-2",
			targetTaskId: "task-preallocated-2",
			spoilerVault: undefined,
		};
		delete ungroundedDraft.spoilerVault;
		assert.equal(toPublicParserDraftView(ungroundedDraft).provenancePreview, "ungrounded");

		const aiDraft: StoredParserDraftRecord = {
			...ungroundedDraft,
			id: "draft-3",
			targetTaskId: "task-preallocated-3",
			sourceKind: "ai_generated",
			originFormat: "ai_generated",
			proposal: {
				...storedDraft.proposal!,
				suggestedTier: "T2",
			},
		};
		assert.equal(toPublicParserDraftView(aiDraft).provenancePreview, "ai_generated");

		assert.equal(
			isValidStoredParserDraftList([storedDraft, { ...storedDraft, id: "draft-dup-target" }]),
			false,
			"duplicate targetTaskId across drafts must be rejected",
		);
		assert.equal(
			isValidStoredParserDraftRecord({ ...storedDraft, requestHash: "not-a-sha256" }),
			false,
		);
		assert.equal(
			isValidStoredParserDraftRecord({
				...storedDraft,
				sourceKind: "general_textbook",
				proposal: { ...storedDraft.proposal!, suggestedTier: "T4" },
			}),
			false,
		);
	});

	test("computeParserRequestHash reflects diagrams, workspaceLinks, sourceCitation, and spoilerVault digest without embedding raw spoiler text", () => {
		const baseInput = {
			preferredTrackId: "IOI" as const,
			sourceKind: "curated_external" as const,
			originFormat: "markdown" as const,
			rawStatementMarkdown: "Minimize ferry cost.",
			model: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "low" as const },
		};
		const baseHash = computeParserRequestHash(baseInput);
		assert.equal(
			computeParserRequestHash({ ...baseInput, diagrams: [], workspaceLinks: {} }),
			baseHash,
		);

		const withDiagram = computeParserRequestHash({
			...baseInput,
			diagrams: [
				{
					id: "d-1",
					src: TINY_PNG_DATA_URI,
					mimeType: "image/png",
					caption: "Figure 1",
				},
			],
		});
		const withDifferentCaption = computeParserRequestHash({
			...baseInput,
			diagrams: [
				{
					id: "d-1",
					src: TINY_PNG_DATA_URI,
					mimeType: "image/png",
					caption: "Figure 2",
				},
			],
		});
		const withWorkspace = computeParserRequestHash({
			...baseInput,
			workspaceLinks: { ioiTestdataPath: "/work/ioi/nile/testdata" },
		});
		const withCitation = computeParserRequestHash({
			...baseInput,
			sourceCitation: "IOI 2024 Day 1",
		});
		const secretA = "SPOILER_SECRET_ALPHA_HASH_TEST";
		const secretB = "SPOILER_SECRET_BETA_HASH_TEST";
		const withSpoilerA = computeParserRequestHash({
			...baseInput,
			spoilerVault: { referenceSolution: secretA },
		});
		const withSpoilerB = computeParserRequestHash({
			...baseInput,
			spoilerVault: { referenceSolution: secretB },
		});
		const withMarkingScheme = computeParserRequestHash({
			...baseInput,
			spoilerVault: { referenceSolution: secretA, markingScheme: "Subtask 1: 20 pts" },
		});

		assert.notEqual(withDiagram, baseHash);
		assert.notEqual(withDifferentCaption, withDiagram);
		assert.notEqual(withWorkspace, baseHash);
		assert.notEqual(withCitation, baseHash);
		assert.notEqual(withSpoilerA, baseHash);
		assert.notEqual(withSpoilerB, withSpoilerA);
		assert.notEqual(withMarkingScheme, withSpoilerA);
		assert.equal(withSpoilerA.includes(secretA), false);
		assert.equal(withSpoilerB.includes(secretB), false);
		assert.match(withSpoilerA, /^[a-f0-9]{64}$/);
	});
});
