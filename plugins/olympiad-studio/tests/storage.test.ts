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
import { defaultLocalVerifierSettings } from "../src/local-verifier.ts";
import { computeParserRequestHash, type StoredParserDraftRecord } from "../src/parser-worker.ts";
import {
	STORE_VERSION,
	StoreCorruptError,
	VersionConflictError,
	createOlympiadStores,
	createVersionedStore,
} from "../src/storage.ts";
import { createAttemptRecord, createTaskRecord } from "../src/tasks.ts";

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
			const initial = stores.loadAll();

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
			assert.equal(initial.drafts.version, STORE_VERSION);
			assert.equal(initial.drafts.revision, 0);
			assert.deepEqual(initial.drafts.value, []);
			assert.deepEqual(initial.recoveryNotices, []);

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
			assert.equal(
				fs.existsSync(path.join(dataDir, "placement.json")),
				false,
				"placement.json stays lazy on fresh boot",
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

			const sampleTask = createTaskRecord({
				id: "task-1",
				trackId: "IMO",
				tier: "T3",
				title: "Functional Equation Warmup",
				statement: "Find all functions f: R -> R satisfying f(x + y) = f(x) + f(y) on rationals.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 60,
				spoilerVault: { referenceSolution: "Use induction on integers then rationals." },
				createdAt: "2026-12-22T00:00:00.000Z",
			});
			const savedTasks = stores.tasks.write(initial.tasks.revision, [sampleTask]);
			assert.equal(savedTasks.revision, 2);

			const sampleAttempt = createAttemptRecord(sampleTask, {
				id: "attempt-1",
				createdAt: "2026-12-22T01:00:00.000Z",
			});
			const savedAttempts = stores.attempts.write(initial.attempts.revision, [sampleAttempt]);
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

			const reloaded = createOlympiadStores(dataDir).loadAll();
			assert.deepEqual(reloaded.recoveryNotices, []);
			assert.equal(reloaded.syllabus.revision, 2);
			assert.equal(reloaded.syllabus.value.IMO.length, 5);
			assert.equal(reloaded.syllabus.value.IMO[3]?.id, "imo-custom-branch");
			assert.equal(reloaded.syllabus.value.IMO[3]?.title, "Discrete & Combinatorial Geometry");
			assert.equal(reloaded.syllabus.value.IMO[3]?.tier, "T4");
			assert.equal(reloaded.syllabus.value.IMO[3]?.soloMinutes, 135);
			assert.deepEqual(reloaded.settings.value, {
				...updatedSettings,
				localVerifier: defaultLocalVerifierSettings(),
			});
			assert.equal(reloaded.tasks.value.length, 1);
			assert.equal(reloaded.attempts.value.length, 1);
		} finally {
			cleanupDir(outer);
		}
	});

	test("parses UTF-8 BOM-prefixed valid JSON stores cleanly", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();
			const settingsPath = path.join(dataDir, "settings.json");
			const bomPayload = Buffer.concat([
				Buffer.from([0xef, 0xbb, 0xbf]),
				Buffer.from(
					JSON.stringify(
						{
							version: 1,
							revision: 3,
							value: {
								defaultTrack: "IAIO",
								tierSoloMinutes: initial.settings.value.tierSoloMinutes,
							},
						},
						null,
						2,
					),
					"utf8",
				),
			]);
			fs.writeFileSync(settingsPath, bomPayload);

			const reloaded = createOlympiadStores(dataDir).loadAll();
			assert.equal(reloaded.settings.revision, 3);
			assert.equal(reloaded.settings.value.defaultTrack, "IAIO");
			assert.deepEqual(reloaded.recoveryNotices, []);
			assert.equal(
				fs.readdirSync(dataDir).some((name) => name.includes(".corrupt-")),
				false,
			);
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("detects revision conflicts and rejects invalid payloads without touching disk", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();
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

	test("quarantines corrupt primary and restores atomically from valid .bak with a non-silent recovery notice", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();
			stores.settings.write(initial.settings.revision, {
				defaultTrack: "IPhO",
				tierSoloMinutes: { T1: 15, T2: 35, T3: 60, T4: 150, T5: 240 },
			});
			// Write a second time so .bak holds revision 2 (IPhO, T1: 15).
			stores.settings.write(2, {
				defaultTrack: "IOI",
				tierSoloMinutes: { T1: 20, T2: 35, T3: 60, T4: 150, T5: 240 },
			});

			const settingsPath = path.join(dataDir, "settings.json");
			const corruptBytes = Buffer.from("{ corrupt settings payload !!!", "utf8");
			fs.writeFileSync(settingsPath, corruptBytes);

			const recoveredStores = createOlympiadStores(dataDir);
			const loaded = recoveredStores.loadAll();
			assert.equal(loaded.settings.revision, 2);
			assert.equal(loaded.settings.value.defaultTrack, "IPhO");
			assert.equal(loaded.settings.value.tierSoloMinutes.T1, 15);
			assert.equal(loaded.recoveryNotices.length, 1);

			const quarantineFiles = fs
				.readdirSync(dataDir)
				.filter((name) => name.startsWith("settings.json.corrupt-"));
			assert.equal(quarantineFiles.length, 1);
			const quarantineFile = quarantineFiles[0]!;
			assert.deepEqual(fs.readFileSync(path.join(dataDir, quarantineFile)), corruptBytes);
			assert.match(loaded.recoveryNotices[0]!, /settings\.json/);
			assert.match(loaded.recoveryNotices[0]!, /settings\.json\.bak/);
			assert.ok(loaded.recoveryNotices[0]!.includes(quarantineFile));

			const restoredPrimary = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
			assert.equal(restoredPrimary.revision, 2);
			assert.equal(restoredPrimary.value.defaultTrack, "IPhO");

			const freshAfterRestart = createOlympiadStores(dataDir).loadAll();
			assert.deepEqual(freshAfterRestart.recoveryNotices, []);
			assert.equal(freshAfterRestart.settings.value.defaultTrack, "IPhO");
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("quarantines deduplicated copy and fails closed on corrupt store without valid .bak (or corrupt .bak), blocking writes", () => {
		const storeNames = ["syllabus.json", "settings.json", "tasks.json", "attempts.json"] as const;

		for (const corruptFile of storeNames) {
			const dataDir = makeTempDir();
			try {
				const stores = createOlympiadStores(dataDir);
				stores.loadAll();

				const targetPath = path.join(dataDir, corruptFile);
				const corruptBytes = "{ not valid json !!!";
				fs.writeFileSync(targetPath, corruptBytes, "utf8");

				let firstQuarantine: string | undefined;
				assert.throws(
					() => stores.loadAll(),
					(error: unknown) => {
						if (!(error instanceof StoreCorruptError)) return false;
						firstQuarantine = error.quarantineFile;
						return (
							error.code === "CORRUPT_STORE" &&
							error.fileName === corruptFile &&
							error.hasBackup === false &&
							Boolean(error.quarantineFile) &&
							error.message.includes(corruptFile) &&
							error.message.includes(error.quarantineFile!) &&
							/unchanged/i.test(error.message)
						);
					},
				);

				// Repeated reads must deduplicate quarantine files instead of multiplying them.
				assert.throws(
					() => stores.loadAll(),
					(error: unknown) =>
						error instanceof StoreCorruptError &&
						error.code === "CORRUPT_STORE" &&
						error.quarantineFile === firstQuarantine,
				);

				const quarantineFiles = fs
					.readdirSync(dataDir)
					.filter((name) => name.startsWith(`${corruptFile}.corrupt-`));
				assert.equal(quarantineFiles.length, 1, `repeated reads must create only one quarantine file for ${corruptFile}`);
				assert.equal(fs.readFileSync(path.join(dataDir, quarantineFiles[0]!), "utf8"), corruptBytes);
				assert.equal(
					fs.readFileSync(targetPath, "utf8"),
					corruptBytes,
					`corrupt ${corruptFile} must remain untouched on disk`,
				);

				if (corruptFile === "settings.json") {
					// Corrupt .bak must also fail closed and block writes without restoring.
					fs.writeFileSync(`${targetPath}.bak`, "{ also corrupt bak", "utf8");
					assert.throws(
						() => stores.settings.write(1, defaultSettings()),
						(error: unknown) =>
							error instanceof StoreCorruptError &&
							error.code === "CORRUPT_STORE" &&
							error.hasBackup === true &&
							error.quarantineFile === firstQuarantine,
					);
					assert.equal(
						fs.readFileSync(targetPath, "utf8"),
						corruptBytes,
						"corrupt settings.json must remain untouched when .bak is also corrupt",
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
				() => stores.loadAll(),
				(error: unknown) => error instanceof StoreCorruptError && error.fileName === "syllabus.json",
			);
			assert.equal(
				fs.existsSync(path.join(failEarlyDir, "settings.json")),
				false,
				"loadAll must fail closed before writing missing sibling stores when another store is corrupt",
			);
		} finally {
			cleanupDir(failEarlyDir);
		}
	});

	test("never downgrades unsupported schema versions to .bak, never quarantines them, and leaves files unchanged", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();
			// Create a valid sibling .bak for syllabus.json.
			stores.syllabus.write(initial.syllabus.revision, initial.syllabus.value);
			assert.equal(fs.existsSync(path.join(dataDir, "syllabus.json.bak")), true);

			const targetPath = path.join(dataDir, "syllabus.json");
			const futureEnvelope = JSON.stringify({ version: 99, revision: 1, value: initial.syllabus.value });
			fs.writeFileSync(targetPath, futureEnvelope, "utf8");

			assert.throws(
				() => stores.syllabus.read(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "UNSUPPORTED_VERSION" &&
					error.fileName === "syllabus.json" &&
					error.hasBackup === true &&
					error.quarantineFile === undefined &&
					error.message.includes("99") &&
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
				"unsupported schema file must remain byte-for-byte unchanged even when valid .bak exists",
			);
			assert.equal(
				fs.readdirSync(dataDir).some((name) => name.includes(".corrupt-")),
				false,
				"unsupported future schema version must never be quarantined",
			);
		} finally {
			cleanupDir(dataDir);
		}
	});

	test("seedMissingStoresSafely is idempotent, uses saved tier budgets, and fails closed without creating missing siblings when any store is corrupt", () => {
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
				tierSoloMinutes: { T1: 15, T2: 30, T3: 75, T4: 135, T5: 210 },
			};
			stores.settings.write(1, updatedSettings);

			// Delete syllabus.json while all remaining existing stores are valid -> seeded using saved T1: 15!
			fs.unlinkSync(path.join(dataDir, "syllabus.json"));
			stores.seedMissingStoresSafely();
			assert.equal(stores.syllabus.read()?.value.IMO[0]?.children[0]?.soloMinutes, 15);

			// Corrupt syllabus.json (no .bak) and delete tasks.json + attempts.json -> must fail closed and write NO missing siblings!
			const corruptBytes = "corrupt-syllabus-payload";
			fs.writeFileSync(path.join(dataDir, "syllabus.json"), corruptBytes, "utf8");
			fs.unlinkSync(path.join(dataDir, "tasks.json"));
			fs.unlinkSync(path.join(dataDir, "attempts.json"));

			assert.throws(
				() => stores.seedMissingStoresSafely(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "CORRUPT_STORE" &&
					error.fileName === "syllabus.json",
			);
			assert.equal(stores.settings.read()?.revision, 2, "existing valid store must stay untouched");
			assert.equal(
				fs.readFileSync(path.join(dataDir, "syllabus.json"), "utf8"),
				corruptBytes,
				"existing corrupt store must stay untouched",
			);
			assert.equal(
				fs.existsSync(path.join(dataDir, "tasks.json")),
				false,
				"missing tasks.json must NOT be created when an existing store is unrecoverably corrupt",
			);
			assert.equal(
				fs.existsSync(path.join(dataDir, "attempts.json")),
				false,
				"missing attempts.json must NOT be created when an existing store is unrecoverably corrupt",
			);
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

	test("keeps drafts.json lazy on fresh boot, persists drafts across restarts, recovers corrupt drafts from .bak, and fails closed without .bak", () => {
		const dataDir = makeTempDir();
		try {
			const stores = createOlympiadStores(dataDir);
			const initial = stores.loadAll();
			assert.equal(initial.drafts.revision, 0);
			assert.equal(fs.existsSync(path.join(dataDir, "drafts.json")), false);

			const requestHash = computeParserRequestHash({
				preferredTrackId: "IPhO",
				sourceKind: "curated_external",
				originFormat: "pdf",
				rawStatementMarkdown: "Part A.1: Derive the equilibrium angle.",
				model: { provider: "openai", id: "gpt-5-mini" },
			});
			const draft1: StoredParserDraftRecord = {
				id: "draft-1",
				targetTaskId: "task-draft-1",
				requestId: "req-draft-1",
				requestHash,
				status: "queued",
				preferredTrackId: "IPhO",
				sourceKind: "curated_external",
				originFormat: "pdf",
				rawStatementMarkdown: "Part A.1: Derive the equilibrium angle.",
				diagrams: [],
				spoilerVault: { referenceSolution: "Balance torques around the pivot." },
				createdAt: "2026-12-22T10:00:00.000Z",
				updatedAt: "2026-12-22T10:00:00.000Z",
			};

			const saved1 = stores.drafts.write(0, [draft1]);
			assert.equal(saved1.revision, 1);
			assert.equal(fs.existsSync(path.join(dataDir, "drafts.json")), true);

			const saved2 = stores.drafts.write(1, [{ ...draft1, status: "running", updatedAt: "2026-12-22T10:01:00.000Z" }]);
			assert.equal(saved2.revision, 2);
			assert.equal(fs.existsSync(path.join(dataDir, "drafts.json.bak")), true);

			const reloaded = createOlympiadStores(dataDir).loadAll();
			assert.equal(reloaded.drafts.revision, 2);
			assert.equal(reloaded.drafts.value[0]?.status, "running");
			assert.equal(reloaded.drafts.value[0]?.spoilerVault?.referenceSolution, "Balance torques around the pivot.");

			fs.writeFileSync(path.join(dataDir, "drafts.json"), "{ broken drafts json", "utf8");
			const recovered = createOlympiadStores(dataDir).loadAll();
			assert.equal(recovered.drafts.revision, 1);
			assert.equal(recovered.drafts.value[0]?.status, "queued");
			assert.equal(recovered.recoveryNotices.length, 1);
			assert.match(recovered.recoveryNotices[0]!, /drafts\.json.*drafts\.json\.bak/);
		} finally {
			cleanupDir(dataDir);
		}

		const failClosedDir = makeTempDir();
		try {
			fs.writeFileSync(path.join(failClosedDir, "drafts.json"), "{ corrupt drafts", "utf8");
			const stores = createOlympiadStores(failClosedDir);
			assert.throws(
				() => stores.loadAll(),
				(error: unknown) =>
					error instanceof StoreCorruptError &&
					error.code === "CORRUPT_STORE" &&
					error.fileName === "drafts.json",
			);
			assert.equal(fs.existsSync(path.join(failClosedDir, "settings.json")), false);
			assert.equal(fs.existsSync(path.join(failClosedDir, "tasks.json")), false);
		} finally {
			cleanupDir(failClosedDir);
		}
	});

	test("loads legacy settings.json without modelOverrides cleanly", () => {
		const dataDir = makeTempDir();
		try {
			const legacyPayload = {
				version: 1,
				revision: 4,
				value: {
					defaultTrack: "IOI",
					tierSoloMinutes: { T1: 20, T2: 35, T3: 60, T4: 150, T5: 240 },
				},
			};
			fs.writeFileSync(path.join(dataDir, "settings.json"), `${JSON.stringify(legacyPayload, null, 2)}\n`, "utf8");

			const loaded = createOlympiadStores(dataDir).loadAll();
			assert.equal(loaded.settings.revision, 4);
			assert.equal(loaded.settings.value.defaultTrack, "IOI");
			assert.equal(loaded.settings.value.modelOverrides, undefined);
			assert.equal(loaded.settings.value.localVerifier?.enabled, false);
			assert.equal(loaded.settings.value.localVerifier?.approvalMode, "confirm");
			assert.equal(loaded.settings.value.localVerifier?.pythonExecutable, "python");
			assert.equal(loaded.settings.value.localVerifier?.gppExecutable, "g++");
			assert.equal(loaded.settings.value.localVerifier?.timeoutMs, 30_000);
			assert.equal(loaded.settings.value.localVerifier?.stdoutCapBytes, 65_536);
			assert.equal(loaded.settings.value.localVerifier?.stderrCapBytes, 65_536);
			assert.deepEqual(loaded.recoveryNotices, []);
		} finally {
			cleanupDir(dataDir);
		}
	});
});
