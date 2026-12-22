import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { computeGraphCoverageByTrack } from "./coverage.ts";
import {
	TIER_DEFINITIONS,
	TIER_IDS,
	TRACK_IDS,
	TRACK_PROFILES,
	addSyllabusNode,
	annotateSyllabusNode,
	formatNodeSoloMinutesError,
	formatTierSoloBudgetError,
	isPlainObject,
	isTierId,
	isTrackId,
	isValidNodeSoloMinutes,
	isValidSettings,
	isValidSoloMinutesForTier,
	renameSyllabusNode,
	reorderSyllabusNode,
	type OlympiadSettings,
	type SyllabiByTrack,
	type TierId,
	type TrackId,
} from "./domain.ts";
import { toPublicParserDraftView } from "./parser-worker.ts";
import type {
	AddNodeOutput,
	StateMutationOutput,
	StudioChangedNotification,
	StudioState,
} from "./protocol.ts";
import { createOlympiadStores, type LoadedOlympiadStores } from "./storage.ts";
import { toPublicTaskView } from "./tasks.ts";

function requireInputObject(
	input: unknown,
	allowedKeys: readonly string[],
	operation: string,
): Record<string, unknown> {
	if (!isPlainObject(input)) {
		throw new Error(`Invalid input for "${operation}": expected an object.`);
	}
	const allowed = new Set(allowedKeys);
	for (const key of Object.keys(input)) {
		if (!allowed.has(key)) {
			throw new Error(`Invalid input for "${operation}": unexpected field "${key}".`);
		}
	}
	return input;
}

function requireExpectedRevision(record: Record<string, unknown>, operation: string): number {
	const value = record.expectedRevision;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(`Invalid input for "${operation}": expectedRevision must be a non-negative integer.`);
	}
	return value;
}

function requireTrackId(value: unknown, operation: string): TrackId {
	if (!isTrackId(value)) {
		throw new Error(
			`Invalid input for "${operation}": trackId must be one of ${TRACK_IDS.join(", ")}.`,
		);
	}
	return value;
}

function requireTierId(value: unknown, operation: string): TierId {
	if (!isTierId(value)) {
		throw new Error(
			`Invalid input for "${operation}": tier must be one of ${TIER_IDS.join(", ")}.`,
		);
	}
	return value;
}

function requireNodeId(value: unknown, operation: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`Invalid input for "${operation}": nodeId must be a non-empty string.`);
	}
	return value;
}

function parseOptionalKeywords(value: unknown, operation: string): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
		throw new Error(`Invalid input for "${operation}": keywords must be an array of strings.`);
	}
	return value;
}

export function activate(ctx: PluginBackendContext): () => void {
	const stores = createOlympiadStores(ctx.dataDirectory);
	try {
		stores.seedMissingStoresSafely();
	} catch {
		// Surface store integrity or path errors on RPC read/write without crashing activation.
	}

	let disposed = false;

	function assertActive(): void {
		if (disposed || ctx.signal.aborted) {
			throw new Error("Olympiad Studio backend is not active.");
		}
	}

	function emitChanged(notification: StudioChangedNotification): void {
		if (!disposed && !ctx.signal.aborted) {
			ctx.events.emit("changed", notification);
		}
	}

	function buildState(): StudioState {
		assertActive();
		const { settings, syllabus, tasks, attempts, drafts, recoveryNotices } = stores.loadAll();
		const graph = ctx.learning.graph();
		const coverage = computeGraphCoverageByTrack(syllabus.value, graph);
		return {
			tracks: TRACK_IDS.map((id) => TRACK_PROFILES[id]),
			tiers: TIER_IDS.map((id) => TIER_DEFINITIONS[id]),
			settings: settings.value,
			syllabi: syllabus.value,
			coverage,
			tasks: tasks.value.map((task) => toPublicTaskView(task, attempts.value)),
			attempts: attempts.value,
			drafts: drafts.value.map((draft) => toPublicParserDraftView(draft)),
			ledgers: {
				tasksCount: tasks.value.length,
				attemptsCount: attempts.value.length,
			},
			revisions: {
				syllabus: syllabus.revision,
				settings: settings.revision,
				tasks: tasks.revision,
				attempts: attempts.revision,
				drafts: drafts.revision,
			},
			recoveryNotices,
		};
	}

	function persistSyllabusMutation(
		trackId: TrackId,
		expectedRevision: number,
		transform: (current: LoadedOlympiadStores) => SyllabiByTrack,
	): StudioState {
		const current = stores.loadAll();
		const next = transform(current);
		stores.syllabus.write(expectedRevision, next);
		emitChanged({ kind: "syllabus", trackId });
		return buildState();
	}

	const unregisters: Array<() => void> = [];

	unregisters.push(
		ctx.handle("get-state", (input): StudioState => {
			assertActive();
			if (input !== undefined && input !== null) {
				requireInputObject(input, [], "get-state");
			}
			return buildState();
		}),
	);

	unregisters.push(
		ctx.handle("add-node", (input): AddNodeOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "parentId", "title", "tier", "soloMinutes", "notes", "keywords", "expectedRevision"],
				"add-node",
			);
			const trackId = requireTrackId(record.trackId, "add-node");
			if (!Object.hasOwn(record, "parentId")) {
				throw new Error('Invalid input for "add-node": parentId must be null or a node ID.');
			}
			const rawParentId = record.parentId;
			let parentId: string | null;
			if (rawParentId === null) {
				parentId = null;
			} else if (typeof rawParentId === "string" && rawParentId.trim().length > 0) {
				parentId = rawParentId;
			} else {
				throw new Error('Invalid input for "add-node": parentId must be null or a non-empty string.');
			}
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "add-node": title must be a string.');
			}
			const title = record.title;
			const tier = requireTierId(record.tier, "add-node");
			const soloMinutesInput = record.soloMinutes;
			if (soloMinutesInput !== undefined && !isValidNodeSoloMinutes(soloMinutesInput)) {
				throw new Error(`Invalid input for "add-node": ${formatNodeSoloMinutesError()}`);
			}
			const notes = record.notes;
			if (notes !== undefined && typeof notes !== "string") {
				throw new Error('Invalid input for "add-node": notes must be a string.');
			}
			const keywords = parseOptionalKeywords(record.keywords, "add-node");
			const expectedRevision = requireExpectedRevision(record, "add-node");

			const nodeId = `node_${randomUUID()}`;
			const state = persistSyllabusMutation(trackId, expectedRevision, (current) => {
				const soloMinutes = soloMinutesInput ?? current.settings.value.tierSoloMinutes[tier];
				return addSyllabusNode(current.syllabus.value, {
					trackId,
					parentId,
					id: nodeId,
					title,
					tier,
					soloMinutes,
					...(notes !== undefined ? { notes } : {}),
					...(keywords !== undefined ? { keywords } : {}),
				});
			});
			return { state, nodeId };
		}),
	);

	unregisters.push(
		ctx.handle("rename-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "title", "expectedRevision"],
				"rename-node",
			);
			const trackId = requireTrackId(record.trackId, "rename-node");
			const nodeId = requireNodeId(record.nodeId, "rename-node");
			if (typeof record.title !== "string") {
				throw new Error('Invalid input for "rename-node": title must be a string.');
			}
			const title = record.title;
			const expectedRevision = requireExpectedRevision(record, "rename-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				renameSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					title,
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("reorder-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "direction", "expectedRevision"],
				"reorder-node",
			);
			const trackId = requireTrackId(record.trackId, "reorder-node");
			const nodeId = requireNodeId(record.nodeId, "reorder-node");
			const direction = record.direction;
			if (direction !== -1 && direction !== 1) {
				throw new Error('Invalid input for "reorder-node": direction must be -1 or 1.');
			}
			const expectedRevision = requireExpectedRevision(record, "reorder-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				reorderSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					direction,
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("annotate-node", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["trackId", "nodeId", "notes", "tier", "soloMinutes", "keywords", "expectedRevision"],
				"annotate-node",
			);
			const trackId = requireTrackId(record.trackId, "annotate-node");
			const nodeId = requireNodeId(record.nodeId, "annotate-node");
			if (typeof record.notes !== "string") {
				throw new Error('Invalid input for "annotate-node": notes must be a string.');
			}
			const notes = record.notes;
			const tier = record.tier !== undefined ? requireTierId(record.tier, "annotate-node") : undefined;
			const soloMinutes = record.soloMinutes;
			if (soloMinutes !== undefined && !isValidNodeSoloMinutes(soloMinutes)) {
				throw new Error(`Invalid input for "annotate-node": ${formatNodeSoloMinutesError()}`);
			}
			const keywords = parseOptionalKeywords(record.keywords, "annotate-node");
			const expectedRevision = requireExpectedRevision(record, "annotate-node");

			const state = persistSyllabusMutation(trackId, expectedRevision, (current) =>
				annotateSyllabusNode(current.syllabus.value, {
					trackId,
					nodeId,
					notes,
					...(tier !== undefined ? { tier } : {}),
					...(soloMinutes !== undefined ? { soloMinutes } : {}),
					...(keywords !== undefined ? { keywords } : {}),
				}),
			);
			return { state };
		}),
	);

	unregisters.push(
		ctx.handle("save-settings", (input): StateMutationOutput => {
			assertActive();
			const record = requireInputObject(
				input,
				["defaultTrack", "tierSoloMinutes", "expectedRevision"],
				"save-settings",
			);
			const expectedRevision = requireExpectedRevision(record, "save-settings");

			let defaultTrack: TrackId | undefined;
			if (record.defaultTrack !== undefined) {
				if (!isTrackId(record.defaultTrack)) {
					throw new Error(
						`Invalid default Track "${String(record.defaultTrack)}". Expected one of: ${TRACK_IDS.join(", ")}.`,
					);
				}
				defaultTrack = record.defaultTrack;
			}

			const budgetPatch: Partial<Record<TierId, number>> = {};
			let hasBudgetUpdate = false;
			if (record.tierSoloMinutes !== undefined) {
				if (!isPlainObject(record.tierSoloMinutes)) {
					throw new Error('Invalid input for "save-settings": tierSoloMinutes must be an object.');
				}
				for (const [key, rawValue] of Object.entries(record.tierSoloMinutes)) {
					if (!isTierId(key)) {
						throw new Error(
							`Invalid Tier "${key}" in tierSoloMinutes. Expected one of: ${TIER_IDS.join(", ")}.`,
						);
					}
					if (rawValue === undefined) continue;
					if (!isValidSoloMinutesForTier(key, rawValue)) {
						throw new Error(formatTierSoloBudgetError(key));
					}
					budgetPatch[key] = rawValue;
					hasBudgetUpdate = true;
				}
			}

			if (defaultTrack === undefined && !hasBudgetUpdate) {
				throw new Error('Invalid input for "save-settings": provide defaultTrack or tierSoloMinutes.');
			}

			const current = stores.loadAll();
			const nextSettings: OlympiadSettings = {
				defaultTrack: defaultTrack ?? current.settings.value.defaultTrack,
				tierSoloMinutes: {
					...current.settings.value.tierSoloMinutes,
					...budgetPatch,
				},
			};
			if (!isValidSettings(nextSettings)) {
				throw new Error("Updated Olympiad Studio settings failed validation.");
			}

			stores.settings.write(expectedRevision, nextSettings);
			emitChanged({ kind: "settings" });
			return { state: buildState() };
		}),
	);

	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		for (const unregister of unregisters.splice(0).reverse()) {
			unregister();
		}
	};

	ctx.cleanup(dispose);
	return dispose;
}
