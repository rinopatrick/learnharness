import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import type {
	GraphSnapshot,
	PluginBackendContext,
	PluginCleanup,
	PluginWorkerService,
} from "learnharness-plugin-api";
import { activate, type BackendClock } from "../src/backend.ts";
import type {
	AddAttemptAttachmentOutput,
	AddAttemptObservationOutput,
	AttemptMutationOutput,
	CompleteAttemptOutput,
	ConfirmTaskSpoilerUnlockOutput,
	CreateTaskOutput,
	GetAttemptOutput,
	RequestTaskSpoilerUnlockOutput,
	StartAttemptOutput,
	StudioState,
} from "../src/protocol.ts";
import { VersionConflictError } from "../src/storage.ts";

const T0_ISO = "2026-12-22T10:00:00.000Z";
const MINUTE_MS = 60_000;
const PNG_1X1_DATA_URI =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const JPEG_TINY_DATA_URI = "data:image/jpeg;base64,/9j/4AAQSkZJ";
const SECRET_SOLUTION = "SPOILER_SOLO_TEST_REFERENCE_PROOF_448811";
const SECRET_SCHEME = "SPOILER_SOLO_TEST_MARKING_SCHEME_992233";

class FakeClock implements BackendClock {
	private currentMs: number;

	constructor(initialIso = T0_ISO) {
		this.currentMs = Date.parse(initialIso);
	}

	nowMs(): number {
		return this.currentMs;
	}

	nowIso(): string {
		return new Date(this.currentMs).toISOString();
	}

	advanceMinutes(minutes: number): void {
		this.currentMs += minutes * MINUTE_MS;
	}

	advanceMs(deltaMs: number): void {
		this.currentMs += deltaMs;
	}
}

function makeTempDir(prefix = "olympiad-studio-attempts-backend-"): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
}

function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object") {
		Object.freeze(value);
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child);
		}
	}
	return value;
}

function makeEmptyGraph(): GraphSnapshot {
	return deepFreeze({
		nodes: [],
		propositions: [],
		edges: [],
		logicalEdges: [],
		impLinks: [],
		chains: [],
		sessions: {},
		fileSources: {},
		nodeSessions: {},
		clusters: [],
	});
}

function createPoisonedWorkerService(): PluginWorkerService {
	return {
		register: () => () => {},
		list: () => [],
		start() {
			throw new Error("Forbidden workers.start call during Solo Attempt flow");
		},
		get() {
			throw new Error("Forbidden workers.get call during Solo Attempt flow");
		},
		subscribe() {
			throw new Error("Forbidden workers.subscribe call during Solo Attempt flow");
		},
		wait() {
			throw new Error("Forbidden workers.wait call during Solo Attempt flow");
		},
		cancel() {
			throw new Error("Forbidden workers.cancel call during Solo Attempt flow");
		},
		dispose: async () => {},
	};
}

function createHarness(options: { dataDirectory: string; clock: FakeClock }) {
	const controller = new AbortController();
	const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
	const emitted: Array<{ topic: string; data: unknown }> = [];
	const cleanups: PluginCleanup[] = [];

	const ctx: PluginBackendContext = {
		manifest: {
			apiVersion: 1,
			id: "olympiad-studio",
			name: "Olympiad Studio",
			version: "0.1.0",
			minAppVersion: "0.9.0",
			main: "main.js",
			backend: "backend.cjs",
			styles: "styles.css",
		},
		directory: path.resolve(options.dataDirectory, ".."),
		dataDirectory: options.dataDirectory,
		signal: controller.signal,
		cleanup(fn) {
			cleanups.push(fn);
		},
		learning: {
			directory: path.join(os.tmpdir(), "readonly-learning"),
			listSessions: () => [],
			getSession: () => null,
			graph: () => makeEmptyGraph(),
			readGraphFile() {
				throw new Error("Forbidden readGraphFile call during Solo Attempt flow");
			},
		},
		inference: {
			catalog() {
				throw new Error("Forbidden inference.catalog call during Solo Attempt flow");
			},
			stream() {
				throw new Error("Forbidden inference.stream call during Solo Attempt flow");
			},
			complete() {
				throw new Error("Forbidden inference.complete call during Solo Attempt flow");
			},
		},
		agents: new Proxy({} as PluginBackendContext["agents"], {
			get(_target, prop) {
				throw new Error(`Forbidden agents.${String(prop)} access during Solo Attempt flow`);
			},
		}),
		workers: createPoisonedWorkerService(),
		createBackgroundTool() {
			throw new Error("Forbidden createBackgroundTool call");
		},
		registerInstructions() {
			throw new Error("Forbidden registerInstructions call");
		},
		registerTools() {
			throw new Error("Forbidden registerTools call");
		},
		registerQuestionType() {
			throw new Error("Forbidden registerQuestionType call");
		},
		registerProblemType() {
			throw new Error("Forbidden registerProblemType call");
		},
		handle(name, handler) {
			if (handlers.has(name)) throw new Error(`Duplicate handler: ${name}`);
			handlers.set(name, handler);
			return () => {
				handlers.delete(name);
			};
		},
		events: {
			on() {
				return () => {};
			},
			emit(topic, data) {
				if (controller.signal.aborted) return;
				emitted.push({ topic, data });
			},
		},
	};

	const dispose = activate(ctx, { clock: options.clock });

	async function call<T>(name: string, input?: unknown): Promise<T> {
		const handler = handlers.get(name);
		assert.ok(handler, `Expected registered handler "${name}"`);
		return (await handler(input)) as T;
	}

	async function deactivate(): Promise<void> {
		controller.abort();
		dispose();
		for (const fn of cleanups.splice(0).reverse()) {
			await fn();
		}
	}

	return {
		call,
		deactivate,
		emitted,
	};
}

function assertNoSpoilerLeak(payload: unknown): void {
	const serialized = JSON.stringify(payload);
	assert.equal(serialized.includes(SECRET_SOLUTION), false);
	assert.equal(serialized.includes(SECRET_SCHEME), false);
}

describe("Olympiad Studio Solo Attempt backend RPCs", () => {
	test("IOI saves code and samples with notes and timer without using any AI service", async (t) => {
		const dataDirectory = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const first = createHarness({ dataDirectory, clock });
		t.after(() => cleanupDir(dataDirectory));
		const { call } = first;
		const initial = await call<StudioState>("get-state");
		const created = await call<CreateTaskOutput>("create-task", {
			title: "Echo", statement: "Echo one line.", trackId: "IOI", tier: "T3",
			sourceKind: "curated_external", originFormat: "markdown",
			workspaceLinks: { ioiTestdataPath: dataDirectory },
			expectedRevision: initial.revisions.tasks,
		});
		const started = await call<StartAttemptOutput>("start-attempt", {
			taskId: created.task.id, expectedRevision: created.state.revisions.attempts,
		});
		const attemptId = started.attempt.id;
		const expectedRevision = started.state.revisions.attempts;
		const ioiDraft = {
			language: "python", source: "process.stdin.pipe(process.stdout)",
			samples: [{ input: "42", expected: "42" }, { input: "0", expected: "1" }],
		};
		await assert.rejects(call("save-attempt-draft", {
			attemptId, expectedRevision, ioiDraft: { ...ioiDraft, language: "shell" },
		}), /ioiDraft/);
		await call("save-attempt-draft", {
			attemptId, expectedRevision, ioiDraft, notes: "Try zero", scratchpad: "constant space",
		});
		await first.deactivate();
		clock.advanceMinutes(5);
		const second = createHarness({ dataDirectory, clock });
		t.after(second.deactivate);
		const restored = await second.call<GetAttemptOutput>("get-attempt", { attemptId });
		assert.deepEqual(restored.attempt.ioiDraft, ioiDraft);
		assert.equal(restored.attempt.notes, "Try zero");
		assert.equal(restored.attempt.scratchpad, "constant space");
		assert.equal(restored.timerSnapshot.activeTimeMs, 5 * MINUTE_MS);

		const configured = await second.call<StudioState>("get-state");
		assert.equal(configured.settings.localVerifier?.enabled, false);
		await second.call("save-settings", {
			localVerifier: { pythonExecutable: process.execPath },
			expectedRevision: configured.revisions.settings,
		});
		const run = (mode: string, revision: number) => second.call<AttemptMutationOutput>("run-ioi-tests", {
			attemptId, mode, requestId: "test_run", expectedRevision: revision,
			expectedTasksRevision: created.state.revisions.tasks,
		});
		const running = run("sample", restored.attemptsRevision);
		await second.call("save-attempt-draft", {
			attemptId, expectedRevision: restored.attemptsRevision, notes: "Remember empty input",
		});
		const sample = await running;
		assert.equal(sample.attempt.notes, "Remember empty input");
		assert.deepEqual(sample.attempt.ioiRuns?.[0]?.cases.map((c) => c.passed), [true, false]);
		await assert.rejects(run("sample", restored.attemptsRevision), VersionConflictError);
		fs.writeFileSync(path.join(dataDirectory, "01.in"), "12\n");
		fs.writeFileSync(path.join(dataDirectory, "01.ans"), "12");
		const local = await run("local", sample.state.revisions.attempts);
		assert.equal(local.attempt.ioiRuns?.[1]?.cases[0]?.passed, true);
		assert.ok(local.attempt.ioiRuns?.every((r) => r.cases.every((c) => c.elapsedMs > 0)));
		const revised = await second.call<AttemptMutationOutput>("save-attempt-draft", {
			attemptId, expectedRevision: local.state.revisions.attempts,
			ioiDraft: { ...ioiDraft, samples: [{ input: "", expected: "" }] },
		});
		assert.deepEqual(revised.attempt.ioiRuns?.map((r) => r.stale), [true, false]);
		const changed = await second.call<AttemptMutationOutput>("save-attempt-draft", {
			attemptId, expectedRevision: revised.state.revisions.attempts,
			ioiDraft: { ...ioiDraft, source: "setInterval(() => {}, 1000)" },
		});
		const pending = run("sample", changed.state.revisions.attempts);
		const cancelled = (requestId: string) => second.call<{ cancelled: boolean }>(
			"cancel-ioi-tests", { attemptId, requestId },
		);
		await assert.rejects(run("sample", changed.state.revisions.attempts), /in progress/);
		assert.equal((await cancelled("wrong_id")).cancelled, false);
		assert.equal((await cancelled("test_run")).cancelled, true);
		await assert.rejects(pending, { name: "AbortError" });
		const saved = await second.call<GetAttemptOutput>("get-attempt", { attemptId });
		assert.equal(saved.attemptsRevision, changed.state.revisions.attempts);
		assert.deepEqual(saved.attempt.ioiRuns?.map((r) => r.stale), [true, true]);
		assert.match(saved.attempt.ioiRuns![0]!.disclaimer, /machine-dependent.*Online Judge.*TL\/ML/);
		assert.deepEqual(fs.readdirSync(path.join(dataDirectory, "local-verifier-runs")), []);
		await second.call("update-task", {
			taskId: created.task.id, expectedRevision: created.state.revisions.tasks, workspaceLinks: null,
		});
		await assert.rejects(run("stress", saved.attemptsRevision), VersionConflictError);
	});

	test("a sample result that used a grader becomes outdated when the testdata directory changes", async (t) => {
		const dataDirectory = makeTempDir();
		const testdata = makeTempDir();
		fs.writeFileSync(path.join(testdata, "grader.cpp"), "");
		const harness = createHarness({ dataDirectory, clock: new FakeClock(T0_ISO) });
		t.after(async () => {
			await harness.deactivate();
			cleanupDir(dataDirectory);
			cleanupDir(testdata);
		});
		const { call } = harness;
		const state = await call<StudioState>("get-state");
		await call("save-settings", {
			localVerifier: { gppExecutable: process.execPath }, expectedRevision: state.revisions.settings,
		});
		const node = state.syllabi.IOI[0]!;
		const { task, state: withTask } = await call<CreateTaskOutput>("create-task", {
			trackId: "IOI", tier: node.tier, title: "Nile", statement: "Implement calculate_costs.",
			syllabusNodeIds: [node.id], sourceKind: "curated_external", originFormat: "markdown",
			workspaceLinks: { ioiTestdataPath: testdata }, expectedRevision: state.revisions.tasks,
		});
		const started = await call<StartAttemptOutput>("start-attempt", {
			taskId: task.id, expectedRevision: withTask.revisions.attempts,
		});
		const attemptId = started.attempt.id;
		const drafted = await call<AttemptMutationOutput>("save-attempt-draft", {
			attemptId, expectedRevision: started.state.revisions.attempts,
			ioiDraft: {
				language: "cpp", samples: [{ input: "console.log(1)", expected: "1" }],
				source: "require('node:fs').copyFileSync(process.execPath, process.argv[process.argv.indexOf('-o') + 1]);",
			},
		});
		const run = await call<AttemptMutationOutput>("run-ioi-tests", {
			attemptId, mode: "sample", requestId: "grader_run", expectedRevision: drafted.state.revisions.attempts,
		});
		assert.deepEqual(run.attempt.ioiRuns?.map((r) => [r.stale, r.cases[0]?.passed]), [[false, true]]);
		await call("update-task", {
			taskId: task.id, expectedRevision: withTask.revisions.tasks, workspaceLinks: null,
		});
		const reread = await call<GetAttemptOutput>("get-attempt", { attemptId });
		assert.deepEqual(reread.attempt.ioiRuns?.map((r) => r.stale), [true]);
	});

	test("enters silent solo stage with zero AI calls, enforces provenance and single active attempt per task, and never leaks spoilerVault", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const harness = createHarness({ dataDirectory: dataDir, clock });
		try {
			const s0 = await harness.call<StudioState>("get-state");
			assert.equal(s0.serverNow, T0_ISO);

			const lockedTask = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "IMO 2024 Functional Equation",
				statement: "Find all functions $f: \\mathbb{R} \\to \\mathbb{R}$ satisfying the Cauchy variant.",
				syllabusNodeIds: ["imo-alg-func"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 90,
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: s0.revisions.tasks,
			});

			const unlockedTaskCreated = await harness.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "IMO Shortlist Divisibility",
				statement: "Prove $p \\mid a^p - a$ for prime $p$.",
				syllabusNodeIds: ["imo-nt-mod"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 45,
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: lockedTask.state.revisions.tasks,
			});

			const unlockReq = await harness.call<RequestTaskSpoilerUnlockOutput>(
				"request-task-spoiler-unlock",
				{
					taskId: unlockedTaskCreated.task.id,
					expectedRevision: unlockedTaskCreated.state.revisions.tasks,
				},
			);
			const unlockedConfirm = await harness.call<ConfirmTaskSpoilerUnlockOutput>(
				"confirm-task-spoiler-unlock",
				{
					taskId: unlockedTaskCreated.task.id,
					unlockToken: unlockReq.unlockToken,
					acknowledged: true,
					expectedRevision: unlockedTaskCreated.state.revisions.tasks,
				},
			);
			assert.equal(unlockedConfirm.task.spoilerLock.state, "unlocked");

			const blindStart = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: lockedTask.task.id,
				notes: "Starting cold with no hints",
				expectedRevision: unlockedConfirm.state.revisions.attempts,
			});
			assert.equal(blindStart.attempt.stage, "solo");
			assert.equal(blindStart.attempt.status, "in_progress");
			assert.equal(blindStart.attempt.outcome, "in_progress");
			assert.equal(blindStart.attempt.provenance, "blind_solo");
			assert.equal(blindStart.attempt.timer.strictTimed, false);
			assert.equal(blindStart.attempt.timer.state, "running");
			assert.equal(blindStart.attempt.timer.budgetMinutes, 90);
			assert.equal(blindStart.attempt.createdAt, T0_ISO);
			assert.equal(blindStart.serverNow, T0_ISO);
			assert.equal(blindStart.state.serverNow, T0_ISO);
			assert.equal(blindStart.task.status, "in_progress");
			assert.deepEqual(harness.emitted.at(-1), {
				topic: "changed",
				data: {
					kind: "attempts",
					trackId: "IMO",
					taskId: lockedTask.task.id,
					attemptId: blindStart.attempt.id,
				},
			});
			assertNoSpoilerLeak(blindStart);

			const attemptsDiskBeforeDup = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			await assert.rejects(
				() =>
					harness.call("start-attempt", {
						taskId: lockedTask.task.id,
						expectedRevision: blindStart.state.revisions.attempts,
					}),
				/already has an in-progress attempt/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), attemptsDiskBeforeDup);

			const reAttemptStart = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: unlockedTaskCreated.task.id,
				expectedRevision: blindStart.state.revisions.attempts,
			});
			assert.equal(reAttemptStart.attempt.stage, "solo");
			assert.equal(reAttemptStart.attempt.provenance, "re_attempt_after_solution");
			assert.equal(reAttemptStart.attempt.timer.budgetMinutes, 45);
			assertNoSpoilerLeak(reAttemptStart);

			let rev = reAttemptStart.state.revisions.attempts;
			const fetchedBlind = await harness.call<GetAttemptOutput>("get-attempt", {
				attemptId: blindStart.attempt.id,
			});
			assert.equal(fetchedBlind.attempt.id, blindStart.attempt.id);
			assert.equal(fetchedBlind.attemptsRevision, rev);
			assert.equal(fetchedBlind.serverNow, T0_ISO);
			assertNoSpoilerLeak(fetchedBlind);

			const fetchedUnlocked = await harness.call<GetAttemptOutput>("get-attempt", {
				attemptId: reAttemptStart.attempt.id,
			});
			assert.equal(fetchedUnlocked.attempt.provenance, "re_attempt_after_solution");
			assertNoSpoilerLeak(fetchedUnlocked);

			clock.advanceMinutes(3);
			const saved = await harness.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: blindStart.attempt.id,
				scratchpad: "Test $f(0) = 0$ substitution.",
				expectedRevision: rev,
			});
			rev = saved.state.revisions.attempts;
			assertNoSpoilerLeak(saved);

			const addedObs = await harness.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: blindStart.attempt.id,
				kind: "observation",
				text: "Setting y = 0 collapses the RHS.",
				expectedRevision: rev,
			});
			rev = addedObs.state.revisions.attempts;
			assertNoSpoilerLeak(addedObs);

			const addedAtt = await harness.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId: blindStart.attempt.id,
				kind: "sketch",
				src: PNG_1X1_DATA_URI,
				mimeType: "image/png",
				caption: "Sign table",
				expectedRevision: rev,
			});
			rev = addedAtt.state.revisions.attempts;
			assertNoSpoilerLeak(addedAtt);

			const removedObs = await harness.call<AttemptMutationOutput>("remove-attempt-observation", {
				attemptId: blindStart.attempt.id,
				observationId: addedObs.observation.id,
				expectedRevision: rev,
			});
			rev = removedObs.state.revisions.attempts;
			assertNoSpoilerLeak(removedObs);

			const removedAtt = await harness.call<AttemptMutationOutput>("remove-attempt-attachment", {
				attemptId: blindStart.attempt.id,
				attachmentId: addedAtt.attachment.id,
				expectedRevision: rev,
			});
			rev = removedAtt.state.revisions.attempts;
			assertNoSpoilerLeak(removedAtt);

			const paused = await harness.call<AttemptMutationOutput>("pause-attempt", {
				attemptId: blindStart.attempt.id,
				expectedRevision: rev,
			});
			rev = paused.state.revisions.attempts;
			assertNoSpoilerLeak(paused);

			const resumed = await harness.call<AttemptMutationOutput>("resume-attempt", {
				attemptId: blindStart.attempt.id,
				expectedRevision: rev,
			});
			rev = resumed.state.revisions.attempts;
			assertNoSpoilerLeak(resumed);

			const completed = await harness.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: blindStart.attempt.id,
				outcome: "solved",
				hintsUsed: 0,
				expectedRevision: rev,
			});
			assertNoSpoilerLeak(completed);
			assert.equal(completed.task.status, "blind_solo_solved");

			const followUp = await harness.call<StartAttemptOutput>("start-attempt", {
				taskId: lockedTask.task.id,
				expectedRevision: completed.state.revisions.attempts,
			});
			assert.equal(followUp.attempt.provenance, "blind_solo");
			assert.equal(followUp.attempt.stage, "solo");
		} finally {
			await harness.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("persists Flexible Pause/Resume active vs wall time, draft, and observations across simulated backend restarts", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const first = createHarness({ dataDirectory: dataDir, clock });
		let attemptId = "";
		let expectedRev = 0;

		try {
			const s0 = await first.call<StudioState>("get-state");
			const created = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "IMO Combinatorics Invariant",
				statement: "Prove the monovariant strictly decreases.",
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 60,
				expectedRevision: s0.revisions.tasks,
			});

			const started = await first.call<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				expectedRevision: created.state.revisions.attempts,
			});
			attemptId = started.attempt.id;
			expectedRev = started.state.revisions.attempts;

			clock.advanceMinutes(10);
			const saved = await first.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId,
				scratchpad: "Define $\\Phi(S) = \\sum_{i=1}^n w_i x_i$.",
				expectedRevision: expectedRev,
			});
			const obs = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId,
				kind: "hypothesis",
				text: "Weights $w_i = 2^i$ force strict drop on every swap.",
				expectedRevision: saved.state.revisions.attempts,
			});
			assert.equal(obs.observation.activeTimeMsAtLog, 10 * MINUTE_MS);

			clock.advanceMinutes(5);
			const paused = await first.call<AttemptMutationOutput>("pause-attempt", {
				attemptId,
				expectedRevision: obs.state.revisions.attempts,
			});
			assert.equal(paused.attempt.timer.state, "paused");
			assert.equal(paused.attempt.timer.activeTimeMs, 15 * MINUTE_MS);
			assert.equal(paused.timerSnapshot.paused, true);
			assert.equal(paused.timerSnapshot.activeTimeMs, 15 * MINUTE_MS);
			assert.equal(paused.timerSnapshot.wallTimeMs, 15 * MINUTE_MS);
			assert.equal(paused.timerSnapshot.canPause, false);
			assert.equal(paused.timerSnapshot.canResume, true);
		} finally {
			await first.deactivate();
		}

		clock.advanceMinutes(45);
		const second = createHarness({ dataDirectory: dataDir, clock });
		try {
			const stateAfterRestart = await second.call<StudioState>("get-state");
			assert.equal(stateAfterRestart.serverNow, clock.nowIso());
			const stateAttempt = stateAfterRestart.attempts.find((entry) => entry.id === attemptId);
			assert.ok(stateAttempt);
			assert.equal(stateAttempt.timer.state, "paused");
			assert.equal(stateAttempt.scratchpad, "Define $\\Phi(S) = \\sum_{i=1}^n w_i x_i$.");
			assert.equal(stateAttempt.observations.length, 1);

			const pausedRead = await second.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(pausedRead.timerSnapshot.paused, true);
			assert.equal(pausedRead.timerSnapshot.activeTimeMs, 15 * MINUTE_MS);
			assert.equal(pausedRead.timerSnapshot.wallTimeMs, 60 * MINUTE_MS);
			assert.equal(pausedRead.timerSnapshot.remainingMs, 45 * MINUTE_MS);
			assert.equal(pausedRead.timerSnapshot.overtimeMs, 0);
			assert.equal(pausedRead.timerSnapshot.budgetElapsed, false);
			assert.equal(pausedRead.attempt.scratchpad, "Define $\\Phi(S) = \\sum_{i=1}^n w_i x_i$.");
			assert.equal(
				pausedRead.attempt.observations[0]?.text,
				"Weights $w_i = 2^i$ force strict drop on every swap.",
			);

			const resumed = await second.call<AttemptMutationOutput>("resume-attempt", {
				attemptId,
				expectedRevision: pausedRead.attemptsRevision,
			});
			assert.equal(resumed.attempt.timer.state, "running");
			assert.equal(resumed.attempt.timer.activeTimeMs, 15 * MINUTE_MS);
			assert.equal(resumed.attempt.timer.wallTimeMs, 60 * MINUTE_MS);
			assert.equal(resumed.attempt.timer.lastResumedAt, clock.nowIso());
			assert.equal(resumed.timerSnapshot.canPause, true);
			assert.equal(resumed.timerSnapshot.canResume, false);
		} finally {
			await second.deactivate();
		}

		clock.advanceMinutes(10);
		const third = createHarness({ dataDirectory: dataDir, clock });
		try {
			const runningRead = await third.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(runningRead.timerSnapshot.state, "running");
			assert.equal(runningRead.timerSnapshot.paused, false);
			assert.equal(runningRead.timerSnapshot.activeTimeMs, 25 * MINUTE_MS);
			assert.equal(runningRead.timerSnapshot.wallTimeMs, 70 * MINUTE_MS);

			clock.advanceMinutes(5);
			const completed = await third.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId,
				outcome: "solved",
				hintsUsed: 0,
				expectedRevision: runningRead.attemptsRevision,
			});
			assert.equal(completed.attempt.status, "completed");
			assert.equal(completed.attempt.stage, "completed");
			assert.equal(completed.attempt.outcome, "solved");
			assert.equal(completed.attempt.timer.state, "stopped");
			assert.equal(completed.attempt.timer.activeTimeMs, 30 * MINUTE_MS);
			assert.equal(completed.attempt.timer.wallTimeMs, 75 * MINUTE_MS);
			assert.equal(completed.attempt.timer.lastResumedAt, null);
			assert.equal(completed.attempt.timer.pausedAt, null);
			assert.equal(completed.attempt.timer.wallEndAt, clock.nowIso());
			assert.equal(completed.timerSnapshot.activeTimeMs, 30 * MINUTE_MS);
			assert.equal(completed.timerSnapshot.wallTimeMs, 75 * MINUTE_MS);

			clock.advanceMinutes(20);
			const frozenRead = await third.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(frozenRead.timerSnapshot.state, "stopped");
			assert.equal(frozenRead.timerSnapshot.activeTimeMs, 30 * MINUTE_MS);
			assert.equal(frozenRead.timerSnapshot.wallTimeMs, 75 * MINUTE_MS);
		} finally {
			await third.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("enforces Strict Timed pause/resume lockout and persists overtime and budget expiry across restart", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const first = createHarness({ dataDirectory: dataDir, clock });
		let attemptId = "";

		try {
			const s0 = await first.call<StudioState>("get-state");
			const created = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "IPhO Strict Timed Mock",
				statement: "Solve under strict exam timing.",
				sourceKind: "curated_external",
				originFormat: "manual",
				soloMinutes: 120,
				expectedRevision: s0.revisions.tasks,
			});

			const started = await first.call<StartAttemptOutput>("start-attempt", {
				taskId: created.task.id,
				strictTimed: true,
				budgetMinutes: 20,
				expectedRevision: created.state.revisions.attempts,
			});
			attemptId = started.attempt.id;
			assert.equal(started.attempt.timer.strictTimed, true);
			assert.equal(started.attempt.timer.state, "running");
			assert.equal(started.attempt.timer.budgetMinutes, 20);
			assert.equal(started.timerSnapshot.canPause, false);
			assert.equal(started.timerSnapshot.canResume, false);
			assert.equal(started.timerSnapshot.budgetMs, 20 * MINUTE_MS);
			assert.equal(started.timerSnapshot.budgetElapsed, false);
			assert.equal(started.timerSnapshot.overtimeMs, 0);

			clock.advanceMinutes(12);
			const diskBeforeLockout = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			const emittedBeforeLockout = first.emitted.length;

			await assert.rejects(
				() =>
					first.call("pause-attempt", {
						attemptId,
						expectedRevision: started.state.revisions.attempts,
					}),
				/Strict Timed/i,
			);
			await assert.rejects(
				() =>
					first.call("resume-attempt", {
						attemptId,
						expectedRevision: started.state.revisions.attempts,
					}),
				/Strict Timed/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeLockout);
			assert.equal(first.emitted.length, emittedBeforeLockout);

			const beforeBudget = await first.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(beforeBudget.timerSnapshot.activeTimeMs, 12 * MINUTE_MS);
			assert.equal(beforeBudget.timerSnapshot.remainingMs, 8 * MINUTE_MS);
			assert.equal(beforeBudget.timerSnapshot.overtimeMs, 0);
			assert.equal(beforeBudget.timerSnapshot.budgetElapsed, false);
		} finally {
			await first.deactivate();
		}

		clock.advanceMinutes(13);
		const second = createHarness({ dataDirectory: dataDir, clock });
		try {
			const overtimeRead = await second.call<GetAttemptOutput>("get-attempt", { attemptId });
			assert.equal(overtimeRead.timerSnapshot.strictTimed, true);
			assert.equal(overtimeRead.timerSnapshot.canPause, false);
			assert.equal(overtimeRead.timerSnapshot.canResume, false);
			assert.equal(overtimeRead.timerSnapshot.activeTimeMs, 25 * MINUTE_MS);
			assert.equal(overtimeRead.timerSnapshot.wallTimeMs, 25 * MINUTE_MS);
			assert.equal(overtimeRead.timerSnapshot.remainingMs, 0);
			assert.equal(overtimeRead.timerSnapshot.overtimeMs, 5 * MINUTE_MS);
			assert.equal(overtimeRead.timerSnapshot.budgetElapsed, true);

			const completed = await second.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId,
				outcome: "partial",
				hintsUsed: 0,
				expectedRevision: overtimeRead.attemptsRevision,
			});
			assert.equal(completed.attempt.status, "completed");
			assert.equal(completed.attempt.timer.strictTimed, true);
			assert.equal(completed.attempt.timer.state, "stopped");
			assert.equal(completed.attempt.timer.activeTimeMs, 25 * MINUTE_MS);
			assert.equal(completed.attempt.timer.wallTimeMs, 25 * MINUTE_MS);
			assert.equal(completed.timerSnapshot.overtimeMs, 5 * MINUTE_MS);
			assert.equal(completed.timerSnapshot.budgetElapsed, true);
		} finally {
			await second.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("persists LaTeX scratchpad, observations, CSP-safe media attachments, and IPhO per-subpart answers across restart with atomic completion flush", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const first = createHarness({ dataDirectory: dataDir, clock });
		let iphoAttemptId = "";
		let imoAttemptId = "";
		let keptObsIds: string[] = [];
		let keptAttIds: string[] = [];

		try {
			const s0 = await first.call<StudioState>("get-state");
			const iphoTask = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IPhO",
				tier: "T4",
				title: "IPhO Coupled Oscillator and Waveguide",
				statement: "Analyze the mechanical and electromagnetic subparts.",
				subparts: [
					{ id: "part-a1", label: "A.1", prompt: "Find normal frequency $\\omega_1$.", maxPoints: 3 },
					{ id: "part-a2", label: "A.2", prompt: "Find beat period $T_b$.", maxPoints: 3 },
					{ id: "part-b1", label: "B.1", prompt: "Compute cutoff wavelength $\\lambda_c$.", maxPoints: 4 },
				],
				syllabusNodeIds: ["ipho-mech-cons", "ipho-em-stat"],
				sourceKind: "curated_external",
				originFormat: "pdf",
				soloMinutes: 150,
				expectedRevision: s0.revisions.tasks,
			});

			const imoTask = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T3",
				title: "IMO Gaussian Integral Lemma",
				statement: "Evaluate the real integral cleanly.",
				syllabusNodeIds: ["imo-alg-ineq"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 60,
				expectedRevision: iphoTask.state.revisions.tasks,
			});

			const iphoStart = await first.call<StartAttemptOutput>("start-attempt", {
				taskId: iphoTask.task.id,
				expectedRevision: imoTask.state.revisions.attempts,
			});
			iphoAttemptId = iphoStart.attempt.id;

			const imoStart = await first.call<StartAttemptOutput>("start-attempt", {
				taskId: imoTask.task.id,
				expectedRevision: iphoStart.state.revisions.attempts,
			});
			imoAttemptId = imoStart.attempt.id;

			let rev = imoStart.state.revisions.attempts;

			clock.advanceMinutes(4);
			const latexScratchpad = "Gaussian reference: $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$.";
			const savedScratch = await first.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: iphoAttemptId,
				scratchpad: latexScratchpad,
				notes: "Dimensional check passes for A.1.",
				expectedRevision: rev,
			});
			rev = savedScratch.state.revisions.attempts;

			const obs1 = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: iphoAttemptId,
				kind: "observation",
				text: "Symmetric mode leaves coupling spring unstretched.",
				subpartId: "part-a1",
				expectedRevision: rev,
			});
			assert.equal(obs1.observation.activeTimeMsAtLog, 4 * MINUTE_MS);
			assert.equal(obs1.observation.subpartId, "part-a1");
			rev = obs1.state.revisions.attempts;

			clock.advanceMinutes(2);
			const obs2 = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: iphoAttemptId,
				kind: "dead_end",
				text: "Small-angle energy expansion drops the cross term incorrectly.",
				expectedRevision: rev,
			});
			assert.equal(obs2.observation.activeTimeMsAtLog, 6 * MINUTE_MS);
			assert.equal(obs2.observation.subpartId, undefined);
			rev = obs2.state.revisions.attempts;

			clock.advanceMinutes(3);
			const obs3 = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: iphoAttemptId,
				kind: "hypothesis",
				text: "Beat envelope scales inversely with $\\omega_2 - \\omega_1$.",
				subpartId: "part-a2",
				expectedRevision: rev,
			});
			assert.equal(obs3.observation.activeTimeMsAtLog, 9 * MINUTE_MS);
			rev = obs3.state.revisions.attempts;

			clock.advanceMinutes(1);
			const obs4 = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: iphoAttemptId,
				kind: "sub_result",
				text: "$\\lambda_c = 2a$ for $TE_{10}$ mode.",
				subpartId: "part-b1",
				expectedRevision: rev,
			});
			assert.equal(obs4.observation.activeTimeMsAtLog, 10 * MINUTE_MS);
			rev = obs4.state.revisions.attempts;

			const attPhoto = await first.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId: iphoAttemptId,
				kind: "photo",
				src: JPEG_TINY_DATA_URI,
				mimeType: "image/jpeg",
				caption: "Handwritten Lagrangian page 1",
				subpartId: "part-a1",
				expectedRevision: rev,
			});
			rev = attPhoto.state.revisions.attempts;

			const attCanvasSketch = await first.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId: iphoAttemptId,
				kind: "sketch",
				src: PNG_1X1_DATA_URI,
				mimeType: "image/png",
				caption: "Coupled mass coordinates",
				subpartId: "part-a2",
				expectedRevision: rev,
			});
			rev = attCanvasSketch.state.revisions.attempts;

			const attRelativeSketch = await first.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId: iphoAttemptId,
				kind: "sketch",
				src: "/sketches/fbd.png",
				mimeType: "image/png",
				caption: "Free-body diagram",
				expectedRevision: rev,
			});
			rev = attRelativeSketch.state.revisions.attempts;

			const diskBeforeBadMedia = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			const oversizedPng = `data:image/png;base64,${Buffer.alloc(2 * 1024 * 1024 + 3, 1).toString("base64")}`;
			const badMediaInputs = [
				{
					kind: "photo",
					src: "blob:https://localhost/1234",
					mimeType: "image/png",
				},
				{
					kind: "photo",
					src: "http://example.com/solution.jpg",
					mimeType: "image/jpeg",
				},
				{
					kind: "sketch",
					src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
					mimeType: "image/svg+xml",
				},
				{
					kind: "sketch",
					src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
					mimeType: "image/png",
				},
				{
					kind: "photo",
					src: oversizedPng,
					mimeType: "image/png",
				},
			];
			for (const badMedia of badMediaInputs) {
				await assert.rejects(
					() =>
						first.call("add-attempt-attachment", {
							attemptId: iphoAttemptId,
							...badMedia,
							expectedRevision: rev,
						}),
					/mimeType|disallowed|invalid image src/i,
				);
			}
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeBadMedia);

			const subBatch1 = await first.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: iphoAttemptId,
				subpartAnswers: [
					{
						subpartId: "part-a1",
						derivation: "From $m\\ddot{q}_+ = -k q_+$, $\\omega_1 = \\sqrt{k/m}$.",
						finalAnswer: "\\sqrt{k/m}",
						units: "rad/s",
					},
					{
						subpartId: "part-a2",
						derivation: "Superpose symmetric and antisymmetric modes.",
						finalAnswer: "2\\pi / (\\omega_2 - \\omega_1)",
						units: "s",
					},
				],
				expectedRevision: rev,
			});
			rev = subBatch1.state.revisions.attempts;

			const subBatch2 = await first.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: iphoAttemptId,
				subpartAnswers: [
					{
						subpartId: "part-a1",
						finalAnswer: "\\sqrt{g/L}",
					},
					{
						subpartId: "part-b1",
						derivation: "Boundary condition $E_y(0) = E_y(a) = 0$ gives $k_x = \\pi / a$.",
						finalAnswer: "2a",
						units: "m",
					},
				],
				expectedRevision: rev,
			});
			rev = subBatch2.state.revisions.attempts;

			const a1Entry = subBatch2.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-a1");
			const a2Entry = subBatch2.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-a2");
			const b1Entry = subBatch2.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-b1");
			assert.equal(a1Entry?.derivation, "From $m\\ddot{q}_+ = -k q_+$, $\\omega_1 = \\sqrt{k/m}$.");
			assert.equal(a1Entry?.finalAnswer, "\\sqrt{g/L}");
			assert.equal(a1Entry?.units, "rad/s");
			assert.equal(a2Entry?.derivation, "Superpose symmetric and antisymmetric modes.");
			assert.equal(a2Entry?.finalAnswer, "2\\pi / (\\omega_2 - \\omega_1)");
			assert.equal(a2Entry?.units, "s");
			assert.equal(b1Entry?.finalAnswer, "2a");
			assert.equal(b1Entry?.units, "m");

			const diskBeforeBadSubpart = fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8");
			await assert.rejects(
				() =>
					first.call("save-attempt-draft", {
						attemptId: iphoAttemptId,
						subpartAnswers: [{ subpartId: "part-z9", finalAnswer: "42" }],
						expectedRevision: rev,
					}),
				/unknown subpartId/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-observation", {
						attemptId: iphoAttemptId,
						kind: "observation",
						text: "Invalid subpart tag",
						subpartId: "part-z9",
						expectedRevision: rev,
					}),
				/does not exist on task/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-attachment", {
						attemptId: iphoAttemptId,
						kind: "photo",
						src: JPEG_TINY_DATA_URI,
						mimeType: "image/jpeg",
						subpartId: "part-z9",
						expectedRevision: rev,
					}),
				/does not exist on task/i,
			);
			await assert.rejects(
				() =>
					first.call("save-attempt-draft", {
						attemptId: imoAttemptId,
						subpartAnswers: [{ subpartId: "part-a1", finalAnswer: "0" }],
						expectedRevision: rev,
					}),
				/unknown subpartId/i,
			);
			assert.equal(fs.readFileSync(path.join(dataDir, "attempts.json"), "utf8"), diskBeforeBadSubpart);

			const afterRemoveObs = await first.call<AttemptMutationOutput>("remove-attempt-observation", {
				attemptId: iphoAttemptId,
				observationId: obs2.observation.id,
				expectedRevision: rev,
			});
			rev = afterRemoveObs.state.revisions.attempts;
			keptObsIds = [obs1.observation.id, obs3.observation.id, obs4.observation.id];

			const afterRemoveAtt = await first.call<AttemptMutationOutput>("remove-attempt-attachment", {
				attemptId: iphoAttemptId,
				attachmentId: attCanvasSketch.attachment.id,
				expectedRevision: rev,
			});
			rev = afterRemoveAtt.state.revisions.attempts;
			keptAttIds = [attPhoto.attachment.id, attRelativeSketch.attachment.id];

			const imoSaved = await first.call<AttemptMutationOutput>("save-attempt-draft", {
				attemptId: imoAttemptId,
				scratchpad: "Polar substitution on $(\\int_0^\\infty e^{-x^2}\\,dx)^2$.",
				expectedRevision: rev,
			});
			rev = imoSaved.state.revisions.attempts;
		} finally {
			await first.deactivate();
		}

		clock.advanceMinutes(5);
		const second = createHarness({ dataDirectory: dataDir, clock });
		try {
			const reloadedIpho = await second.call<GetAttemptOutput>("get-attempt", {
				attemptId: iphoAttemptId,
			});
			assert.equal(
				reloadedIpho.attempt.scratchpad,
				"Gaussian reference: $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$.",
			);
			assert.equal(reloadedIpho.attempt.notes, "Dimensional check passes for A.1.");
			assert.deepEqual(
				reloadedIpho.attempt.observations.map((entry) => entry.id),
				keptObsIds,
			);
			assert.deepEqual(
				reloadedIpho.attempt.observations.map((entry) => entry.kind),
				["observation", "hypothesis", "sub_result"],
			);
			assert.deepEqual(
				reloadedIpho.attempt.observations.map((entry) => entry.activeTimeMsAtLog),
				[4 * MINUTE_MS, 9 * MINUTE_MS, 10 * MINUTE_MS],
			);
			assert.deepEqual(
				reloadedIpho.attempt.attachments.map((entry) => entry.id),
				keptAttIds,
			);
			assert.equal(reloadedIpho.attempt.attachments[0]?.kind, "photo");
			assert.equal(reloadedIpho.attempt.attachments[0]?.src, JPEG_TINY_DATA_URI);
			assert.equal(reloadedIpho.attempt.attachments[0]?.subpartId, "part-a1");
			assert.equal(reloadedIpho.attempt.attachments[1]?.kind, "sketch");
			assert.equal(reloadedIpho.attempt.attachments[1]?.src, "/sketches/fbd.png");
			assert.equal(reloadedIpho.attempt.subpartAnswers.length, 3);

			const reloadedImo = await second.call<GetAttemptOutput>("get-attempt", {
				attemptId: imoAttemptId,
			});
			assert.equal(
				reloadedImo.attempt.scratchpad,
				"Polar substitution on $(\\int_0^\\infty e^{-x^2}\\,dx)^2$.",
			);

			const flushedComplete = await second.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: iphoAttemptId,
				outcome: "solved",
				hintsUsed: 0,
				scratchpad: "Final polished LaTeX proof with $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$.",
				notes: "Verified all units and limiting cases.",
				subpartAnswers: [
					{
						subpartId: "part-b1",
						finalAnswer: "2a (verified)",
					},
				],
				expectedRevision: reloadedIpho.attemptsRevision,
			});
			assert.equal(flushedComplete.attempt.status, "completed");
			assert.equal(
				flushedComplete.attempt.scratchpad,
				"Final polished LaTeX proof with $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$.",
			);
			assert.equal(flushedComplete.attempt.notes, "Verified all units and limiting cases.");
			assert.equal(
				flushedComplete.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-b1")?.finalAnswer,
				"2a (verified)",
			);
			assert.equal(
				flushedComplete.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-b1")?.units,
				"m",
			);
			assert.equal(
				flushedComplete.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-a2")?.finalAnswer,
				"2\\pi / (\\omega_2 - \\omega_1)",
			);
		} finally {
			await second.deactivate();
		}

		const third = createHarness({ dataDirectory: dataDir, clock });
		try {
			const verifiedComplete = await third.call<GetAttemptOutput>("get-attempt", {
				attemptId: iphoAttemptId,
			});
			assert.equal(verifiedComplete.attempt.status, "completed");
			assert.equal(
				verifiedComplete.attempt.scratchpad,
				"Final polished LaTeX proof with $\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$.",
			);
			assert.equal(
				verifiedComplete.attempt.subpartAnswers.find((entry) => entry.subpartId === "part-b1")?.finalAnswer,
				"2a (verified)",
			);
		} finally {
			await third.deactivate();
			cleanupDir(dataDir);
		}
	});

	test("enforces optimistic concurrency, boundary validation, completed immutability, mid-attempt spoiler downgrade, and legacy v55 hydration", async () => {
		const dataDir = makeTempDir();
		const clock = new FakeClock(T0_ISO);
		const first = createHarness({ dataDirectory: dataDir, clock });
		let taskId = "";

		try {
			const s0 = await first.call<StudioState>("get-state");
			const created = await first.call<CreateTaskOutput>("create-task", {
				trackId: "IMO",
				tier: "T4",
				title: "IMO Concurrency & Legacy Hydration",
				statement: "Prove the inequality for positive reals.",
				syllabusNodeIds: ["imo-alg-ineq"],
				sourceKind: "curated_external",
				originFormat: "markdown",
				soloMinutes: 90,
				spoilerVault: {
					referenceSolution: SECRET_SOLUTION,
					markingScheme: SECRET_SCHEME,
				},
				expectedRevision: s0.revisions.tasks,
			});
			taskId = created.task.id;

			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						expectedRevision: created.state.revisions.attempts + 5,
					}),
				(error) => error instanceof VersionConflictError,
			);

			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						strictTimed: "yes",
						expectedRevision: created.state.revisions.attempts,
					}),
				/strictTimed must be a boolean/i,
			);
			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						budgetMinutes: 2,
						expectedRevision: created.state.revisions.attempts,
					}),
				/minutes/i,
			);
			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						stage: "hinting",
						expectedRevision: created.state.revisions.attempts,
					}),
				/unexpected field "stage"/i,
			);

			const started = await first.call<StartAttemptOutput>("start-attempt", {
				taskId,
				expectedRevision: created.state.revisions.attempts,
			});
			assert.equal(started.attempt.provenance, "blind_solo");
			let rev = started.state.revisions.attempts;

			await assert.rejects(
				() =>
					first.call("start-attempt", {
						taskId,
						expectedRevision: rev - 1,
					}),
				(error) => error instanceof VersionConflictError,
			);

			const addedObs = await first.call<AddAttemptObservationOutput>("add-attempt-observation", {
				attemptId: started.attempt.id,
				kind: "observation",
				text: "Cauchy-Schwarz lowers the denominator.",
				expectedRevision: rev,
			});
			rev = addedObs.state.revisions.attempts;

			const addedAtt = await first.call<AddAttemptAttachmentOutput>("add-attempt-attachment", {
				attemptId: started.attempt.id,
				kind: "sketch",
				src: PNG_1X1_DATA_URI,
				mimeType: "image/png",
				expectedRevision: rev,
			});
			rev = addedAtt.state.revisions.attempts;

			const staleRev = rev - 1;
			await assert.rejects(
				() => first.call("pause-attempt", { attemptId: started.attempt.id, expectedRevision: staleRev }),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("save-attempt-draft", {
						attemptId: started.attempt.id,
						scratchpad: "stale write",
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-observation", {
						attemptId: started.attempt.id,
						kind: "hypothesis",
						text: "stale obs",
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("remove-attempt-observation", {
						attemptId: started.attempt.id,
						observationId: addedObs.observation.id,
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-attachment", {
						attemptId: started.attempt.id,
						kind: "photo",
						src: JPEG_TINY_DATA_URI,
						mimeType: "image/jpeg",
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("remove-attempt-attachment", {
						attemptId: started.attempt.id,
						attachmentId: addedAtt.attachment.id,
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("complete-attempt", {
						attemptId: started.attempt.id,
						outcome: "solved",
						expectedRevision: staleRev,
					}),
				(error) => error instanceof VersionConflictError,
			);

			const paused = await first.call<AttemptMutationOutput>("pause-attempt", {
				attemptId: started.attempt.id,
				expectedRevision: rev,
			});
			rev = paused.state.revisions.attempts;
			await assert.rejects(
				() =>
					first.call("resume-attempt", {
						attemptId: started.attempt.id,
						expectedRevision: rev - 1,
					}),
				(error) => error instanceof VersionConflictError,
			);
			const resumed = await first.call<AttemptMutationOutput>("resume-attempt", {
				attemptId: started.attempt.id,
				expectedRevision: rev,
			});
			rev = resumed.state.revisions.attempts;

			await assert.rejects(
				() => first.call("get-attempt", { attemptId: started.attempt.id, extra: true }),
				/unexpected field "extra"/i,
			);
			await assert.rejects(
				() =>
					first.call("save-attempt-draft", {
						attemptId: started.attempt.id,
						subpartAnswers: "not-an-array",
						expectedRevision: rev,
					}),
				/subpartAnswers must be an array/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-observation", {
						attemptId: started.attempt.id,
						kind: "guess",
						text: "bad kind",
						expectedRevision: rev,
					}),
				/kind must be one of/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-attachment", {
						attemptId: started.attempt.id,
						kind: "video",
						src: PNG_1X1_DATA_URI,
						mimeType: "image/png",
						expectedRevision: rev,
					}),
				/kind must be one of/i,
			);
			await assert.rejects(
				() =>
					first.call("complete-attempt", {
						attemptId: started.attempt.id,
						outcome: "solved",
						timer: {},
						expectedRevision: rev,
					}),
				/unexpected field "timer"/i,
			);

			const expiredReq = await first.call<RequestTaskSpoilerUnlockOutput>(
				"request-task-spoiler-unlock",
				{
					taskId,
					expectedRevision: resumed.state.revisions.tasks,
				},
			);
			clock.advanceMinutes(6);
			await assert.rejects(
				() =>
					first.call("confirm-task-spoiler-unlock", {
						taskId,
						unlockToken: expiredReq.unlockToken,
						acknowledged: true,
						expectedRevision: resumed.state.revisions.tasks,
					}),
				/invalid, expired, or already-used/i,
			);

			const freshReq = await first.call<RequestTaskSpoilerUnlockOutput>(
				"request-task-spoiler-unlock",
				{
					taskId,
					expectedRevision: resumed.state.revisions.tasks,
				},
			);
			const unlocked = await first.call<ConfirmTaskSpoilerUnlockOutput>(
				"confirm-task-spoiler-unlock",
				{
					taskId,
					unlockToken: freshReq.unlockToken,
					acknowledged: true,
					expectedRevision: resumed.state.revisions.tasks,
				},
			);
			assert.equal(unlocked.solutionViewedAt, clock.nowIso());

			clock.advanceMinutes(2);
			const downgraded = await first.call<CompleteAttemptOutput>("complete-attempt", {
				attemptId: started.attempt.id,
				outcome: "solved",
				hintsUsed: 0,
				expectedRevision: rev,
			});
			rev = downgraded.state.revisions.attempts;
			assert.equal(downgraded.attempt.provenance, "re_attempt_after_solution");
			assert.equal(downgraded.task.status, "needs_re_attempt");

			await assert.rejects(
				() =>
					first.call("save-attempt-draft", {
						attemptId: started.attempt.id,
						scratchpad: "cannot edit completed",
						expectedRevision: rev,
					}),
				/already completed/i,
			);
			await assert.rejects(
				() => first.call("pause-attempt", { attemptId: started.attempt.id, expectedRevision: rev }),
				/already completed/i,
			);
			await assert.rejects(
				() => first.call("resume-attempt", { attemptId: started.attempt.id, expectedRevision: rev }),
				/already completed/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-observation", {
						attemptId: started.attempt.id,
						kind: "observation",
						text: "after completion",
						expectedRevision: rev,
					}),
				/already completed/i,
			);
			await assert.rejects(
				() =>
					first.call("remove-attempt-observation", {
						attemptId: started.attempt.id,
						observationId: addedObs.observation.id,
						expectedRevision: rev,
					}),
				/already completed/i,
			);
			await assert.rejects(
				() =>
					first.call("add-attempt-attachment", {
						attemptId: started.attempt.id,
						kind: "photo",
						src: JPEG_TINY_DATA_URI,
						mimeType: "image/jpeg",
						expectedRevision: rev,
					}),
				/already completed/i,
			);
			await assert.rejects(
				() =>
					first.call("remove-attempt-attachment", {
						attemptId: started.attempt.id,
						attachmentId: addedAtt.attachment.id,
						expectedRevision: rev,
					}),
				/already completed/i,
			);
			await assert.rejects(
				() =>
					first.call("complete-attempt", {
						attemptId: started.attempt.id,
						outcome: "abandoned",
						expectedRevision: rev,
					}),
				/already completed/i,
			);

			await assert.rejects(
				() =>
					first.call("pause-attempt", {
						attemptId: started.attempt.id,
						expectedRevision: rev - 1,
					}),
				(error) => error instanceof VersionConflictError,
			);
			await assert.rejects(
				() =>
					first.call("complete-attempt", {
						attemptId: started.attempt.id,
						outcome: "abandoned",
						expectedRevision: rev - 1,
					}),
				(error) => error instanceof VersionConflictError,
			);
		} finally {
			await first.deactivate();
		}

		const legacyEnvelope = {
			version: 1,
			revision: 4,
			value: [
				{
					id: "attempt_legacy_done",
					taskId,
					trackId: "IMO",
					provenance: "blind_solo",
					status: "completed",
					outcome: "solved",
					hintsUsed: 0,
					notes: "Completed under schema #55",
					createdAt: "2026-12-22T09:00:00.000Z",
					updatedAt: "2026-12-22T09:20:00.000Z",
					completedAt: "2026-12-22T09:20:00.000Z",
				},
				{
					id: "attempt_legacy_active",
					taskId,
					trackId: "IMO",
					provenance: "re_attempt_after_solution",
					status: "in_progress",
					outcome: "in_progress",
					hintsUsed: 0,
					notes: "Paused in flight from #55",
					createdAt: "2026-12-22T09:30:00.000Z",
					updatedAt: "2026-12-22T09:40:00.000Z",
					completedAt: null,
				},
			],
		};
		const attemptsPath = path.join(dataDir, "attempts.json");
		const legacyRawText = `${JSON.stringify(legacyEnvelope, null, 2)}\n`;
		fs.writeFileSync(attemptsPath, legacyRawText, "utf8");

		clock.advanceMinutes(22);
		const hydrated = createHarness({ dataDirectory: dataDir, clock });
		try {
			const legacyDone = await hydrated.call<GetAttemptOutput>("get-attempt", {
				attemptId: "attempt_legacy_done",
			});
			assert.equal(legacyDone.attempt.stage, "completed");
			assert.equal(legacyDone.attempt.timer.state, "stopped");
			assert.equal(legacyDone.attempt.timer.activeTimeMs, 0);
			assert.equal(legacyDone.attempt.timer.wallTimeMs, 20 * MINUTE_MS);
			assert.equal(legacyDone.attempt.timer.budgetMinutes, 90);

			const legacyActive = await hydrated.call<GetAttemptOutput>("get-attempt", {
				attemptId: "attempt_legacy_active",
			});
			assert.equal(legacyActive.attempt.stage, "solo");
			assert.equal(legacyActive.attempt.scratchpad, "");
			assert.deepEqual(legacyActive.attempt.observations, []);
			assert.deepEqual(legacyActive.attempt.attachments, []);
			assert.deepEqual(legacyActive.attempt.subpartAnswers, []);
			assert.equal(legacyActive.attempt.timer.strictTimed, false);
			assert.equal(legacyActive.attempt.timer.state, "paused");
			assert.equal(legacyActive.attempt.timer.activeTimeMs, 0);
			assert.equal(legacyActive.attempt.timer.budgetMinutes, 90);
			assert.equal(legacyActive.timerSnapshot.paused, true);
			assert.equal(legacyActive.timerSnapshot.canResume, true);
			assert.equal(legacyActive.attemptsRevision, 4);
			assert.equal(fs.readFileSync(attemptsPath, "utf8"), legacyRawText);

			const resumedLegacy = await hydrated.call<AttemptMutationOutput>("resume-attempt", {
				attemptId: "attempt_legacy_active",
				expectedRevision: legacyActive.attemptsRevision,
			});
			assert.equal(resumedLegacy.attempt.timer.state, "running");
			assert.equal(resumedLegacy.attempt.timer.activeTimeMs, 0);
			assert.equal(resumedLegacy.attempt.timer.lastResumedAt, clock.nowIso());
			assert.equal(resumedLegacy.state.revisions.attempts, 5);

			const upgradedOnDisk = JSON.parse(fs.readFileSync(attemptsPath, "utf8")) as {
				version: number;
				revision: number;
				value: Array<Record<string, unknown>>;
			};
			assert.equal(upgradedOnDisk.revision, 5);
			assert.equal(upgradedOnDisk.value.length, 2);
			for (const entry of upgradedOnDisk.value) {
				assert.equal(typeof entry.stage, "string");
				assert.equal(typeof entry.scratchpad, "string");
				assert.ok(Array.isArray(entry.observations));
				assert.ok(Array.isArray(entry.attachments));
				assert.ok(Array.isArray(entry.subpartAnswers));
				assert.equal(typeof entry.timer, "object");
			}
		} finally {
			await hydrated.deactivate();
			cleanupDir(dataDir);
		}
	});
});
