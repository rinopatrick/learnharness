import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	defaultSettings,
	isValidReservedAttemptList,
	isValidReservedTaskList,
	isValidSettings,
	isValidSyllabiByTrack,
	type OlympiadSettings,
	type ReservedAttemptRecord,
	type ReservedTaskRecord,
	type SyllabiByTrack,
} from "./domain.ts";
import { createSeedSyllabi } from "./seed-syllabus.ts";

export const STORE_VERSION = 1 as const;

export type StoreCorruptCode = "CORRUPT_STORE" | "UNSUPPORTED_VERSION" | "UNSAFE_PATH";

export class StoreCorruptError extends Error {
	readonly fileName: string;
	readonly code: StoreCorruptCode;
	readonly hasBackup: boolean;

	constructor(
		fileName: string,
		code: StoreCorruptCode,
		hasBackup: boolean,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "StoreCorruptError";
		this.fileName = fileName;
		this.code = code;
		this.hasBackup = hasBackup;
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

export interface VersionedStore<T> {
	readonly fileName: string;
	readonly filePath: string;
	read(): VersionedEnvelope<T> | undefined;
	write(expectedRevision: number, value: T): VersionedEnvelope<T>;
	ensureSeeded(seedValue: () => T): VersionedEnvelope<T>;
}

export interface OlympiadStores {
	readonly syllabus: VersionedStore<SyllabiByTrack>;
	readonly settings: VersionedStore<OlympiadSettings>;
	readonly tasks: VersionedStore<ReservedTaskRecord[]>;
	readonly attempts: VersionedStore<ReservedAttemptRecord[]>;
	seedMissingStoresSafely(): void;
	readAll(): {
		settings: VersionedEnvelope<OlympiadSettings>;
		syllabus: VersionedEnvelope<SyllabiByTrack>;
		tasks: VersionedEnvelope<ReservedTaskRecord[]>;
		attempts: VersionedEnvelope<ReservedAttemptRecord[]>;
	};
}

const VALID_STORE_NAME = /^[a-z0-9_-]+$/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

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

function backupNotice(fileName: string, hasBackup: boolean): string {
	return hasBackup
		? `A backup (${fileName}.bak) is present in the plugin data directory.`
		: `No backup (${fileName}.bak) was found.`;
}

export function createVersionedStore<T>(
	directory: string,
	name: string,
	valid: (value: unknown) => value is T,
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

	function read(): VersionedEnvelope<T> | undefined {
		assertSafeDirectory(dir, fileName);
		const backupExists = hasRegularBackup(backupPath);
		if (!assertSafeRegularFileIfPresent(filePath, fileName, backupExists)) {
			return undefined;
		}

		let text: string;
		try {
			const bytes = fs.readFileSync(filePath);
			text = UTF8_DECODER.decode(bytes);
		} catch (error) {
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} could not be read as valid UTF-8. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
				{ cause: error },
			);
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (error) {
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} contains corrupt JSON. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
				{ cause: error },
			);
		}

		if (!isPlainObject(parsed)) {
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} does not contain a valid store envelope. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
			);
		}

		if (parsed.version !== STORE_VERSION) {
			if (typeof parsed.version === "number" && Number.isFinite(parsed.version)) {
				throw new StoreCorruptError(
					fileName,
					"UNSUPPORTED_VERSION",
					backupExists,
					`Stored file ${fileName} uses unsupported schema version ${parsed.version} (expected ${STORE_VERSION}). ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
				);
			}
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} is missing a valid schema version. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
			);
		}

		const { revision, value } = parsed;
		if (
			typeof revision !== "number" ||
			!Number.isSafeInteger(revision) ||
			revision < 1 ||
			!Object.hasOwn(parsed, "value") ||
			!valid(value)
		) {
			throw new StoreCorruptError(
				fileName,
				"CORRUPT_STORE",
				backupExists,
				`Stored file ${fileName} failed schema validation. ${backupNotice(fileName, backupExists)} Saved files were left unchanged.`,
			);
		}

		return {
			version: STORE_VERSION,
			revision,
			value,
		};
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

	function ensureSeeded(seedValue: () => T): VersionedEnvelope<T> {
		const current = read();
		if (current !== undefined) return current;
		return write(0, seedValue());
	}

	return {
		fileName,
		filePath,
		read,
		write,
		ensureSeeded,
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
	const settings = createVersionedStore<OlympiadSettings>(dir, "settings", isValidSettings);
	const syllabus = createVersionedStore<SyllabiByTrack>(dir, "syllabus", isValidSyllabiByTrack);
	const tasks = createVersionedStore<ReservedTaskRecord[]>(dir, "tasks", isValidReservedTaskList);
	const attempts = createVersionedStore<ReservedAttemptRecord[]>(dir, "attempts", isValidReservedAttemptList);

	function seedMissingStoresSafely(): void {
		assertSafeDirectory(dir, settings.fileName);

		if (!fs.lstatSync(settings.filePath, { throwIfNoEntry: false })) {
			settings.write(0, defaultSettings());
		}

		if (!fs.lstatSync(syllabus.filePath, { throwIfNoEntry: false })) {
			let tierSoloMinutes = defaultSettings().tierSoloMinutes;
			try {
				const savedSettings = settings.read();
				if (savedSettings) {
					tierSoloMinutes = savedSettings.value.tierSoloMinutes;
				}
			} catch {
				// Keep corrupt settings untouched; seed missing syllabus with default tier budgets.
			}
			syllabus.write(0, createSeedSyllabi(tierSoloMinutes));
		}

		if (!fs.lstatSync(tasks.filePath, { throwIfNoEntry: false })) {
			tasks.write(0, []);
		}

		if (!fs.lstatSync(attempts.filePath, { throwIfNoEntry: false })) {
			attempts.write(0, []);
		}
	}

	function readAll() {
		const existingSettings = settings.read();
		const existingSyllabus = syllabus.read();
		const existingTasks = tasks.read();
		const existingAttempts = attempts.read();

		const resolvedSettings = existingSettings ?? settings.write(0, defaultSettings());
		const resolvedSyllabus =
			existingSyllabus ?? syllabus.write(0, createSeedSyllabi(resolvedSettings.value.tierSoloMinutes));
		const resolvedTasks = existingTasks ?? tasks.write(0, []);
		const resolvedAttempts = existingAttempts ?? attempts.write(0, []);

		return {
			settings: resolvedSettings,
			syllabus: resolvedSyllabus,
			tasks: resolvedTasks,
			attempts: resolvedAttempts,
		};
	}

	return {
		syllabus,
		settings,
		tasks,
		attempts,
		seedMissingStoresSafely,
		readAll,
	};
}
