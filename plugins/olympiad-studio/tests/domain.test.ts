import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	OLYMPIAD_MODEL_ROLES,
	THINKING_LEVELS,
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	addSyllabusNode,
	annotateSyllabusNode,
	collectSyllabusNodeIds,
	defaultModelOverrides,
	defaultSettings,
	findSyllabusNode,
	flattenSyllabusNodes,
	formatNodeSoloMinutesError,
	formatSoloMinutes,
	formatTierSoloBudgetError,
	isPlainObject,
	isReservedAttemptRecord,
	isReservedTaskRecord,
	isTierId,
	isTrackId,
	isValidModelOverridePin,
	isValidModelOverrides,
	isValidNodeSoloMinutes,
	isValidSettings,
	isValidSoloMinutesForTier,
	isValidSyllabiByTrack,
	isValidSyllabusNodeList,
	normalizeModelOverrides,
	renameSyllabusNode,
	reorderSyllabusNode,
	type SyllabusNode,
	type TierId,
} from "../src/domain.ts";
import { createSeedSyllabi } from "../src/seed-syllabus.ts";

function flattenNodes(nodes: readonly SyllabusNode[]): SyllabusNode[] {
	const result: SyllabusNode[] = [];
	for (const node of nodes) {
		result.push(node);
		result.push(...flattenNodes(node.children));
	}
	return result;
}

describe("domain registries and seed syllabus", () => {
	test("defines all four canonical Tracks and five Tiers with calibrated solo budgets", () => {
		assert.deepEqual(TRACK_IDS, ["IMO", "IPhO", "IOI", "IAIO"]);
		assert.deepEqual(TIER_IDS, ["T1", "T2", "T3", "T4", "T5"]);

		for (const trackId of TRACK_IDS) {
			const profile = TRACK_PROFILES[trackId];
			assert.equal(profile.id, trackId);
			assert.ok(profile.name.length > 0, `${trackId} profile must have a name`);
			assert.ok(profile.discipline.length > 0, `${trackId} profile must have a discipline`);
			assert.ok(profile.description.length > 0, `${trackId} profile must have a description`);
			assert.ok(profile.workspaceMedia.length > 0, `${trackId} profile must list workspace media`);
			assert.ok(profile.rubricProfile.length > 0, `${trackId} profile must describe its rubric`);
		}

		assert.equal(TIER_DEFINITIONS.T1.minSoloMinutes, 10);
		assert.equal(TIER_DEFINITIONS.T1.maxSoloMinutes, 25);
		assert.equal(TIER_DEFINITIONS.T1.defaultSoloMinutes, 20);
		assert.equal(TIER_DEFINITIONS.T1.stepMinutes, 5);
		assert.equal(TIER_DEFINITIONS.T2.minSoloMinutes, 25);
		assert.equal(TIER_DEFINITIONS.T2.maxSoloMinutes, 45);
		assert.equal(TIER_DEFINITIONS.T2.defaultSoloMinutes, 35);
		assert.equal(TIER_DEFINITIONS.T2.stepMinutes, 5);
		assert.equal(TIER_DEFINITIONS.T3.minSoloMinutes, 45);
		assert.equal(TIER_DEFINITIONS.T3.maxSoloMinutes, 90);
		assert.equal(TIER_DEFINITIONS.T3.defaultSoloMinutes, 60);
		assert.equal(TIER_DEFINITIONS.T3.stepMinutes, 5);
		assert.equal(TIER_DEFINITIONS.T4.minSoloMinutes, 120);
		assert.equal(TIER_DEFINITIONS.T4.maxSoloMinutes, 180);
		assert.equal(TIER_DEFINITIONS.T4.defaultSoloMinutes, 150);
		assert.equal(TIER_DEFINITIONS.T4.stepMinutes, 15);
		assert.equal(TIER_DEFINITIONS.T5.minSoloMinutes, 180);
		assert.equal(TIER_DEFINITIONS.T5.maxSoloMinutes, 270);
		assert.equal(TIER_DEFINITIONS.T5.defaultSoloMinutes, 240);
		assert.equal(TIER_DEFINITIONS.T5.stepMinutes, 15);
		assert.match(TIER_DEFINITIONS.T5.summary, /tasks/i);
		assert.doesNotMatch(TIER_DEFINITIONS.T5.summary, /problems/i);

		assert.equal(isPlainObject({}), true);
		assert.equal(isPlainObject(null), false);
		assert.equal(isPlainObject([]), false);
		assert.match(formatTierSoloBudgetError("T1"), /T1.*10.*25/);
		assert.match(formatNodeSoloMinutesError(), /5.*600/);

		const settings = defaultSettings();
		assert.equal(settings.defaultTrack, "IMO");
		assert.equal(settings.localVerifier?.enabled, false);
		assert.equal(settings.localVerifier?.approvalMode, "confirm");
		assert.equal(settings.localVerifier?.pythonExecutable, "python");
		assert.equal(settings.localVerifier?.gppExecutable, "g++");
		assert.equal(settings.localVerifier?.timeoutMs, 30_000);
		assert.equal(settings.localVerifier?.stdoutCapBytes, 65_536);
		assert.equal(settings.localVerifier?.stderrCapBytes, 65_536);
		assert.equal(isValidSettings(settings), true);
		assert.equal(
			isValidSettings({
				defaultTrack: "IMO",
				tierSoloMinutes: settings.tierSoloMinutes,
			}),
			true,
		);
		for (const tier of TIER_IDS) {
			assert.equal(settings.tierSoloMinutes[tier], TIER_DEFINITIONS[tier].defaultSoloMinutes);
		}
	});

	test("seeds four editable Track syllabus trees spanning T1 through T5 with tier-calibrated budgets", () => {
		const syllabi = createSeedSyllabi();
		assert.equal(isValidSyllabiByTrack(syllabi), true);

		for (const trackId of TRACK_IDS) {
			const branches = syllabi[trackId];
			assert.equal(branches.length, 4, `${trackId} should seed 4 top-level domain branches`);
			const allNodes = flattenNodes(branches);
			const seenTiers = new Set<TierId>();
			for (const node of allNodes) {
				seenTiers.add(node.tier);
				assert.equal(node.seed, true, `${node.id} should be marked as a seed node`);
				const def = TIER_DEFINITIONS[node.tier];
				assert.ok(
					node.soloMinutes >= def.minSoloMinutes && node.soloMinutes <= def.maxSoloMinutes,
					`${node.id} soloMinutes (${node.soloMinutes}) must fall within ${node.tier} bounds (${def.minSoloMinutes}-${def.maxSoloMinutes})`,
				);
				assert.ok(node.keywords.length > 0, `${node.id} should define domain keywords`);
				for (const kw of node.keywords) {
					assert.equal(kw, kw.toLowerCase(), `${node.id} keyword "${kw}" should be lowercase`);
				}
			}
			assert.deepEqual([...seenTiers].sort(), ["T1", "T2", "T3", "T4", "T5"], `${trackId} must cover all 5 tiers`);
		}

		const customBudgets: Record<TierId, number> = { T1: 15, T2: 30, T3: 75, T4: 135, T5: 210 };
		const customSeed = createSeedSyllabi(customBudgets);
		for (const node of flattenNodes(customSeed.IMO)) {
			assert.equal(node.soloMinutes, customBudgets[node.tier]);
		}

		const first = createSeedSyllabi();
		const second = createSeedSyllabi();
		first.IMO[0]!.title = "Mutated Copy";
		assert.notEqual(second.IMO[0]!.title, "Mutated Copy", "createSeedSyllabi must return fresh clones");
	});
});

describe("pure syllabus tree mutations", () => {
	test("adds root and nested nodes immutably and rejects invalid additions", () => {
		const initial = createSeedSyllabi();
		const initialCount = initial.IMO.length;

		const withRoot = addSyllabusNode(initial, {
			trackId: "IMO",
			parentId: null,
			id: "imo-custom-root",
			title: "  Generating Functions  ",
			tier: "T3",
			soloMinutes: 60,
			notes: "Focus on ordinary and exponential series.",
			keywords: ["generating function", "formal power series"],
		});

		assert.equal(initial.IMO.length, initialCount, "input syllabi must not be mutated");
		assert.equal(withRoot.IMO.length, initialCount + 1);
		const addedRoot = findSyllabusNode(withRoot.IMO, "imo-custom-root");
		assert.ok(addedRoot);
		assert.equal(addedRoot.title, "Generating Functions");
		assert.equal(addedRoot.seed, false);
		assert.deepEqual(addedRoot.keywords, ["generating function", "formal power series"]);

		const withChild = addSyllabusNode(withRoot, {
			trackId: "IMO",
			parentId: "imo-custom-root",
			id: "imo-custom-child",
			title: "Catalan Recurrences",
			tier: "T2",
			soloMinutes: 35,
		});
		assert.equal(withRoot.IMO.at(-1)!.children.length, 0, "intermediate tree must remain immutable");
		assert.equal(findSyllabusNode(withChild.IMO, "imo-custom-root")?.children.length, 1);
		assert.equal(findSyllabusNode(withChild.IMO, "imo-custom-child")?.title, "Catalan Recurrences");

		assert.throws(
			() =>
				addSyllabusNode(withChild, {
					trackId: "IMO",
					parentId: null,
					id: "imo-custom-child",
					title: "Duplicate ID",
					tier: "T1",
					soloMinutes: 20,
				}),
			/duplicate|already exists/i,
		);
		assert.throws(
			() =>
				addSyllabusNode(withChild, {
					trackId: "IMO",
					parentId: "does-not-exist",
					id: "imo-orphan",
					title: "Orphan",
					tier: "T1",
					soloMinutes: 20,
				}),
			/parent/i,
		);
		assert.throws(
			() =>
				addSyllabusNode(withChild, {
					trackId: "IMO",
					parentId: null,
					id: "imo-blank",
					title: "   ",
					tier: "T1",
					soloMinutes: 20,
				}),
			/title/i,
		);
		assert.throws(
			() =>
				addSyllabusNode(withChild, {
					trackId: "IMO",
					parentId: null,
					id: "imo-bad-mins",
					title: "Too Short",
					tier: "T1",
					soloMinutes: 3,
				}),
			/soloMinutes|solo minutes/i,
		);
	});

	test("renames, reorders, and annotates nodes immutably with boundary guards", () => {
		const initial = createSeedSyllabi();
		const branch0 = initial.IPhO[0]!;
		const branch1 = initial.IPhO[1]!;
		const child0 = branch0.children[0]!;
		const child1 = branch0.children[1]!;

		const renamed = renameSyllabusNode(initial, {
			trackId: "IPhO",
			nodeId: child0.id,
			title: "  Newtonian Kinematics & Conservation  ",
		});
		assert.equal(initial.IPhO[0]!.children[0]!.title, child0.title);
		assert.equal(findSyllabusNode(renamed.IPhO, child0.id)?.title, "Newtonian Kinematics & Conservation");

		assert.throws(
			() => renameSyllabusNode(initial, { trackId: "IPhO", nodeId: child0.id, title: "   " }),
			/title/i,
		);
		assert.throws(
			() => renameSyllabusNode(initial, { trackId: "IPhO", nodeId: child0.id, title: "x".repeat(121) }),
			/title/i,
		);
		assert.throws(
			() => renameSyllabusNode(initial, { trackId: "IPhO", nodeId: "missing", title: "Valid" }),
			/not found/i,
		);

		const movedRootDown = reorderSyllabusNode(initial, {
			trackId: "IPhO",
			nodeId: branch0.id,
			direction: 1,
		});
		assert.equal(initial.IPhO[0]!.id, branch0.id, "input tree order must remain unchanged");
		assert.equal(movedRootDown.IPhO[0]!.id, branch1.id);
		assert.equal(movedRootDown.IPhO[1]!.id, branch0.id);

		const movedChildUp = reorderSyllabusNode(initial, {
			trackId: "IPhO",
			nodeId: child1.id,
			direction: -1,
		});
		assert.equal(movedChildUp.IPhO[0]!.children[0]!.id, child1.id);
		assert.equal(movedChildUp.IPhO[0]!.children[1]!.id, child0.id);

		assert.throws(
			() => reorderSyllabusNode(initial, { trackId: "IPhO", nodeId: branch0.id, direction: -1 }),
			/bounds|first|reorder/i,
		);
		assert.throws(
			() =>
				reorderSyllabusNode(initial, {
					trackId: "IPhO",
					nodeId: initial.IPhO.at(-1)!.id,
					direction: 1,
				}),
			/bounds|last|reorder/i,
		);

		const annotated = annotateSyllabusNode(initial, {
			trackId: "IPhO",
			nodeId: child0.id,
			notes: "Revisit center-of-mass frame derivations.",
			tier: "T2",
			soloMinutes: 40,
			keywords: ["center of mass", "impulse"],
		});
		assert.equal(initial.IPhO[0]!.children[0]!.notes, child0.notes);
		const updated = findSyllabusNode(annotated.IPhO, child0.id);
		assert.ok(updated);
		assert.equal(updated.notes, "Revisit center-of-mass frame derivations.");
		assert.equal(updated.tier, "T2");
		assert.equal(updated.soloMinutes, 40);
		assert.deepEqual(updated.keywords, ["center of mass", "impulse"]);

		assert.throws(
			() =>
				annotateSyllabusNode(initial, {
					trackId: "IPhO",
					nodeId: child0.id,
					notes: "a".repeat(4001),
				}),
			/notes/i,
		);
	});

	test("formats solo minute durations readably", () => {
		assert.equal(formatSoloMinutes(20), "20 min");
		assert.equal(formatSoloMinutes(45), "45 min");
		assert.equal(formatSoloMinutes(60), "1 hr");
		assert.equal(formatSoloMinutes(150), "2.5 hr");
		assert.equal(formatSoloMinutes(135), "2 hr 15 min");
		assert.equal(formatSoloMinutes(240), "4 hr");
	});
});

describe("boundary validators", () => {
	test("validates track IDs, tier IDs, solo minutes, settings, syllabus trees, and reserved ledger records", () => {
		assert.equal(isTrackId("IMO"), true);
		assert.equal(isTrackId("IAIO"), true);
		assert.equal(isTrackId("IChO"), false);
		assert.equal(isTierId("T1"), true);
		assert.equal(isTierId("T5"), true);
		assert.equal(isTierId("T6"), false);

		assert.equal(isValidSoloMinutesForTier("T1", 10), true);
		assert.equal(isValidSoloMinutesForTier("T1", 25), true);
		assert.equal(isValidSoloMinutesForTier("T1", 26), false);
		assert.equal(isValidSoloMinutesForTier("T1", 15.5), false);
		assert.equal(isValidSoloMinutesForTier("T5", 270), true);
		assert.equal(isValidSoloMinutesForTier("T5", 179), false);

		assert.equal(isValidNodeSoloMinutes(5), true);
		assert.equal(isValidNodeSoloMinutes(600), true);
		assert.equal(isValidNodeSoloMinutes(4), false);
		assert.equal(isValidNodeSoloMinutes(601), false);
		assert.equal(isValidNodeSoloMinutes(30.5), false);

		const badSettings = defaultSettings();
		badSettings.tierSoloMinutes.T4 = 60;
		assert.equal(isValidSettings(badSettings), false);
		assert.equal(isValidSettings({ ...defaultSettings(), defaultTrack: "UNKNOWN" }), false);

		const makeNode = (id: string, children: SyllabusNode[] = []): SyllabusNode => ({
			id,
			title: "Valid Topic",
			tier: "T1",
			soloMinutes: 20,
			notes: "",
			keywords: ["valid topic"],
			seed: false,
			children,
		});

		assert.equal(isValidSyllabusNodeList([makeNode("a"), makeNode("b")]), true);
		assert.equal(
			isValidSyllabusNodeList([makeNode("a", [makeNode("dup")]), makeNode("b", [makeNode("dup")])]),
			false,
			"duplicate IDs across branches must be rejected",
		);

		let deep: SyllabusNode = makeNode("d9");
		for (let i = 8; i >= 1; i--) {
			deep = makeNode(`d${i}`, [deep]);
		}
		assert.equal(isValidSyllabusNodeList([deep]), false, "trees deeper than 8 levels must be rejected");

		const validDepth8 = deep.children[0]!;
		assert.equal(isValidSyllabusNodeList([validDepth8]), true, "depth 8 tree should be accepted");

		const badTitle = makeNode("t");
		badTitle.title = " ".repeat(5);
		assert.equal(isValidSyllabusNodeList([badTitle]), false);

		const tooLongTitle = makeNode("t2");
		tooLongTitle.title = "a".repeat(121);
		assert.equal(isValidSyllabusNodeList([tooLongTitle]), false);

		const badNotes = makeNode("n");
		badNotes.notes = "x".repeat(4001);
		assert.equal(isValidSyllabusNodeList([badNotes]), false);

		const badKeywords = makeNode("k");
		badKeywords.keywords = ["   "];
		assert.equal(isValidSyllabusNodeList([badKeywords]), false);

		const incompleteSyllabi = { IMO: [], IPhO: [], IOI: [] };
		assert.equal(isValidSyllabiByTrack(incompleteSyllabi), false);

		const extraTrackSyllabi = { ...createSeedSyllabi(), EXTRA: [] };
		assert.equal(isValidSyllabiByTrack(extraTrackSyllabi), false);

		assert.equal(
			isReservedTaskRecord({
				id: "task-1",
				trackId: "IMO",
				tier: "T3",
				title: "Sample Task",
				createdAt: "2026-12-22T00:00:00.000Z",
				futureField: { source: "archive" },
			}),
			true,
		);
		assert.equal(
			isReservedTaskRecord({
				id: "task-1",
				trackId: "BAD",
				tier: "T3",
				title: "Sample Task",
				createdAt: "2026-12-22T00:00:00.000Z",
			}),
			false,
		);

		assert.equal(
			isReservedAttemptRecord({
				id: "att-1",
				taskId: "task-1",
				trackId: "IPhO",
				createdAt: "2026-12-22T00:00:00.000Z",
				activeSeconds: 900,
			}),
			true,
		);
		assert.equal(
			isReservedAttemptRecord({
				id: "",
				taskId: "task-1",
				trackId: "IPhO",
				createdAt: "2026-12-22T00:00:00.000Z",
			}),
			false,
		);
	});

	test("validates model override pins, legacy settings compatibility, and syllabus tree helpers", () => {
		assert.deepEqual(OLYMPIAD_MODEL_ROLES, ["coach", "parser", "vision"]);
		assert.deepEqual(THINKING_LEVELS, ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
		assert.deepEqual(defaultModelOverrides(), { coach: null, parser: null, vision: null });

		assert.equal(isValidModelOverridePin({ provider: "openai", id: "gpt-5-mini" }), true);
		assert.equal(
			isValidModelOverridePin({ provider: "anthropic", id: "claude-opus-4-6", thinkingLevel: "high" }),
			true,
		);
		assert.equal(isValidModelOverridePin({ provider: " openai ", id: "gpt-5-mini" }), false);
		assert.equal(
			isValidModelOverridePin({ provider: "openai", id: "gpt-5-mini", thinkingLevel: "ultra" }),
			false,
		);
		assert.equal(
			isValidModelOverridePin({ provider: "openai", id: "gpt-5-mini", extra: true }),
			false,
		);

		assert.equal(isValidModelOverrides(defaultModelOverrides()), true);
		assert.equal(isValidModelOverrides({ coach: null, parser: null }), false);

		const normalized = normalizeModelOverrides({
			parser: { provider: " openai ", id: " gpt-5-mini ", thinkingLevel: "low" },
		});
		assert.deepEqual(normalized, {
			coach: null,
			parser: { provider: "openai", id: "gpt-5-mini", thinkingLevel: "low" },
			vision: null,
		});

		const legacySettings = {
			defaultTrack: "IMO",
			tierSoloMinutes: defaultSettings().tierSoloMinutes,
		};
		assert.equal(isValidSettings(legacySettings), true);
		assert.equal(isValidSettings({ ...legacySettings, modelOverrides: normalized }), true);
		assert.equal(isValidSettings({ ...legacySettings, modelOverrides: { coach: "bad" } }), false);

		const syllabi = createSeedSyllabi();
		const imoIds = collectSyllabusNodeIds(syllabi.IMO);
		const imoFlat = flattenSyllabusNodes(syllabi.IMO);
		assert.equal(imoIds.size, imoFlat.length);
		assert.equal(imoIds.has("imo-alg"), true);
		assert.equal(imoIds.has("imo-alg-poly"), true);
		assert.equal(imoFlat[0]?.id, "imo-alg");
		assert.equal(imoFlat[1]?.id, "imo-alg-poly");
	});
});
