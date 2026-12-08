import fs from "node:fs";
import path from "node:path";
import { SOURCE_ORGANIZATION_FILE } from "../../config.ts";
import { emptySourceOrganization, parseSourceOrganization, type SourceOrganization } from "../core/source-organization.ts";
import type { SourceOrganizationStore } from "../core/ports.ts";
import { emit } from "../core/events.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import {
	clearStorageIncident,
	CorruptStoreError,
	recordStorageIncident,
	recoverJsonFromBackupSync,
	writeRollingBackupSync,
} from "./storage-safety.ts";

interface CachedSourceOrg {
	mtimeMs: number;
	size: number;
	ino: number;
	value: SourceOrganization;
}

interface SourceOrgCacheState {
	entry: CachedSourceOrg | null;
	writeGen: number;
}

interface GlobalWithSourceOrgCache {
	__lhSourceOrgCaches?: Map<string, SourceOrgCacheState>;
}

function cacheState(): SourceOrgCacheState {
	const g = globalThis as typeof globalThis & GlobalWithSourceOrgCache;
	const caches = (g.__lhSourceOrgCaches ??= new Map());
	let state = caches.get(SOURCE_ORGANIZATION_FILE);
	if (!state) {
		state = { entry: null, writeGen: 0 };
		caches.set(SOURCE_ORGANIZATION_FILE, state);
	}
	return state;
}

function cloneSourceOrganization(org: SourceOrganization): SourceOrganization {
	const placements: SourceOrganization["placements"] = {};
	for (const [id, placement] of Object.entries(org.placements)) {
		placements[id] = { ...placement };
	}
	return {
		version: org.version,
		folders: org.folders.map((folder) => ({ ...folder })),
		placements,
	};
}

function updateOrgCache(cache: SourceOrgCacheState, value: SourceOrganization): void {
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ SOURCE_ORGANIZATION_FILE);
		cache.entry = {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			ino: stat.ino,
			value: cloneSourceOrganization(value),
		};
	} catch {
		cache.entry = null;
	}
}

function validateOrgBackup(parsed: unknown): { valid: true; value: SourceOrganization } | { valid: false } {
	try {
		return { valid: true, value: parseSourceOrganization(parsed) };
	} catch {
		return { valid: false };
	}
}

export const sourceOrganizationStore: SourceOrganizationStore = {
	read() {
		assertGraphFormat();
		const cache = cacheState();
		const fileName = path.basename(SOURCE_ORGANIZATION_FILE);
		let stat: fs.Stats;
		try {
			stat = fs.statSync(/* turbopackIgnore: true */ SOURCE_ORGANIZATION_FILE);
		} catch (error) {
			cache.entry = null;
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySourceOrganization();
			recordStorageIncident({
				store: "source-organization",
				fileName,
				kind: "unreadable",
				message: `Could not read ${fileName}.`,
			});
			throw error;
		}
		if (
			cache.entry &&
			cache.entry.mtimeMs === stat.mtimeMs &&
			cache.entry.size === stat.size &&
			cache.entry.ino === stat.ino
		) {
			clearStorageIncident("source-organization", fileName, ["quarantined", "unreadable"]);
			return cloneSourceOrganization(cache.entry.value);
		}

		let raw: string;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ SOURCE_ORGANIZATION_FILE, "utf8");
		} catch (error) {
			cache.entry = null;
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptySourceOrganization();
			recordStorageIncident({
				store: "source-organization",
				fileName,
				kind: "unreadable",
				message: `Could not read ${fileName}.`,
			});
			throw error;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			const recovery = recoverJsonFromBackupSync(
				SOURCE_ORGANIZATION_FILE,
				raw,
				validateOrgBackup,
				{ store: "source-organization", trailingNewline: true },
			);
			if (recovery.recovered) {
				updateOrgCache(cache, recovery.value);
				return recovery.value;
			}
			cache.entry = null;
			throw new CorruptStoreError(
				"source-organization",
				fileName,
				`${fileName} is corrupt and has no valid backup.`,
				recovery.quarantineFile,
			);
		}

		// Preserve honest refusal on newer-schema version without quarantining or falling back to .bak.
		if (
			parsed &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			typeof (parsed as { version?: unknown }).version === "number" &&
			(parsed as { version: number }).version > 1
		) {
			cache.entry = null;
			return parseSourceOrganization(parsed);
		}

		try {
			const result = parseSourceOrganization(parsed);
			clearStorageIncident("source-organization", fileName, ["quarantined", "unreadable"]);
			updateOrgCache(cache, result);
			return result;
		} catch {
			const recovery = recoverJsonFromBackupSync(
				SOURCE_ORGANIZATION_FILE,
				raw,
				validateOrgBackup,
				{ store: "source-organization", trailingNewline: true },
			);
			if (recovery.recovered) {
				updateOrgCache(cache, recovery.value);
				return recovery.value;
			}
			cache.entry = null;
			throw new CorruptStoreError(
				"source-organization",
				fileName,
				`${fileName} is invalid and has no valid backup.`,
				recovery.quarantineFile,
			);
		}
	},
	write(state) {
		assertGraphFormat();
		const valid = parseSourceOrganization(state);
		fs.mkdirSync(path.dirname(SOURCE_ORGANIZATION_FILE), { recursive: true });
		ensureGraphFormat();
		writeRollingBackupSync(SOURCE_ORGANIZATION_FILE, {
			validate: (parsed) => validateOrgBackup(parsed).valid,
		});
		writeFileAtomicSync(SOURCE_ORGANIZATION_FILE, JSON.stringify(valid, null, "\t") + "\n");
		removeLeftoverTemps(SOURCE_ORGANIZATION_FILE); // crash leftovers could still place deleted sources
		clearStorageIncident("source-organization", path.basename(SOURCE_ORGANIZATION_FILE), ["quarantined", "unreadable"]);
		const cache = cacheState();
		cache.writeGen++;
		updateOrgCache(cache, valid);
		emit("sources-changed", {});
	},
};

/** Internal revision token for composite server read caches (e.g. graphView). */
export function sourceOrganizationRevision(): string {
	assertGraphFormat();
	const cache = cacheState();
	let token = "missing";
	try {
		const s = fs.statSync(/* turbopackIgnore: true */ SOURCE_ORGANIZATION_FILE);
		token = `${s.mtimeMs}:${s.size}:${s.ino}`;
	} catch {
		// Absent or unreadable; read() owns error reporting.
	}
	return `${cache.writeGen}|${token}`;
}
