/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TurnUsage } from "../core/contracts.ts";
import { CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import {
	clearStorageIncident,
	CorruptStoreError,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	removeBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";

const SAFE_CHAT_ID_RE = /^[A-Za-z0-9_-]+$/;

interface CachedChatEntry {
	file: string;
	mtimeMs: number;
	size: number;
	ino: number;
	summary: ChatSummary;
	title: string;
	/** null = negative hit (chat has no extraction runs). */
	extractions: ExtractionRunUsage[] | null;
}

interface ChatCacheState {
	byName: Map<string, CachedChatEntry>;
	indexLoaded: boolean;
	dirMtimeMs: number | null;
	indexDirty: boolean;
	version: number;
	sortedSummaries: ChatSummary[];
	chatsWithExtractions: Array<{ title: string; extractions: ExtractionRunUsage[] }>;
}

interface GlobalWithChatCache {
	__lhChatStoreCaches?: Map<string, ChatCacheState>;
}

function cacheState(): ChatCacheState {
	const g = globalThis as typeof globalThis & GlobalWithChatCache;
	const caches = (g.__lhChatStoreCaches ??= new Map());
	let state = caches.get(PATHS.chats);
	if (!state) {
		state = {
			byName: new Map(),
			indexLoaded: false,
			dirMtimeMs: null,
			indexDirty: true,
			version: 0,
			sortedSummaries: [],
			chatsWithExtractions: [],
		};
		caches.set(PATHS.chats, state);
	}
	return state;
}

function dirMtimeOf(dir: string): number | null {
	try {
		return fs.statSync(/* turbopackIgnore: true */ dir).mtimeMs;
	} catch {
		return null;
	}
}

function cloneSummary(summary: ChatSummary): ChatSummary {
	if (!summary.settings) return { ...summary };
	return {
		...summary,
		settings: {
			...summary.settings,
			...(summary.settings.model ? { model: { ...summary.settings.model } } : {}),
		},
	};
}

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

function projectChatSummary(record: ChatRecord): ChatSummary | null {
	const {
		messages,
		tree: _tree,
		turns: _turns,
		extractions: _extractions,
		imageSnapshots: _imageSnapshots,
		sideChats: _sideChats,
		...summary
	} = record;
	// Per-record isolation (Wave B): a record whose messages fail the
	// projection (e.g. pre-Wave-B UIMessage-format scratch — the
	// zero-back-compat wipe makes these "corrupt") must not blank the
	// whole sidebar — same isolation getChat's per-file catch gives.
	try {
		return cloneSummary({
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(messages) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(messages) !== null,
		});
	} catch (err) {
		console.error(`[chat ${summary.id}] summary projection failed:`, err);
		return null;
	}
}

function buildCacheEntry(file: string, stat: fs.Stats, record: ChatRecord): CachedChatEntry | null {
	const summary = projectChatSummary(record);
	if (!summary) return null;
	const extractions = record.extractions?.length ? record.extractions.map(cloneExtractionRun) : null;
	return {
		file,
		mtimeMs: stat.mtimeMs,
		size: stat.size,
		ino: stat.ino,
		summary,
		title: record.title ?? record.id,
		extractions,
	};
}

function evictCacheEntry(cache: ChatCacheState, name: string): void {
	if (cache.byName.delete(name)) {
		cache.indexDirty = true;
		cache.version++;
	}
}

function rebuildChatIndex(cache: ChatCacheState): void {
	const summaries: ChatSummary[] = [];
	const withExtractions: Array<{ title: string; extractions: ExtractionRunUsage[] }> = [];
	for (const entry of cache.byName.values()) {
		summaries.push(entry.summary);
		if (entry.extractions !== null && entry.extractions.length > 0) {
			withExtractions.push({ title: entry.title, extractions: entry.extractions });
		}
	}
	summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	cache.sortedSummaries = summaries;
	cache.chatsWithExtractions = withExtractions;
	cache.indexDirty = false;
}

function chatFile(id: string): string {
	if (!SAFE_CHAT_ID_RE.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice"): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

function isValidChatRecord(value: unknown): value is ChatRecord {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const candidate = value as Partial<ChatRecord>;
	return typeof candidate.id === "string" && Array.isArray(candidate.messages);
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). */
function writeChat(record: ChatRecord): void {
	const cache = cacheState();
	const name = `${record.id}.json`;
	const file = chatFile(record.id);
	const preDirMtime = cache.indexLoaded ? dirMtimeOf(PATHS.chats) : null;
	const dirWasSynced = cache.indexLoaded && cache.dirMtimeMs !== null && preDirMtime === cache.dirMtimeMs;
	const stamped: ChatRecord = { ...record, version: CURRENT_CHAT_VERSION };
	writeRollingBackupSync(file, {
		validate: (parsed) => {
			if (!isValidChatRecord(parsed)) return false;
			const v = (parsed as { version?: unknown }).version;
			return !(typeof v === "number" && v > CURRENT_CHAT_VERSION);
		},
	});
	writeFileAtomicSync(file, JSON.stringify(stamped, null, "\t"), { allowInPlaceFallback: true });
	clearStorageIncident("chats", path.basename(file), ["quarantined", "unreadable"]);
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		const entry = buildCacheEntry(file, stat, stamped);
		if (entry) {
			cache.byName.set(name, entry);
			cache.indexDirty = true;
			cache.version++;
		} else {
			evictCacheEntry(cache, name);
		}
	} catch {
		evictCacheEntry(cache, name);
	}
	cache.dirMtimeMs = dirWasSynced ? dirMtimeOf(PATHS.chats) : null;
}

type ChatReadState =
	| { status: "ok"; record: ChatRecord }
	| { status: "missing" }
	| { status: "future" }
	| { status: "corrupt"; quarantineFile?: string }
	| { status: "unreadable" };

function syncCacheAfterRead(id: string, file: string, record: ChatRecord): void {
	const cache = cacheState();
	const name = `${id}.json`;
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		const prev = cache.byName.get(name);
		if (prev && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size && prev.ino === stat.ino) {
			return;
		}
		const entry = buildCacheEntry(file, stat, record);
		if (entry) {
			cache.byName.set(name, entry);
			cache.indexDirty = true;
			cache.version++;
			return;
		}
	} catch {
		// Fall through to eviction if file vanished or cannot be stat'd.
	}
	evictCacheEntry(cache, name);
}

function readChatState(id: string, updateCache = true): ChatReadState {
	const file = chatFile(id);
	const fileName = path.basename(file);
	const cache = cacheState();
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch (error) {
		evictCacheEntry(cache, fileName);
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
		recordStorageIncident({
			store: "chats",
			fileName,
			kind: "unreadable",
			message: `Could not read session file ${fileName}.`,
		});
		return { status: "unreadable" };
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
			// this build (the downgrade scenario) reads as absent, never misparsed —
			// the next read-modify-write must not rewrite what it doesn't understand.
			const v = (parsed as { version?: unknown }).version;
			if (typeof v === "number" && v > CURRENT_CHAT_VERSION) {
				evictCacheEntry(cache, fileName);
				console.error(`[chat ${id}] record stamped with schema version ${v} > ${CURRENT_CHAT_VERSION} — this app build is older; refusing to read it`);
				return { status: "future" };
			}
			if (isValidChatRecord(parsed)) {
				clearStorageIncident("chats", fileName, ["quarantined", "unreadable"]);
				if (updateCache) syncCacheAfterRead(id, file, parsed);
				return { status: "ok", record: parsed };
			}
		}
	} catch {
		// Fall through to backup recovery / quarantine.
	}

	const recovery = recoverJsonFromBackupSync<ChatRecord>(
		file,
		raw,
		(bakParsed) => {
			if (!isValidChatRecord(bakParsed)) return { valid: false };
			const v = (bakParsed as { version?: unknown }).version;
			if (typeof v === "number" && v > CURRENT_CHAT_VERSION) return { valid: false };
			return { valid: true, value: bakParsed };
		},
		{ store: "chats", allowInPlaceFallback: true },
	);
	if (recovery.recovered) {
		if (updateCache) syncCacheAfterRead(id, file, recovery.value);
		return { status: "ok", record: recovery.value };
	}
	evictCacheEntry(cache, fileName);
	return { status: "corrupt", quarantineFile: recovery.quarantineFile };
}

function getChat(id: string): ChatRecord | null {
	const state = readChatState(id, true);
	return state.status === "ok" ? state.record : null;
}

function requireChatForWrite(id: string): ChatRecord {
	const state = readChatState(id, false);
	if (state.status === "ok") return state.record;
	if (state.status === "corrupt" || state.status === "unreadable") {
		const fileName = `${id}.json`;
		throw new CorruptStoreError(
			"chats",
			fileName,
			`Session ${id} is ${state.status}; refusing to overwrite.`,
			state.status === "corrupt" ? state.quarantineFile : undefined,
		);
	}
	throw new Error(`Chat not found: ${id}`);
}

function syncEntryFromDisk(name: string, id: string, file: string, cache: ChatCacheState, allowCached: boolean): void {
	if (allowCached) {
		const cached = cache.byName.get(name);
		if (cached) {
			let stat: fs.Stats;
			try {
				stat = fs.statSync(/* turbopackIgnore: true */ file);
			} catch {
				evictCacheEntry(cache, name);
				return;
			}
			if (cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.ino === stat.ino) {
				return;
			}
		}
	}
	readChatState(id, true);
}

function syncChatsCache(): ChatCacheState | null {
	const dirName = path.basename(PATHS.chats);
	const cache = cacheState();
	let entries: string[];
	let dirStat: fs.Stats;
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		dirStat = fs.statSync(/* turbopackIgnore: true */ PATHS.chats);
		entries = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats);
		clearStorageIncident("chats", dirName, ["directory_error"]);
	} catch (error) {
		console.error("[chats] Failed to read sessions directory:", error);
		recordStorageIncident({
			store: "chats",
			fileName: dirName,
			kind: "directory_error",
			message: "Could not read sessions directory; check folder permissions or open file handles.",
		});
		return null;
	}

	const observedDirMtime = dirStat.mtimeMs;
	const dirChanged = !cache.indexLoaded || cache.dirMtimeMs === null || observedDirMtime !== cache.dirMtimeMs;
	if (dirChanged) {
		const seen = new Set<string>();
		for (let i = 0; i < entries.length; i++) {
			const name = entries[i]!;
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -5);
			if (!SAFE_CHAT_ID_RE.test(id)) continue;
			seen.add(name);
		}
		for (const key of cache.byName.keys()) {
			if (!seen.has(key)) evictCacheEntry(cache, key);
		}
		for (const name of seen) {
			const id = name.slice(0, -5);
			const file = cache.byName.get(name)?.file ?? path.join(/* turbopackIgnore: true */ PATHS.chats, name);
			syncEntryFromDisk(name, id, file, cache, true);
		}
		cache.indexLoaded = true;
		cache.dirMtimeMs = observedDirMtime;
	} else {
		let cachedHits = 0;
		let sawUncached = false;
		for (let i = 0; i < entries.length; i++) {
			const name = entries[i]!;
			if (!name.endsWith(".json")) continue;
			if (cache.byName.has(name)) {
				cachedHits++;
				continue;
			}
			const id = name.slice(0, -5);
			if (!SAFE_CHAT_ID_RE.test(id)) continue;
			syncEntryFromDisk(name, id, path.join(/* turbopackIgnore: true */ PATHS.chats, name), cache, false);
			sawUncached = true;
		}
		if (cachedHits !== cache.byName.size || sawUncached) {
			const seen = new Set<string>();
			for (let i = 0; i < entries.length; i++) {
				const name = entries[i]!;
				if (name.endsWith(".json")) seen.add(name);
			}
			for (const key of cache.byName.keys()) {
				if (!seen.has(key)) evictCacheEntry(cache, key);
			}
		}
	}

	if (cache.indexDirty) rebuildChatIndex(cache);
	return cache;
}

function listChats(): ChatSummary[] {
	const cache = syncChatsCache();
	return cache ? cache.sortedSummaries.map(cloneSummary) : [];
}

/** Read-only internal view for graphCosts(), avoiding unnecessary cloning of run arrays. */
export function readCachedChatExtractions(): ReadonlyArray<{ readonly title: string; readonly extractions: readonly ExtractionRunUsage[] }> {
	const cache = syncChatsCache();
	return cache ? cache.chatsWithExtractions : [];
}

/** Internal read helper returning cloned chat extraction logs. */
export function listChatExtractions(): Array<{ title: string; extractions: ExtractionRunUsage[] }> {
	const cache = syncChatsCache();
	if (!cache) return [];
	return cache.chatsWithExtractions.map((item) => ({
		title: item.title,
		extractions: item.extractions.map(cloneExtractionRun),
	}));
}

/** Internal cache revision token for composite server read caches (e.g. graphView). */
export function chatsCacheRevision(): string {
	const cache = syncChatsCache();
	return cache ? String(cache.version) : "error";
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[]): void {
	const record = requireChatForWrite(id);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = requireChatForWrite(id);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = requireChatForWrite(id);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = requireChatForWrite(id);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = requireChatForWrite(id);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = requireChatForWrite(id);
	record.title = title.trim() || "Untitled session";
	writeChat(record);
	emit("chats-changed", {});
	return record;
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	const cache = cacheState();
	const preDirMtime = cache.indexLoaded ? dirMtimeOf(PATHS.chats) : null;
	const dirWasSynced = cache.indexLoaded && cache.dirMtimeMs !== null && preDirMtime === cache.dirMtimeMs;
	try {
		const file = chatFile(id);
		fs.unlinkSync(file);
		removeBackupSync(file);
		removeLeftoverTemps(file);
		clearStorageIncident("chats", path.basename(file));
		evictCacheEntry(cache, `${id}.json`);
		cache.dirMtimeMs = dirWasSynced ? dirMtimeOf(PATHS.chats) : null;
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = requireChatForWrite(id);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const state = readChatState(id, false);
	if (state.status === "corrupt" || state.status === "unreadable") {
		throw new CorruptStoreError(
			"chats",
			`${id}.json`,
			`Session ${id} is ${state.status}; refusing to overwrite.`,
			state.status === "corrupt" ? state.quarantineFile : undefined,
		);
	}
	if (state.status !== "ok") return null;
	const record = state.record;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
};
