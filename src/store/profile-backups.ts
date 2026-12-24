/**
 * Host-managed whole-profile snapshot backups under `<DATA_ROOT>/backups/`.
 *
 * Covers durable core learning data (`chats/`, `graph/`, `settings.json`,
 * `plugins-state.json`, `study-schedule.json`, `themes/`, `prompts/`, `jobs/`,
 * `model-catalog.json`) AND plugin data (`core-plugin-data/<id>/**` and
 * `plugins/<id>/data/**`).
 *
 * Strictly excludes credentials/secrets (`auth.json*`, subscription credentials,
 * `.env*`, plugin `credentials.json*`), symlinks, lock/temp files, plugin code
 * (`plugins/<id>/dist/**`, `.catalog-stage*`), ephemeral debug/runner files, and
 * `backups/` itself.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import type {
	ProfileBackupSummary,
	ProfileBackupsSnapshot,
	ProfileBackupTrigger,
} from "../core/storage-health.ts";

export const PROFILE_BACKUP_SUBDIR = "backups";
export const PROFILE_BACKUP_RETENTION = 5;
export const PROFILE_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;

const BACKUP_ID_RE = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}$/;
const STAGING_PREFIX = ".backup-";

// Matches host & plugin credential exclusion rules in src/agent/tools/fs-shared.ts.
const ENV_FILE_RE = /^\.env(?:\.|$)/i;
const ROOT_SECRET_RE = /^(?:auth\.json(?:\.(?:bak|corrupt-.*|tmp-.*))?|\.auth\.json\.tmp-.*|(?:chatgpt|github-copilot|xai)-credentials\.json(?:\..*)?)$/i;
const PLUGIN_SECRET_RE = /^(?:credentials\.json(?:\.(?:bak|corrupt-.*|tmp-.*))?|\.credentials\.json-.*\.tmp)$/i;
const TEMP_FILE_RE = /\.tmp$/i;

export class ProfileBackupError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "ProfileBackupError";
		this.status = status;
	}
}

interface ManifestFileEntry {
	path: string;
	size: number;
	sha256: string;
}

interface BackupManifest {
	version: 1;
	id: string;
	createdAt: string;
	trigger: ProfileBackupTrigger;
	appVersion: string;
	fileCount: number;
	totalBytes: number;
	includesPluginData: boolean;
	files: ManifestFileEntry[];
}

export function backupsDirectoryFor(dataDir: string = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ dataDir), PROFILE_BACKUP_SUBDIR);
}

export function isValidBackupId(id: string): boolean {
	return typeof id === "string" && BACKUP_ID_RE.test(id);
}

function sha256Buffer(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(file: string): { size: number; sha256: string } {
	const bytes = fs.readFileSync(/* turbopackIgnore: true */ file);
	return { size: bytes.byteLength, sha256: sha256Buffer(bytes) };
}

function isExcludedName(name: string): boolean {
	return ENV_FILE_RE.test(name) || TEMP_FILE_RE.test(name);
}

function isPluginDataPath(relPosix: string): boolean {
	return relPosix.startsWith("core-plugin-data/") || /^plugins\/[^/]+\/data\//.test(relPosix);
}

function isRunnerWorkspace(parts: string[]): boolean {
	return parts[0] === "core-plugin-data" && (
		(parts[1] === "coding-questions" && parts[2] === "runs") ||
		(parts[1] === "olympiad-studio" && parts[2] === "local-verifier-runs")
	);
}

function isExcludedRelativeFile(relPosix: string): boolean {
	const parts = relPosix.split("/");
	const name = parts[parts.length - 1] ?? "";
	if (!name || isExcludedName(name)) return true;

	// Root-level files
	if (parts.length === 1) {
		if (name === ".lock" || ROOT_SECRET_RE.test(name)) return true;
		return false;
	}

	const top = parts[0]!;
	if (top === PROFILE_BACKUP_SUBDIR || top === "debug") return true;

	if (top === "core-plugin-data") {
		// core-plugin-data/<pluginId>/...
		if (parts.length < 3) return true;
		if (isRunnerWorkspace(parts)) return true;
		if (parts.length === 3 && PLUGIN_SECRET_RE.test(name)) return true;
		return false;
	}

	if (top === "plugins") {
		// Only copy durable community plugin data: plugins/<pluginId>/data/**
		if (parts.length < 4) return true;
		if (parts[1]!.startsWith(".") || parts[2] !== "data") return true;
		if (parts.length === 4 && PLUGIN_SECRET_RE.test(name)) return true;
		return false;
	}

	return false;
}

function shouldEnterDirectory(relPosix: string): boolean {
	const parts = relPosix.split("/");
	const top = parts[0]!;
	if (top === PROFILE_BACKUP_SUBDIR || top === "debug") return false;
	if (isRunnerWorkspace(parts)) return false;
	if (top === "plugins") {
		// Allow descending plugins/ -> plugins/<id>/ -> plugins/<id>/data/** only.
		if (parts.length === 1) return true;
		if (parts.length === 2) return !parts[1]!.startsWith(".");
		if (parts.length === 3) return parts[2] === "data";
		return parts[2] === "data";
	}
	return true;
}

function collectEligibleFiles(dataDir: string): { absPath: string; relPosix: string }[] {
	const root = path.resolve(/* turbopackIgnore: true */ dataDir);
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ root, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];

	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
	const collected: { absPath: string; relPosix: string }[] = [];

	function walk(absDir: string, relPrefix: string): void {
		let names: string[];
		try {
			names = fs.readdirSync(/* turbopackIgnore: true */ absDir).sort();
		} catch {
			return;
		}
		for (const name of names) {
			const absChild = path.join(/* turbopackIgnore: true */ absDir, name);
			const relPosix = relPrefix ? `${relPrefix}/${name}` : name;
			const stat = fs.lstatSync(/* turbopackIgnore: true */ absChild, { throwIfNoEntry: false });
			if (!stat || stat.isSymbolicLink()) continue;

			if (stat.isDirectory()) {
				if (!shouldEnterDirectory(relPosix)) continue;
				let realChild: string;
				try {
					realChild = fs.realpathSync(/* turbopackIgnore: true */ absChild);
				} catch {
					continue;
				}
				if (!realChild.startsWith(realRootPrefix)) continue;
				walk(absChild, relPosix);
			} else if (stat.isFile()) {
				if (isExcludedRelativeFile(relPosix)) continue;
				collected.push({ absPath: absChild, relPosix });
			}
		}
	}

	walk(root, "");
	return collected;
}

function isValidManifest(value: unknown, expectedId: string): value is BackupManifest {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const m = value as Record<string, unknown>;
	if (m.version !== 1 || m.id !== expectedId) return false;
	if (typeof m.createdAt !== "string" || !Number.isFinite(Date.parse(m.createdAt))) return false;
	if (m.trigger !== "auto" && m.trigger !== "manual") return false;
	if (typeof m.appVersion !== "string") return false;
	if (typeof m.fileCount !== "number" || !Number.isInteger(m.fileCount) || m.fileCount < 0) return false;
	if (typeof m.totalBytes !== "number" || !Number.isInteger(m.totalBytes) || m.totalBytes < 0) return false;
	if (typeof m.includesPluginData !== "boolean") return false;
	if (!Array.isArray(m.files) || m.files.length !== m.fileCount) return false;
	for (const entry of m.files) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
		const e = entry as Record<string, unknown>;
		if (typeof e.path !== "string" || !e.path || e.path.startsWith("/") || e.path.includes("..")) return false;
		if (typeof e.size !== "number" || !Number.isInteger(e.size) || e.size < 0) return false;
		if (typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) return false;
	}
	return true;
}

function verifySnapshotFiles(snapshotDir: string, manifest: BackupManifest): boolean {
	const filesRoot = path.join(/* turbopackIgnore: true */ snapshotDir, "files");
	const rootStat = fs.lstatSync(/* turbopackIgnore: true */ filesRoot, { throwIfNoEntry: false });
	if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
		return manifest.fileCount === 0;
	}
	for (const entry of manifest.files) {
		const dest = path.join(/* turbopackIgnore: true */ filesRoot, ...entry.path.split("/"));
		const stat = fs.lstatSync(/* turbopackIgnore: true */ dest, { throwIfNoEntry: false });
		if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size !== entry.size) return false;
	}
	return true;
}

function readBackupSummary(backupsDir: string, id: string): ProfileBackupSummary | null {
	if (!isValidBackupId(id)) return null;
	const snapshotDir = path.join(/* turbopackIgnore: true */ backupsDir, id);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ snapshotDir, { throwIfNoEntry: false });
	if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return null;

	const manifestPath = path.join(/* turbopackIgnore: true */ snapshotDir, "manifest.json");
	const manifestStat = fs.lstatSync(/* turbopackIgnore: true */ manifestPath, { throwIfNoEntry: false });
	if (!manifestStat || manifestStat.isSymbolicLink() || !manifestStat.isFile()) return null;

	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ manifestPath, "utf8"));
		if (!isValidManifest(parsed, id)) return null;
		return {
			id: parsed.id,
			createdAt: parsed.createdAt,
			trigger: parsed.trigger,
			appVersion: parsed.appVersion,
			fileCount: parsed.fileCount,
			totalBytes: parsed.totalBytes,
			includesPluginData: parsed.includesPluginData,
			verified: verifySnapshotFiles(snapshotDir, parsed),
		};
	} catch {
		return null;
	}
}

export function listProfileBackups(
	dataDir: string = PATHS.data,
	retentionLimit: number = PROFILE_BACKUP_RETENTION,
): ProfileBackupsSnapshot {
	const backupsDir = backupsDirectoryFor(dataDir);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ backupsDir, { throwIfNoEntry: false });
	if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
		return { backups: [], retentionLimit, backupSubdirectory: PROFILE_BACKUP_SUBDIR };
	}

	const backups: ProfileBackupSummary[] = [];
	for (const entry of fs.readdirSync(/* turbopackIgnore: true */ backupsDir)) {
		const summary = readBackupSummary(backupsDir, entry);
		if (summary) backups.push(summary);
	}
	backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
	return { backups, retentionLimit, backupSubdirectory: PROFILE_BACKUP_SUBDIR };
}

function cleanupStaleStagingDirs(backupsDir: string): void {
	let entries: string[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ backupsDir);
	} catch {
		return;
	}
	for (const name of entries) {
		if (!name.startsWith(STAGING_PREFIX) || !name.endsWith(".staging")) continue;
		const full = path.join(/* turbopackIgnore: true */ backupsDir, name);
		const stat = fs.lstatSync(/* turbopackIgnore: true */ full, { throwIfNoEntry: false });
		if (stat && !stat.isSymbolicLink() && stat.isDirectory()) {
			try { fs.rmSync(/* turbopackIgnore: true */ full, { recursive: true, force: true }); } catch { /* best effort */ }
		}
	}
}

function pruneOldBackups(backupsDir: string, dataDir: string, retentionLimit: number): void {
	const { backups } = listProfileBackups(dataDir, retentionLimit);
	if (backups.length <= retentionLimit) return;
	for (const stale of backups.slice(retentionLimit)) {
		const target = path.join(/* turbopackIgnore: true */ backupsDir, stale.id);
		try {
			const stat = fs.lstatSync(/* turbopackIgnore: true */ target, { throwIfNoEntry: false });
			if (stat && !stat.isSymbolicLink() && stat.isDirectory()) {
				fs.rmSync(/* turbopackIgnore: true */ target, { recursive: true, force: true });
			}
		} catch {
			// Best-effort pruning; never fail a newly verified backup.
		}
	}
}

function writeFsyncedFile(dest: string, bytes: Buffer | string, mode = 0o600): void {
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	const fd = fs.openSync(/* turbopackIgnore: true */ dest, "wx", mode);
	try {
		fs.writeFileSync(fd, bytes);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

export interface CreateProfileBackupOptions {
	dataDir?: string;
	trigger?: ProfileBackupTrigger;
	appVersion?: string;
	retentionLimit?: number;
	now?: Date;
}

const IN_FLIGHT_KEY = Symbol.for("lh.profile-backups.in-flight");
type BackupGlobal = typeof globalThis & { [IN_FLIGHT_KEY]?: Set<string> };

function activeRoots(): Set<string> {
	const g = globalThis as BackupGlobal;
	return (g[IN_FLIGHT_KEY] ??= new Set<string>());
}

/**
 * Create one SHA-256 verified profile snapshot under `<dataDir>/backups/`
 * and prune snapshots beyond `retentionLimit`.
 */
export function createProfileBackup(options: CreateProfileBackupOptions = {}): ProfileBackupSummary {
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const trigger = options.trigger ?? "manual";
	const appVersion = options.appVersion ?? "0.0.0";
	const retentionLimit = options.retentionLimit ?? PROFILE_BACKUP_RETENTION;
	const now = options.now ?? new Date();

	const roots = activeRoots();
	if (roots.has(dataDir)) {
		throw new ProfileBackupError(409, "A profile backup is already in progress.");
	}
	roots.add(dataDir);
	try {
		const backupsDir = backupsDirectoryFor(dataDir);
		fs.mkdirSync(backupsDir, { recursive: true });
		const backupsStat = fs.lstatSync(/* turbopackIgnore: true */ backupsDir);
		if (backupsStat.isSymbolicLink() || !backupsStat.isDirectory()) {
			throw new ProfileBackupError(500, "Unsafe backups directory.");
		}
		cleanupStaleStagingDirs(backupsDir);

		const eligible = collectEligibleFiles(dataDir);
		const createdAt = now.toISOString();
		const stamp = createdAt.replace(/[:.]/g, "-");
		const id = `backup-${stamp}-${randomBytes(4).toString("hex")}`;
		const stagingDir = path.join(/* turbopackIgnore: true */ backupsDir, `${STAGING_PREFIX}${randomUUID()}.staging`);
		const stagingFilesDir = path.join(/* turbopackIgnore: true */ stagingDir, "files");
		const finalDir = path.join(/* turbopackIgnore: true */ backupsDir, id);

		try {
			fs.mkdirSync(stagingFilesDir, { recursive: true });
			const manifestFiles: ManifestFileEntry[] = [];
			let totalBytes = 0;
			let includesPluginData = false;

			for (const item of eligible) {
				// Re-check file hasn't vanished mid-backup (e.g., an active file removed concurrently).
				let srcBytes: Buffer;
				try {
					const stat = fs.lstatSync(/* turbopackIgnore: true */ item.absPath);
					if (stat.isSymbolicLink() || !stat.isFile()) continue;
					srcBytes = fs.readFileSync(/* turbopackIgnore: true */ item.absPath);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
					throw error;
				}
				const expectedHash = sha256Buffer(srcBytes);
				const dest = path.join(/* turbopackIgnore: true */ stagingFilesDir, ...item.relPosix.split("/"));
				writeFsyncedFile(dest, srcBytes, 0o600);
				const written = sha256File(dest);
				if (written.sha256 !== expectedHash || written.size !== srcBytes.byteLength) {
					throw new ProfileBackupError(500, `Backup integrity verification failed for ${item.relPosix}.`);
				}
				manifestFiles.push({ path: item.relPosix, size: written.size, sha256: written.sha256 });
				totalBytes += written.size;
				if (isPluginDataPath(item.relPosix)) includesPluginData = true;
			}

			const manifest: BackupManifest = {
				version: 1,
				id,
				createdAt,
				trigger,
				appVersion,
				fileCount: manifestFiles.length,
				totalBytes,
				includesPluginData,
				files: manifestFiles,
			};
			writeFsyncedFile(
				path.join(/* turbopackIgnore: true */ stagingDir, "manifest.json"),
				`${JSON.stringify(manifest, null, "\t")}\n`,
				0o600,
			);
			fs.renameSync(/* turbopackIgnore: true */ stagingDir, /* turbopackIgnore: true */ finalDir);
			pruneOldBackups(backupsDir, dataDir, retentionLimit);

			return {
				id: manifest.id,
				createdAt: manifest.createdAt,
				trigger: manifest.trigger,
				appVersion: manifest.appVersion,
				fileCount: manifest.fileCount,
				totalBytes: manifest.totalBytes,
				includesPluginData: manifest.includesPluginData,
				verified: true,
			};
		} catch (error) {
			try { fs.rmSync(/* turbopackIgnore: true */ stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
			throw error;
		}
	} finally {
		roots.delete(dataDir);
	}
}

export interface ScheduledBackupOptions extends CreateProfileBackupOptions {
	intervalMs?: number;
	force?: boolean;
}

/**
 * Run an automatic snapshot if the profile has user data and the latest backup
 * is absent or older than `intervalMs` (default 24h). Skipped under NODE_ENV=test
 * unless `force: true`.
 */
export function maybeCreateScheduledProfileBackup(options: ScheduledBackupOptions = {}): ProfileBackupSummary | null {
	if (process.env.NODE_ENV === "test" && !options.force) return null;
	const dataDir = path.resolve(/* turbopackIgnore: true */ options.dataDir ?? PATHS.data);
	const intervalMs = options.intervalMs ?? PROFILE_BACKUP_INTERVAL_MS;
	const now = options.now ?? new Date();

	const eligible = collectEligibleFiles(dataDir);
	if (eligible.length === 0) return null;

	const { backups } = listProfileBackups(dataDir, options.retentionLimit ?? PROFILE_BACKUP_RETENTION);
	const latest = backups[0];
	if (latest && now.getTime() - Date.parse(latest.createdAt) < intervalMs) {
		return null;
	}

	return createProfileBackup({
		...options,
		dataDir,
		trigger: "auto",
		now,
	});
}

export function deleteProfileBackup(id: string, dataDir: string = PATHS.data): boolean {
	if (!isValidBackupId(id)) {
		throw new ProfileBackupError(400, "Invalid backup identifier.");
	}
	const backupsDir = backupsDirectoryFor(dataDir);
	const dirStat = fs.lstatSync(/* turbopackIgnore: true */ backupsDir, { throwIfNoEntry: false });
	if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
		return false;
	}
	const realBackups = fs.realpathSync(/* turbopackIgnore: true */ backupsDir);
	const prefix = realBackups.endsWith(path.sep) ? realBackups : realBackups + path.sep;

	const target = path.join(/* turbopackIgnore: true */ backupsDir, id);
	const stat = fs.lstatSync(/* turbopackIgnore: true */ target, { throwIfNoEntry: false });
	if (!stat) return false;
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new ProfileBackupError(400, "Unsafe backup target.");
	}
	const realTarget = fs.realpathSync(/* turbopackIgnore: true */ target);
	if (!realTarget.startsWith(prefix)) {
		throw new ProfileBackupError(400, "Backup target escapes backups directory.");
	}
	fs.rmSync(/* turbopackIgnore: true */ target, { recursive: true, force: true });
	return true;
}
