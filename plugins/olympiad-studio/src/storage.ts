import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	defaultSettings,
	isPlainObject,
	isValidStoredSettings,
	isValidSyllabiByTrack,
	normalizeStoredSettings,
	type OlympiadSettings,
	type SyllabiByTrack,
} from "./domain.ts";
import {
	isValidStoredParserDraftList,
	type StoredParserDraftRecord,
} from "./parser-worker.ts";
import {
	isValidAttemptList,
	isValidStoredAttemptList,
	normalizeStoredAttemptList,
	type AttemptRecord,
	type StoredAttemptRecord,
} from "./attempts.ts";
import { isValidStoredPresolveList, type StoredPresolveRecord } from "./hints.ts";
import {
	isValidScheduledReattemptList,
	type ScheduledReattemptRecord,
} from "./postmortem.ts";
import {
	emptyPlacementStoreValue,
	isValidPlacementStoreValue,
	type PlacementStoreValue,
} from "./placement.ts";
import { createSeedSyllabi } from "./seed-syllabus.ts";
import { isValidStoredTaskList, type StoredTaskRecord } from "./tasks.ts";

export const STORE_VERSION = 1 as const;

export type StoreCorruptCode = "CORRUPT_STORE" | "UNSUPPORTED_VERSION" | "UNSAFE_PATH";

export class StoreCorruptError extends Error {
	readonly fileName: string;
	readonly code: StoreCorruptCode;
	readonly hasBackup: boolean;
	readonly quarantineFile?: string;

	constructor(
		fileName: string,
		code: StoreCorruptCode,
		hasBackup: boolean,
		message: string,
		options?: ErrorOptions & { quarantineFile?: string },
	) {
		super(message, options);
		this.name = "StoreCorruptError";
		this.fileName = fileName;
		this.code = code;
		this.hasBackup = hasBackup;
		this.quarantineFile = options?.quarantineFile;
	}
}

export interface VersionedEnvelope<T> {
	version: 1;
	revision: number;
	value: T;
}

export class VersionConflictError extends Error {
	readonly fileName: string;
	readonly expectedRevision: number;
	readonly actualRevision: number;

	constructor(fileName: string, expectedRevision: number, actualRevision: number) {
		super(
			`Version conflict writing ${fileName}: expected revision ${expectedRevision}, found ${actualRevision}.`,
		);
		this.name = "VersionConflictError";
		this.fileName = fileName;
		this.expectedRevision = expectedRevision;
		this.actualRevision = actualRevision;
	}
}

export interface VersionedStore<TRead, TWrite extends TRead = TRead> {
	readonly fileName: string;
	readonly filePath: string;
	read(): VersionedEnvelope<TRead> | undefined;
	write(expectedRevision: number, value: TWrite): VersionedEnvelope<TWrite>;
}

export interface LoadedOlympiadStores {
	settings: VersionedEnvelope<OlympiadSettings>;
	syllabus: VersionedEnvelope<SyllabiByTrack>;
	tasks: VersionedEnvelope<StoredTaskRecord[]>;
	attempts: VersionedEnvelope<AttemptRecord[]>;
	drafts: VersionedEnvelope<StoredParserDraftRecord[]>;
	presolves: VersionedEnvelope<StoredPresolveRecord[]>;
	reattempts: VersionedEnvelope<ScheduledReattemptRecord[]>;
	placement: VersionedEnvelope<PlacementStoreValue>;
	recoveryNotices: string[];
}

export interface OlympiadStores {
	readonly syllabus: VersionedStore<SyllabiByTrack>;
	readonly settings: VersionedStore<OlympiadSettings>;
	readonly tasks: VersionedStore<StoredTaskRecord[]>;
	readonly attempts: VersionedStore<StoredAttemptRecord[], AttemptRecord[]>;
	readonly drafts: VersionedStore<StoredParserDraftRecord[]>;
	readonly presolves: VersionedStore<StoredPresolveRecord[]>;
	readonly reattempts: VersionedStore<ScheduledReattemptRecord[]>;
	readonly placement: VersionedStore<PlacementStoreValue>;
	seedMissingStoresSafely(): void;
	loadAll(): LoadedOlympiadStores;
}

export interface VersionedStoreOptions {
	onRecovery?: (notice: string) => void;
}

const VALID_STORE_NAME = /^[a-z0-9_-]+$/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

type ParseEnvelopeResult<T> =
	| { ok: true; envelope: VersionedEnvelope<T> }
	| { ok: false; kind: "unsupported_version"; version: number }
	| { ok: false; kind: "corrupt"; reason: string; cause?: unknown };

function assertSafeDirectory(dir: string, fileName: string): void {
	const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) return;
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		throw new StoreCorruptError(
			fileName,
			"UNSAFE_PATH",
			false,
			`Refusing to access ${fileName}: plugin data directory is not a regular directory. Saved files were left unchanged.`,
		);
	}
}

function hasRegularBackup(backupPath: string): boolean {
	const stat = fs.lstatSync(backupPath, { throwIfNoEntry: false });
	return Boolean(stat && !stat.isSymbolicLink() && stat.isFile());
}

function assertSafeRegularFileIfPresent(targetPath: string, fileName: string, hasBackup: boolean): boolean {
	const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
	if (!stat) return false;
	if (stat.isSymbolicLink() || !stat.isFile()) {
		throw new StoreCorruptError(
			fileName,
			"UNSAFE_PATH",
			hasBackup,
			`Refusing to access ${fileName}: target is a symlink or non-regular file. Saved files were left unchanged.`,
		);
	}
	return true;
}

function atomicWriteText(targetPath: string, tempPrefix: string, content: string): void {
	const tempPath = `${tempPrefix}.${randomUUID()}.tmp`;
	let fd: number | undefined;
	try {
		fd = fs.openSync(tempPath, "wx", 0o600);
		fs.writeFileSync(fd, content, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(tempPath, targetPath);
	} finally {
		if (fd !== undefined) {
			fs.closeSync(fd);
		}
		try {
			fs.unlinkSync(tempPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}
	}
}

function quarantineCorruptBytes(filePath: string, raw: Buffer): string | undefined {
	const dir = path.dirname(filePath);
	const baseName = path.basename(filePath);
	const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
	const prefix = `${baseName}.corrupt-`;
	const suffix = `-${hash}`;

	try {
		const existing = fs
			.readdirSync(dir)
			.filter((entry) => entry.startsWith(prefix) && entry.endsWith(suffix))
			.sort();
		for (const entry of existing) {
			const candidatePath = path.join(dir, entry);
			const stat = fs.lstatSync(candidatePath, { throwIfNoEntry: false });
			if (stat && !stat.isSymbolicLink() && stat.isFile()) {
				return entry;
			}
		}
	} catch {
		return undefined;
	}

	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const quarantineName = `${prefix}${stamp}${suffix}`;
	const quarantinePath = path.join(dir, quarantineName);

	let fd: number | undefined;
	try {
		fd = fs.openSync(quarantinePath, "wx", 0o600);
		fs.writeFileSync(fd, raw);
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		return quarantineName;
	} catch (error) {
		const opened = fd !== undefined;
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// Ignore secondary close error.
			}
		}
		if (opened) {
			try {
				fs.unlinkSync(quarantinePath);
			} catch {
				// Ignore secondary cleanup error.
			}
		}
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			const stat = fs.lstatSync(quarantinePath, { throwIfNoEntry: false });
			if (stat && !stat.isSymbolicLink() && stat.isFile()) {
				return quarantineName;
			}
		}
		return undefined;
	}
}

function parseEnvelopeBytes<T>(
	raw: Buffer,
	valid: (value: unknown) => value is T,
): ParseEnvelopeResult<T> {
	let text: string;
	try {
		text = UTF8_DECODER.decode(raw);
	} catch (error) {
		return {
			ok: false,
			kind: "corrupt",
			reason: "could not be read as valid UTF-8",
			cause: error,
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		return {
			ok: false,
			kind: "corrupt",
			reason: "contains corrupt JSON",
			cause: error,
		};
	}

	if (!isPlainObject(parsed)) {
		return {
			ok: false,
			kind: "corrupt",
			reason: "does not contain a valid store envelope",
		};
	}

	if (parsed.version !== STORE_VERSION) {
		if (typeof parsed.version === "number" && Number.isFinite(parsed.version)) {
			return {
				ok: false,
				kind: "unsupported_version",
				version: parsed.version,
			};
		}
		return {
			ok: false,
			kind: "corrupt",
			reason: "is missing a valid schema version",
		};
	}

	const { revision, value } = parsed;
	if (
		typeof revision !== "number" ||
		!Number.isSafeInteger(revision) ||
		revision < 1 ||
		!Object.hasOwn(parsed, "value") ||
		!valid(value)
	) {
		return {
			ok: false,
			kind: "corrupt",
			reason: "failed schema validation",
		};
	}

	return {
		ok: true,
		envelope: {
			version: STORE_VERSION,
			revision,
			value,
		},
	};
}

function backupNotice(fileName: string, hasBackup: boolean): string {
	return hasBackup
		? `A backup (${fileName}.bak) is present in the plugin data directory.`
		: `No backup (${fileName}.bak) was found.`;
}

export function createVersionedStore<T>(
	directory: string,
	name: string,
	valid: (value: unknown) => value is T,
	options?: VersionedStoreOptions,
): VersionedStore<T> {
	if (typeof directory !== "string" || directory.trim().length === 0) {
		throw new StoreCorruptError(
			String(name),
			"UNSAFE_PATH",
			false,
			"Plugin data directory must be a non-empty path.",
		);
	}
	if (typeof name !== "string" || !VALID_STORE_NAME.test(name) || WINDOWS_RESERVED_NAME.test(name)) {
		throw new StoreCorruptError(
			String(name),
			"UNSAFE_PATH",
			false,
			`Invalid store name "${String(name)}".`,
		);
	}

	const dir = path.resolve(directory);
	const fileName = `${name}.json`;
	const filePath = path.join(dir, fileName);
	const backupPath = `${filePath}.bak`;

	if (path.dirname(filePath) !== dir || path.basename(filePath) !== fileName) {
		throw new StoreCorruptError(fileName, "UNSAFE_PATH", false, `Store path escapes plugin data directory.`);
	}

	function tryReadValidBackup(): { envelope: VersionedEnvelope<T>; text: string } | undefined {
		if (!hasRegularBackup(backupPath)) return undefined;
		let backupBytes: Buffer;
		try {
			backupBytes = fs.readFileSync(backupPath);
		} catch {
			return undefined;
		}
		const parsed = parseEnvelopeBytes(backupBytes, valid);
		if (!parsed.ok) return undefined;
		return {
			envelope: parsed.envelope,
			text: `${JSON.stringify(parsed.envelope, null, 2)}\n`,
		};
	}

	function read(): VersionedEnvelope<T> | undefined {
		assertSafeDirectory(dir, fileName);
		const backupExists = hasRegularBackup(backupPath);
		if (!assertSafeRegularFileIfPresent(filePath, fileName, backupExists)) {
			return undefined;
		}

		let rawBytes: Buffer;
		try {
			rawBytes = fs.readFileSync(filePath);
		} catch (error) {
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} could not be read. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
				{ cause: error },
			);
		}

		const parsed = parseEnvelopeBytes(rawBytes, valid);
		if (parsed.ok) {
			return parsed.envelope;
		}

		if (parsed.kind === "unsupported_version") {
			throw new StoreCorruptError(
				fileName,
				"UNSUPPORTED_VERSION",
				backupExists,
				`Stored file ${fileName} uses unsupported schema version ${parsed.version} (expected ${STORE_VERSION}). ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
			);
		}

		const validBackup = tryReadValidBackup();
		if (validBackup) {
			const quarantineName = quarantineCorruptBytes(filePath, rawBytes);
			atomicWriteText(filePath, filePath, validBackup.text);
			const notice = quarantineName
				? `Restored ${fileName} from ${fileName}.bak after detecting corrupt data; corrupt bytes were quarantined to ${quarantineName}.`
				: `Restored ${fileName} from ${fileName}.bak after detecting corrupt data.`;
			options?.onRecovery?.(notice);
			return validBackup.envelope;
		}

		const quarantineName = quarantineCorruptBytes(filePath, rawBytes);
		const quarantineDetail = quarantineName
			? ` Corrupt bytes were quarantined to ${quarantineName}.`
			: "";
		const backupDetail = backupExists
			? `Backup (${fileName}.bak) is also unreadable or invalid.`
			: `No valid backup (${fileName}.bak) was found.`;
		throw new StoreCorruptError(
			fileName,
			"CORRUPT_STORE",
			backupExists,
			`Stored file ${fileName} ${parsed.reason}. ${backupDetail}${quarantineDetail} Saved files were left unchanged.`,
			{
				cause: parsed.cause,
				...(quarantineName ? { quarantineFile: quarantineName } : {}),
			},
		);
	}

	function write(expectedRevision: number, value: T): VersionedEnvelope<T> {
		if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
			throw new Error(`Expected a non-negative integer revision for ${fileName}.`);
		}
		if (!valid(value)) {
			throw new Error(`Refusing to write invalid data to ${fileName}.`);
		}

		const current = read();
		const actualRevision = current?.revision ?? 0;
		if (actualRevision !== expectedRevision) {
			throw new VersionConflictError(fileName, expectedRevision, actualRevision);
		}

		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		assertSafeDirectory(dir, fileName);

		if (current !== undefined) {
			assertSafeRegularFileIfPresent(backupPath, `${fileName}.bak`, false);
			atomicWriteText(backupPath, `${filePath}.bak`, `${JSON.stringify(current, null, 2)}\n`);
		}

		const next: VersionedEnvelope<T> = {
			version: STORE_VERSION,
			revision: expectedRevision + 1,
			value: structuredClone(value),
		};
		atomicWriteText(filePath, filePath, `${JSON.stringify(next, null, 2)}\n`);
		return next;
	}

	return {
		fileName,
		filePath,
		read,
		write,
	};
}

export function createOlympiadStores(dataDirectory: string): OlympiadStores {
	if (typeof dataDirectory !== "string" || dataDirectory.trim().length === 0) {
		throw new StoreCorruptError(
			"settings.json",
			"UNSAFE_PATH",
			false,
			"Plugin data directory must be a non-empty path.",
		);
	}
	const dir = path.resolve(dataDirectory);
	const sessionRecoveryNotices: string[] = [];
	const recordRecovery = (notice: string): void => {
		if (!sessionRecoveryNotices.includes(notice)) {
			sessionRecoveryNotices.push(notice);
		}
	};

	const storeOptions: VersionedStoreOptions = { onRecovery: recordRecovery };
	const settings = createVersionedStore<OlympiadSettings>(dir, "settings", isValidStoredSettings, storeOptions);
	const syllabus = createVersionedStore<SyllabiByTrack>(dir, "syllabus", isValidSyllabiByTrack, storeOptions);
	const tasks = createVersionedStore<StoredTaskRecord[]>(dir, "tasks", isValidStoredTaskList, storeOptions);
	const rawAttempts = createVersionedStore<StoredAttemptRecord[]>(
		dir,
		"attempts",
		isValidStoredAttemptList,
		storeOptions,
	);
	const attempts: VersionedStore<StoredAttemptRecord[], AttemptRecord[]> = {
		fileName: rawAttempts.fileName,
		filePath: rawAttempts.filePath,
		read: () => rawAttempts.read(),
		write: (expectedRevision: number, value: AttemptRecord[]): VersionedEnvelope<AttemptRecord[]> => {
			if (!isValidAttemptList(value)) {
				throw new Error(`Refusing to write invalid data to ${rawAttempts.fileName}.`);
			}
			return rawAttempts.write(expectedRevision, value) as VersionedEnvelope<AttemptRecord[]>;
		},
	};
	const drafts = createVersionedStore<StoredParserDraftRecord[]>(
		dir,
		"drafts",
		isValidStoredParserDraftList,
		storeOptions,
	);
	const presolves = createVersionedStore<StoredPresolveRecord[]>(
		dir,
		"presolves",
		isValidStoredPresolveList,
		storeOptions,
	);
	const reattempts = createVersionedStore<ScheduledReattemptRecord[]>(
		dir,
		"reattempts",
		isValidScheduledReattemptList,
		storeOptions,
	);
	const placement = createVersionedStore<PlacementStoreValue>(
		dir,
		"placement",
		isValidPlacementStoreValue,
		storeOptions,
	);

	function loadAll(): LoadedOlympiadStores {
		assertSafeDirectory(dir, settings.fileName);

		const existingSettings = settings.read();
		const existingSyllabus = syllabus.read();
		const existingTasks = tasks.read();
		const existingAttempts = attempts.read();
		const existingDrafts = drafts.read();
		const existingPresolves = presolves.read();
		const existingReattempts = reattempts.read();
		const existingPlacement = placement.read();

		const resolvedSettingsEnvelope = existingSettings ?? settings.write(0, defaultSettings());
		const resolvedSettings: VersionedEnvelope<OlympiadSettings> = {
			version: resolvedSettingsEnvelope.version,
			revision: resolvedSettingsEnvelope.revision,
			value: normalizeStoredSettings(resolvedSettingsEnvelope.value),
		};
		const resolvedSyllabus =
			existingSyllabus ?? syllabus.write(0, createSeedSyllabi(resolvedSettings.value.tierSoloMinutes));
		const resolvedTasks = existingTasks ?? tasks.write(0, []);
		const resolvedRawAttempts = existingAttempts ?? attempts.write(0, []);
		const resolvedAttempts: VersionedEnvelope<AttemptRecord[]> = {
			version: resolvedRawAttempts.version,
			revision: resolvedRawAttempts.revision,
			value: normalizeStoredAttemptList(resolvedRawAttempts.value, resolvedTasks.value),
		};
		// Keep drafts.json, presolves.json, reattempts.json, and placement.json lazy on fresh boot so only the 4 base stores exist until written.
		const resolvedDrafts: VersionedEnvelope<StoredParserDraftRecord[]> = existingDrafts ?? {
			version: STORE_VERSION,
			revision: 0,
			value: [],
		};
		const resolvedPresolves: VersionedEnvelope<StoredPresolveRecord[]> = existingPresolves ?? {
			version: STORE_VERSION,
			revision: 0,
			value: [],
		};
		const resolvedReattempts: VersionedEnvelope<ScheduledReattemptRecord[]> = existingReattempts ?? {
			version: STORE_VERSION,
			revision: 0,
			value: [],
		};
		const resolvedPlacement: VersionedEnvelope<PlacementStoreValue> = existingPlacement ?? {
			version: STORE_VERSION,
			revision: 0,
			value: emptyPlacementStoreValue(),
		};

		return {
			settings: resolvedSettings,
			syllabus: resolvedSyllabus,
			tasks: resolvedTasks,
			attempts: resolvedAttempts,
			drafts: resolvedDrafts,
			presolves: resolvedPresolves,
			reattempts: resolvedReattempts,
			placement: resolvedPlacement,
			recoveryNotices: [...sessionRecoveryNotices],
		};
	}

	function seedMissingStoresSafely(): void {
		loadAll();
	}

	return {
		syllabus,
		settings,
		tasks,
		attempts,
		drafts,
		presolves,
		reattempts,
		placement,
		seedMissingStoresSafely,
		loadAll,
	};
}
