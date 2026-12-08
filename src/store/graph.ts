/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.LEDGER_FILES (contracts.ts "v1 emission").
 *   nodes.jsonl     GraphNode        — one line per node write: the FIRST
 *                                      line for an id defines it; a later
 *                                      line with a REPEATED id is a
 *                                      link-append (session phrasings join
 *                                      aliases, provenance unions); reads
 *                                      merge by id (core/graph.ts getGraph)
 *   chains.jsonl    GraphChain       — one line per chain ASSERTION (a second
 *                                      session asserting the same
 *                                      (premises, conclusion) appends
 *                                      another line; readers merge)
 *   sessions.jsonl  SessionCheckpoint— emission checkpoints (foldedAt)
 *   coverage.jsonl  CoverageEntry    — per-message extraction coverage
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived in core/graph.ts on
 * every read and never persisted. A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus config.SOURCES_FILE (sources.json): the imported-notes bookkeeping
 * (NOT a ledger) — one JSON map, src-id → NotesSource, read-modify-write
 * like a chat file. The format-agnostic front door (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. data/graph/* is exclusively this
 * adapter's. Reads are strict against the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import fs from "node:fs";
import * as path from "node:path";
import { LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE } from "../../config.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import {
	clearStorageIncident,
	CorruptStoreError,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	removeBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";
import type {
	GraphChain,
	GraphNode,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	CoverageEntry,
	SessionCheckpoint,
} from "../core/contracts.ts";
import type { GraphStore } from "../core/ports.ts";

interface CachedLedger<T> {
	mtimeMs: number;
	size: number;
	ino: number;
	records: T[];
	corruptCount: number;
}

interface CachedPositions {
	mtimeMs: number;
	size: number;
	ino: number;
	positions: Record<string, Position>;
}

interface CachedSources {
	mtimeMs: number;
	size: number;
	ino: number;
	map: Record<string, NotesSource>;
}

interface GraphCacheState {
	ledgers: Map<string, CachedLedger<unknown>>;
	positions: CachedPositions | null;
	sources: CachedSources | null;
	graphWriteGen: number;
	positionsWriteGen: number;
	sourcesWriteGen: number;
}

interface GlobalWithGraphCache {
	__lhGraphStoreCaches?: Map<string, GraphCacheState>;
}

function cacheState(): GraphCacheState {
	const g = globalThis as typeof globalThis & GlobalWithGraphCache;
	const caches = (g.__lhGraphStoreCaches ??= new Map());
	const key = path.dirname(LEDGER_FILES.nodes);
	let state = caches.get(key);
	if (!state) {
		state = {
			ledgers: new Map(),
			positions: null,
			sources: null,
			graphWriteGen: 0,
			positionsWriteGen: 0,
			sourcesWriteGen: 0,
		};
		caches.set(key, state);
	}
	return state;
}

function statToken(file: string): string {
	try {
		const s = fs.statSync(/* turbopackIgnore: true */ file);
		return `${s.mtimeMs}:${s.size}:${s.ino}`;
	} catch {
		return "missing";
	}
}

const clonePoint = (pt: ProvenancePoint): ProvenancePoint => ({ chatId: pt.chatId, messageId: pt.messageId });
const cloneNode = (node: GraphNode): GraphNode => ({
	...node,
	aliases: [...node.aliases],
	provenance: node.provenance.map(clonePoint),
});
const cloneChain = (chain: GraphChain): GraphChain => ({
	...chain,
	premises: [...chain.premises],
	provenance: chain.provenance.map(clonePoint),
});
const cloneCheckpoint = (cp: SessionCheckpoint): SessionCheckpoint => ({ ...cp });
const cloneCoverage = (entry: CoverageEntry): CoverageEntry => ({ ...entry });

function cloneExtractionRun(run: ExtractionRunUsage): ExtractionRunUsage {
	const stages = run.stages
		? {
				extractor: {
					model: run.stages.extractor.model,
					steps: run.stages.extractor.steps.map((s) => ({ ...s })),
				},
				auditor: {
					model: run.stages.auditor.model,
					steps: run.stages.auditor.steps.map((s) => ({ ...s })),
				},
			}
		: run.stages;
	return {
		...run,
		...(run.stats ? { stats: { ...run.stats } } : {}),
		stages,
	};
}

function cloneNotesSource(source: NotesSource): NotesSource {
	return {
		...source,
		...(source.extractions ? { extractions: source.extractions.map(cloneExtractionRun) } : {}),
	};
}

function cloneSourceMap(map: Record<string, NotesSource>): Record<string, NotesSource> {
	const out: Record<string, NotesSource> = {};
	for (const [id, source] of Object.entries(map)) {
		out[id] = cloneNotesSource(source);
	}
	return out;
}

function clonePositionMap(map: Record<string, Position>): Record<string, Position> {
	const out: Record<string, Position> = {};
	for (const [id, value] of Object.entries(map)) {
		if (isPosition(value)) out[id] = { x: value.x, y: value.y };
	}
	return out;
}

// ─── JSONL primitives ────────────────────────────────────────────────────────

function appendLine<T>(file: string, record: T): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
	const cache = cacheState();
	cache.ledgers.delete(file);
	if (file === LEDGER_FILES.nodes || file === LEDGER_FILES.chains) {
		cache.graphWriteGen++;
	}
}

function readRawLines(file: string): { records: unknown[]; corruptCount: number; ok: boolean } {
	let raw: string;
	const fileName = path.basename(file);
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			clearStorageIncident("graph-ledger", fileName, ["corrupt_lines", "unreadable"]);
			return { records: [], corruptCount: 0, ok: false }; // no ledger yet — nothing has ever been emitted
		}
		recordStorageIncident({
			store: "graph-ledger",
			fileName,
			kind: "unreadable",
			message: `Could not read ${fileName}.`,
		});
		console.error(`[graph-store] could not read ${fileName}:`, error);
		return { records: [], corruptCount: 0, ok: false };
	}
	const out: unknown[] = [];
	let corruptCount = 0;
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch {
			// Corrupt line: skip rather than fail the whole read — a torn
			// append must never take the home graph down with it.
			corruptCount++;
		}
	}
	if (corruptCount > 0) {
		console.warn(`[graph-store] ${fileName}: skipped ${corruptCount} corrupt line${corruptCount === 1 ? "" : "s"}`);
		recordStorageIncident({
			store: "graph-ledger",
			fileName,
			kind: "corrupt_lines",
			corruptLineCount: corruptCount,
			message: `${fileName} skipped ${corruptCount} corrupt line${corruptCount === 1 ? "" : "s"}.`,
		});
	} else {
		clearStorageIncident("graph-ledger", fileName, ["corrupt_lines", "unreadable"]);
	}
	return { records: out, corruptCount, ok: true };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValid<T>(file: string, isValid: (v: unknown) => v is T, cloneItem: (item: T) => T): T[] {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	const cache = cacheState();
	const fileName = path.basename(file);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ file);
	} catch (error) {
		cache.ledgers.delete(file);
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			clearStorageIncident("graph-ledger", fileName, ["corrupt_lines", "unreadable"]);
			return [];
		}
		recordStorageIncident({
			store: "graph-ledger",
			fileName,
			kind: "unreadable",
			message: `Could not read ${fileName}.`,
		});
		console.error(`[graph-store] could not read ${fileName}:`, error);
		return [];
	}

	const cached = cache.ledgers.get(file);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.ino === stat.ino) {
		if (cached.corruptCount > 0) {
			recordStorageIncident({
				store: "graph-ledger",
				fileName,
				kind: "corrupt_lines",
				corruptLineCount: cached.corruptCount,
				message: `${fileName} skipped ${cached.corruptCount} corrupt line${cached.corruptCount === 1 ? "" : "s"}.`,
			});
		} else {
			clearStorageIncident("graph-ledger", fileName, ["corrupt_lines", "unreadable"]);
		}
		return (cached.records as T[]).map(cloneItem);
	}

	const parsed = readRawLines(file);
	if (!parsed.ok) {
		cache.ledgers.delete(file);
		return [];
	}
	const records = parsed.records.filter(isValid);
	try {
		const postStat = fs.statSync(/* turbopackIgnore: true */ file);
		cache.ledgers.set(file, {
			mtimeMs: postStat.mtimeMs,
			size: postStat.size,
			ino: postStat.ino,
			records,
			corruptCount: parsed.corruptCount,
		});
	} catch {
		cache.ledgers.delete(file);
	}
	return records.map(cloneItem);
}

/** Provenance points are (chatId, messageId) pairs — message-granular. */
const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
	isRecord(v) && isString(v.chatId) && isString(v.messageId);


const isGraphNode = (v: unknown): v is GraphNode =>
	isRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

/** A chain line: premises ≥ 1 (a chain IS an argument — bare propositions
 *  ride the node ledger alone), every member a string, conclusion a string.
 *  Endpoint EXISTENCE is the derivation's concern (it drops dangling
 *  chains); the store only shapes. */
const isGraphChain = (v: unknown): v is GraphChain =>
	isRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

// ─── the port implementation ────────────────────────────────────────────────

export const graphStore: GraphStore = {
	appendNode(node: GraphNode): void {
		appendLine(LEDGER_FILES.nodes, node);
	},
	/** Raw node lines in append order. A node id may appear on more than
	 *  one line (a later session's LINK-append: phrasings + provenance); the
	 *  derivation (core/graph.ts getGraph) merges lines by id. */
	readNodes(): GraphNode[] {
		return readValid(LEDGER_FILES.nodes, isGraphNode, cloneNode);
	},

	/** Append one chain ASSERTION; readers merge lines by (premises,
	 *  conclusion). */
	appendChain(assertion: GraphChain): void {
		appendLine(LEDGER_FILES.chains, assertion);
	},
	readChains(): GraphChain[] {
		return readValid(LEDGER_FILES.chains, isGraphChain, cloneChain);
	},

	appendCheckpoint(checkpoint: SessionCheckpoint): void {
		appendLine(LEDGER_FILES.sessions, checkpoint);
	},
	readCheckpoints(): SessionCheckpoint[] {
		return readValid(LEDGER_FILES.sessions, isCheckpoint, cloneCheckpoint);
	},

	appendCoverage(entry: CoverageEntry): void {
		appendLine(LEDGER_FILES.coverage, entry);
	},
	readCoverage(): CoverageEntry[] {
		return readValid(LEDGER_FILES.coverage, isCoverageEntry, cloneCoverage);
	},

	// ── imported-notes bookkeeping (config.SOURCES_FILE — a JSON map) ──

	/** Upsert: keeps the existing record's usage log when re-importing. */
	upsertSource(source: NotesSource): void {
		const all = readSourceMap(true);
		const prev = all[source.id];
		all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
		writeSourceMap(all);
	},
	readSources(): NotesSource[] {
		return Object.values(readSourceMap(false));
	},
	deleteSources(ids: ReadonlySet<string>): number {
		if (ids.size === 0) return 0;
		const all = readSourceMap(true);
		let removed = 0;
		for (const id of ids) if (Object.hasOwn(all, id)) { delete all[id]; removed++; }
		if (removed === 0) return 0;
		writeFileAtomicSync(SOURCES_FILE, JSON.stringify(all, null, "\t"));
		removeBackupSync(SOURCES_FILE);
		removeLeftoverTemps(SOURCES_FILE); // crash leftovers would still hold the deleted sources
		clearStorageIncident("sources", path.basename(SOURCES_FILE), ["quarantined", "unreadable"]);
		const cache = cacheState();
		cache.sourcesWriteGen++;
		try {
			const stat = fs.statSync(/* turbopackIgnore: true */ SOURCES_FILE);
			cache.sources = { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, map: cloneSourceMap(all) };
		} catch {
			cache.sources = null;
		}
		return removed;
	},
	/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
		const all = readSourceMap(true);
		const source = all[id];
		if (!source) return; // no such source — nothing to bill against
		source.extractions = source.extractions?.some((r) => r.startedAt === entry.startedAt)
			? source.extractions
			: [...(source.extractions ?? []), entry];
		writeSourceMap(all);
	},

	// ── the layout ledger (config.POSITIONS_FILE — a JSON map) ──
	readPositions(): Record<string, Position> {
		return readPositionMap();
	},
	writePositions(positions: Record<string, Position>): void {
		writePositionMap(positions);
	},

	/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
	 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
	 *  leave the original ledger and orphan .tmp-* files, never torn
	 *  ledger). Empty arrays write an empty file — a purged ledger reads
	 *  as "nothing yet", same as never-emitted. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void {
		const files = {
			nodes: LEDGER_FILES.nodes,
			chains: LEDGER_FILES.chains,
			coverage: LEDGER_FILES.coverage,
			checkpoints: LEDGER_FILES.sessions,
		} as const;
		const cache = cacheState();
		for (const [key, records] of Object.entries(next) as [keyof typeof files, unknown[] | undefined][]) {
			if (records === undefined) continue;
			const file = files[key];
			fs.mkdirSync(path.dirname(file), { recursive: true });
			// JSONL: one record per line, trailing newline — the reader
			// must see exactly what appendLine would have written.
			const body = records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
			writeFileAtomicSync(file, body);
			removeLeftoverTemps(file); // crash leftovers would still hold the purged records
			cache.ledgers.delete(file);
			if (key === "nodes" || key === "chains") {
				cache.graphWriteGen++;
			}
		}
	},

	graphRevision(): string | null {
		// Do not memoize spread wrappers that override node/chain readers with fakes.
		if (this !== graphStore && (this.readNodes !== graphStore.readNodes || this.readChains !== graphStore.readChains)) {
			return null;
		}
		assertGraphFormat();
		const cache = cacheState();
		return `${cache.graphWriteGen}|${statToken(LEDGER_FILES.nodes)}|${statToken(LEDGER_FILES.chains)}`;
	},
};

/** Internal revision token covering every input read by graphSnapshot(). */
export function graphSnapshotRevision(): string {
	assertGraphFormat();
	const cache = cacheState();
	return `${cache.graphWriteGen}|${cache.sourcesWriteGen}|${cache.positionsWriteGen}|${statToken(LEDGER_FILES.nodes)}|${statToken(LEDGER_FILES.chains)}|${statToken(SOURCES_FILE)}|${statToken(POSITIONS_FILE)}`;
}

/** positions.json — { positions, updatedAt }. Read-modify-write, NOT
 *  append-only: the settle is a full-graph computation, so it replaces the
 *  whole map. The updatedAt stamp exists for future live-physics conflict
 *  handling (a browser commit must be able to detect "the graph changed
 *  underneath me"); reads just return the map. */
function readPositionMap(): Record<string, Position> {
	const cache = cacheState();
	let stat: fs.Stats;
	try {
		stat = fs.statSync(/* turbopackIgnore: true */ POSITIONS_FILE);
	} catch {
		cache.positions = null;
		return {}; // no ledger yet — nothing has ever settled
	}
	if (
		cache.positions &&
		cache.positions.mtimeMs === stat.mtimeMs &&
		cache.positions.size === stat.size &&
		cache.positions.ino === stat.ino
	) {
		return clonePositionMap(cache.positions.positions);
	}
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ POSITIONS_FILE, "utf-8");
	} catch {
		cache.positions = null;
		return {}; // no ledger yet — nothing has ever settled
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed) || !isRecord(parsed.positions)) {
			cache.positions = null;
			return {};
		}
		const out: Record<string, Position> = {};
		for (const [id, value] of Object.entries(parsed.positions)) {
			if (isPosition(value)) out[id] = { x: value.x, y: value.y };
		}
		try {
			const postStat = fs.statSync(/* turbopackIgnore: true */ POSITIONS_FILE);
			cache.positions = {
				mtimeMs: postStat.mtimeMs,
				size: postStat.size,
				ino: postStat.ino,
				positions: clonePositionMap(out),
			};
		} catch {
			cache.positions = null;
		}
		return out;
	} catch {
		cache.positions = null;
		return {};
	}
}

function writePositionMap(positions: Record<string, Position>): void {
	fs.mkdirSync(path.dirname(POSITIONS_FILE), { recursive: true });
	writeFileAtomicSync(POSITIONS_FILE, JSON.stringify({ positions, updatedAt: new Date().toISOString() }, null, "\t"));
	const cache = cacheState();
	cache.positionsWriteGen++;
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ POSITIONS_FILE);
		cache.positions = {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			ino: stat.ino,
			positions: clonePositionMap(positions),
		};
	} catch {
		cache.positions = null;
	}
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

function parseSourceMapObject(parsed: unknown): { valid: true; value: Record<string, NotesSource> } | { valid: false } {
	if (!isRecord(parsed) || Array.isArray(parsed)) return { valid: false };
	const out: Record<string, NotesSource> = {};
	for (const [id, value] of Object.entries(parsed)) {
		if (isNotesSource(value)) out[id] = value;
	}
	return { valid: true, value: out };
}

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMap(strictWrite = false): Record<string, NotesSource> {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	const cache = cacheState();
	const fileName = path.basename(SOURCES_FILE);
	if (!strictWrite) {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(/* turbopackIgnore: true */ SOURCES_FILE);
		} catch (error) {
			cache.sources = null;
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			recordStorageIncident({
				store: "sources",
				fileName,
				kind: "unreadable",
				message: `Could not read ${fileName}.`,
			});
			return {};
		}
		if (
			cache.sources &&
			cache.sources.mtimeMs === stat.mtimeMs &&
			cache.sources.size === stat.size &&
			cache.sources.ino === stat.ino
		) {
			clearStorageIncident("sources", fileName, ["quarantined", "unreadable"]);
			return cloneSourceMap(cache.sources.map);
		}
	}

	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ SOURCES_FILE, "utf-8");
	} catch (error) {
		cache.sources = null;
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		recordStorageIncident({
			store: "sources",
			fileName,
			kind: "unreadable",
			message: `Could not read ${fileName}.`,
		});
		if (strictWrite) {
			throw new CorruptStoreError("sources", fileName, `${fileName} is unreadable; refusing to overwrite.`);
		}
		return {};
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		const checked = parseSourceMapObject(parsed);
		if (checked.valid) {
			clearStorageIncident("sources", fileName, ["quarantined", "unreadable"]);
			try {
				const postStat = fs.statSync(/* turbopackIgnore: true */ SOURCES_FILE);
				cache.sources = {
					mtimeMs: postStat.mtimeMs,
					size: postStat.size,
					ino: postStat.ino,
					map: cloneSourceMap(checked.value),
				};
			} catch {
				cache.sources = null;
			}
			return checked.value;
		}
	} catch {
		// Fall through to backup recovery / quarantine.
	}
	const recovery = recoverJsonFromBackupSync(SOURCES_FILE, raw, parseSourceMapObject, {
		store: "sources",
		allowInPlaceFallback: true,
	});
	if (recovery.recovered) {
		try {
			const postStat = fs.statSync(/* turbopackIgnore: true */ SOURCES_FILE);
			cache.sources = {
				mtimeMs: postStat.mtimeMs,
				size: postStat.size,
				ino: postStat.ino,
				map: cloneSourceMap(recovery.value),
			};
		} catch {
			cache.sources = null;
		}
		return recovery.value;
	}
	cache.sources = null;
	if (strictWrite) {
		throw new CorruptStoreError(
			"sources",
			fileName,
			`${fileName} is corrupt and has no valid backup; refusing to overwrite.`,
			recovery.quarantineFile,
		);
	}
	return {};
}

function writeSourceMap(map: Record<string, NotesSource>): void {
	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeRollingBackupSync(SOURCES_FILE, { validate: (parsed) => parseSourceMapObject(parsed).valid });
	writeFileAtomicSync(SOURCES_FILE, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
	clearStorageIncident("sources", path.basename(SOURCES_FILE), ["quarantined", "unreadable"]);
	const cache = cacheState();
	cache.sourcesWriteGen++;
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ SOURCES_FILE);
		cache.sources = {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			ino: stat.ino,
			map: cloneSourceMap(map),
		};
	} catch {
		cache.sources = null;
	}
}

// ─── one-way purges at adapter load: dead ledgers are exactly the confusion
// the cleanup removes (owner doctrine — nothing reads them, nothing writes
// them, a stale file lying around is a lie). ────────────────────────────────
{
	const graphDir = path.dirname(LEDGER_FILES.nodes);
	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		// Runtime user records are not assets for instrumentation's build trace.
		const file = path.join(/* turbopackIgnore: true */ graphDir, legacy);
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ file)) {
				fs.rmSync(file);
				console.info(`[graph-store] purged legacy ledger: ${file}`);
			}
		} catch (err) {
			console.warn(`[graph-store] could not purge legacy ledger ${file}:`, err);
		}
	}
}

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);
