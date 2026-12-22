import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
	addSyllabusNode,
	annotateSyllabusNode,
	defaultSettings,
	renameSyllabusNode,
	reorderSyllabusNode,
} from "../src/domain.ts";
import {
	STORE_VERSION,
	StoreCorruptError,
	VersionConflictError,
	createOlympiadStores,
	createVersionedStore,
} from "../src/storage.ts";

function makeTempDir(prefix = "olympiad-studio-test-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

describe("atomic versioned storage", () => {
	test("persists syllabus, settings, tasks, and attempts exclusively inside dataDirectory with rolling backups and restart durability", () => {
		const outer = makeTempDir();
		const dataDir = path.join(outer, "plugin-data");
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.readAll();

			assert.equal(initial.settings.version, STORE_VERSION);
			assert.equal(initial.settings.revision, 1);
			assert.equal(initial.syllabus.version, STORE_VERSION);
			assert.equal(initial.syllabus.revision, 1);
			assert.equal(initial.tasks.version, STORE_VERSION);
			assert.equal(initial.tasks.revision, 1);
			assert.deepEqual(initial.tasks.value, []);
			assert.equal(initial.attempts.version, STORE_VERSION);
			assert.equal(initial.attempts.revision, 1);
			assert.deepEqual(initial.attempts.value, []);

			assert.deepEqual(
				fs.readdirSync(outer),
				["plugin-data"],
				"no files may be written outside dataDirectory",
			);
			assert.deepEqual(
				fs.readdirSync(dataDir).sort(),
				["attempts.json", "settings.json", "syllabus.json", "tasks.json"],
				"initial seeding creates only the four versioned JSON stores",
			);

			let editedSyllabus = addSyllabusNode(initial.syllabus.value, {
				trackId: "IMO",
				parentId: null,
				id: "imo-custom-branch",
				title: "Combinatorial Geometry",
				tier: "T3",
				soloMinutes: 75,
				notes: "Helly and Sylvester-Gallai.",
				keywords: ["helly theorem", "convex hull"],
			});
			editedSyllabus = renameSyllabusNode(editedSyllabus, {
				trackId: "IMO",
				nodeId: "imo-custom-branch",
				title: "Discrete & Combinatorial Geometry",
			});
			editedSyllabus = reorderSyllabusNode(editedSyllabus, {
				trackId: "IMO",
				nodeId: "imo-custom-branch",
				direction: -1,
			});
			editedSyllabus = annotateSyllabusNode(editedSyllabus, {
				trackId: "IMO",
				nodeId: "imo-custom-branch",
				notes: "Updated notes after study.",
				tier: "T4",
				soloMinutes: 135,
			});

			const savedSyllabus = stores.syllabus.write(initial.syllabus.revision, editedSyllabus);
			assert.equal(savedSyllabus.revision, 2);

			const updatedSettings = {
				defaultTrack: "IPhO" as const,
				tierSoloMinutes: { T1: 15, T2: 30, T3: 75, T4: 150, T5: 240 },
			};
			const savedSettings = stores.settings.write(initial.settings.revision, updatedSettings);
			assert.equal(savedSettings.revision, 2);

			const savedTasks = stores.tasks.write(initial.tasks.revision, [
				{
					id: "task-1",
					trackId: "IMO",
					tier: "T3",
					title: "Functional Equation Warmup",
					createdAt: "2026-12-22T00:00:00.000Z",
				},
			]);
			assert.equal(savedTasks.revision, 2);

			const savedAttempts = stores.attempts.write(initial.attempts.revision, [
				{
					id: "attempt-1",
					taskId: "task-1",
					trackId: "IMO",
					createdAt: "2026-12-22T01:00:00.000Z",
				},
			]);
			assert.equal(savedAttempts.revision, 2);

			const entries = fs.readdirSync(dataDir);
			assert.equal(
				entries.some((name) => name.endsWith(".tmp")),
				false,
				"no temporary files may remain after atomic writes",
			);
			assert.ok(entries.includes("syllabus.json.bak"), "rolling backup must be written for syllabus.json");
			assert.ok(entries.includes("settings.json.bak"), "rolling backup must be written for settings.json");

			const syllabusBackup = JSON.parse(fs.readFileSync(path.join(dataDir, "syllabus.json.bak"), "utf8"));
			assert.equal(syllabusBackup.version, 1);
			assert.equal(syllabusBackup.revision, 1);
			assert.equal(syllabusBackup.value.IMO.length, 4);

			const reloaded = createOlympiadStores(dataDir).readAll();
			assert.equal(reloaded.syllabus.revision, 2);
			assert.equal(reloaded.syllabus.value.IMO.length, 5);
			assert.equal(reloaded.syllabus.value.IMO[3]?.id, "imo-custom-branch");
			assert.equal(reloaded.syllabus.value.IMO[3]?.title, "Discrete & Combinatorial Geometry");
			assert.equal(reloaded.syllabus.value.IMO[3]?.tier, "T4");
			assert.equal(reloaded.syllabus.value.IMO[3]?.soloMinutes, 135);
			assert.deepEqual(reloaded.settings.value, updatedSettings);
			assert.equal(reloaded.tasks.value.length, 1);
			assert.equal(reloaded.attempts.value.length, 1);
		} finally {
			cleanupDir(outer);
		}
	});

	test("detects revision conflicts and rejects invalid payloads without touching disk", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.readAll();
			const beforeBytes = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");

			assert.throws(
				() => stores.settings.write(0, defaultSettings()),
				(error: unknown) =>
					error instanceof VersionConflictError &&
					error.expectedRevision === 0 &&
					error.actualRevision === 1,
			);

			const invalidSettings = {
				defaultTrack: "IMO" as const,
				tierSoloMinutes: { T1: 999, T2: 35, T3: 60, T4: 150, T5: 240 },
			};
			assert.throws(() => stores.settings.write(initial.settings.revision, invalidSettings));
			assert.equal(
				fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"),
				beforeBytes,
				"failed writes must leave primary file untouched",
			);
			assert.equal(fs.existsSync(path.join(dataDir, "settings.json.bak")), false);
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("fails closed on corrupt JSON or invalid payload in any store and never overwrites or resets it", () => {
		const storeNames = ["syllabus.json", "settings.json", "tasks.json", "attempts.json"] as const;

		for (const corruptFile of storeNames) {
			const dataDir = makeTempDir();
			try {
				const stores = createOlympiadStores(dataDir);
				stores.readAll();

				const targetPath = path.join(dataDir, corruptFile);
				const corruptBytes = "{ not valid json !!!";
				fs.writeFileSync(targetPath, corruptBytes, "utf8");

				assert.throws(
					() => stores.readAll(),
					(error: unknown) =>
						error instanceof StoreCorruptError &&
						error.code === "CORRUPT_STORE" &&
						error.fileName === corruptFile &&
						error.hasBackup === false &&
						error.message.includes(corruptFile) &&
						/unchanged/i.test(error.message),
				);

				assert.equal(
					fs.readFileSync(targetPath, "utf8"),
					corruptBytes,
					`corrupt ${corruptFile} must never be reset or overwritten on read`,
				);

				if (corruptFile === "settings.json") {
					fs.writeFileSync(`${targetPath}.bak`, JSON.stringify({ version: 1, revision: 1, value: defaultSettings() }));
					assert.throws(
						() => stores.settings.write(1, defaultSettings()),
						(error: unknown) =>
							error instanceof StoreCorruptError &&
							error.code === "CORRUPT_STORE" &&
							error.hasBackup === true,
					);
					assert.throws(
						() => stores.settings.ensureSeeded(defaultSettings),
						(error: unknown) => error instanceof StoreCorruptError && error.code === "CORRUPT_STORE",
					);
					assert.equal(
						fs.readFileSync(targetPath, "utf8"),
						corruptBytes,
						"corrupt settings.json must remain untouched after blocked write/ensureSeeded",
					);
				}
			} finally {
				cleanupDir(dataDir);
			}
		}

		const failEarlyDir = makeTempDir();
		try {
			fs.writeFileSync(path.join(failEarlyDir, "syllabus.json"), "{corrupt", "utf8");
			const stores = createOlympiadStores(failEarlyDir);
			assert.throws(
				() => stores.readAll(),
				(error: unknown) => error instanceof StoreCorruptError && error.fileName === "syllabus.json",
			);
			assert.equal(
				fs.existsSync(path.join(failEarlyDir, "settings.json")),
				false,
				"readAll must fail closed before writing missing sibling stores when another store is corrupt",
			);
		} finally {
			cleanupDir(failEarlyDir);
		}
	});

	test("fails closed on unsupported schema versions without modifying files", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.readAll();
			const targetPath = path.join(dataDir, "syllabus.json");
			const futureEnvelope = JSON.stringify({ version: 2, revision: 1, value: initial.syllabus.value });
			fs.writeFileSync(targetPath, futureEnvelope, "utf8");

			assert.throws(
				() => stores.syllabus.read(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "UNSUPPORTED_VERSION" &&
					error.fileName === "syllabus.json" &&
					error.message.includes("2") &&
					error.message.includes("1") &&
					/unchanged/i.test(error.message),
			);
			assert.throws(
				() => stores.syllabus.write(1, initial.syllabus.value),
				(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSUPPORTED_VERSION",
			);
			assert.equal(
				fs.readFileSync(targetPath, "utf8"),
				futureEnvelope,
				"unsupported schema file must remain byte-for-byte unchanged",
			);
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("seedMissingStoresSafely creates missing files idempotently and never overwrites existing valid or corrupt stores", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			stores.seedMissingStoresSafely();
			stores.seedMissingStoresSafely();

			assert.equal(stores.settings.read()?.revision, 1);
			assert.equal(stores.syllabus.read()?.revision, 1);
			assert.equal(fs.existsSync(path.join(dataDir, "syllabus.json.bak")), false);

			const updatedSettings = {
				defaultTrack: "IOI" as const,
				tierSoloMinutes: defaultSettings().tierSoloMinutes,
			};
			stores.settings.write(1, updatedSettings);

			const corruptBytes = "corrupt-syllabus-payload";
			fs.writeFileSync(path.join(dataDir, "syllabus.json"), corruptBytes, "utf8");
			fs.unlinkSync(path.join(dataDir, "tasks.json"));

			assert.doesNotThrow(() => stores.seedMissingStoresSafely());
			assert.equal(stores.settings.read()?.revision, 2, "existing valid store must stay untouched");
			assert.equal(stores.settings.read()?.value.defaultTrack, "IOI");
			assert.equal(
				fs.readFileSync(path.join(dataDir, "syllabus.json"), "utf8"),
				corruptBytes,
				"existing corrupt store must stay untouched",
			);
			assert.deepEqual(stores.tasks.read()?.value, [], "missing store must be recreated");
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("rejects traversal store names, non-regular files, and symlinks", () => {
		const dataDir = makeTempDir();
		const externalDir = makeTempDir("olympiad-studio-ext-");
		try {
			for (const unsafeName of ["../escape", "a/b", "a\\b", "", "UPPER", "nul", "con", "file.json"]) {
				assert.throws(
					() => createVersionedStore(dataDir, unsafeName, (v): v is unknown => v !== undefined),
					(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
					`unsafe store name "${unsafeName}" must be rejected`,
				);
			}

			fs.mkdirSync(path.join(dataDir, "syllabus.json"));
			const stores = createOlympiadStores(dataDir);
			assert.throws(
				() => stores.syllabus.read(),
				(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
			);

			const junctionPath = path.join(dataDir, "linked-dir");
			fs.symlinkSync(externalDir, junctionPath, process.platform === "win32" ? "junction" : "dir");
			const linkedStores = createOlympiadStores(junctionPath);
			assert.throws(
				() => linkedStores.settings.read(),
				(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
			);
			assert.throws(
				() => linkedStores.settings.write(0, defaultSettings()),
				(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
			);

			const symlinkTestDir = makeTempDir();
			try {
				const externalTarget = path.join(externalDir, "secret.json");
				fs.writeFileSync(externalTarget, JSON.stringify({ version: 1, revision: 1, value: defaultSettings() }));
				const linkFile = path.join(symlinkTestDir, "settings.json");
				let createdFileSymlink = false;
				try {
					fs.symlinkSync(externalTarget, linkFile, "file");
					createdFileSymlink = true;
				} catch (error) {
					const code = (error as NodeJS.ErrnoException).code;
					if (code !== "EPERM" && code !== "EACCES") throw error;
				}
				if (createdFileSymlink) {
					const symlinkStores = createOlympiadStores(symlinkTestDir);
					assert.throws(
						() => symlinkStores.settings.read(),
						(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
					);
					assert.throws(
						() => symlinkStores.settings.write(0, defaultSettings()),
						(error: unknown) => error instanceof StoreCorruptError && error.code === "UNSAFE_PATH",
					);
				}
			} finally {
				cleanupDir(symlinkTestDir);
			}
		} finally {
			cleanupDir(dataDir);
			cleanupDir(externalDir);
		}
	});
});
