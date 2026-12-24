import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultSettings } from "../src/domain.ts";
import { defaultLocalVerifierSettings } from "../src/local-verifier.ts";
import { createVerificationGate } from "../src/verification-gate.ts";
import type { VerificationObservation } from "../src/verification-records.ts";

test("refuses verification while OFF without invoking the process runner", async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), "olympiad-gate-off-"));
	const persisted: VerificationObservation[] = [];
	let spawned = 0;
	const settings = defaultSettings();
	const gate = createVerificationGate({
		readSettings: () => settings,
		tempRoot,
		nowIso: () => "2026-12-22T10:00:00.000Z",
		publishPending: () => {},
		persistObservation: (_owner, observation) => {
			persisted.push(observation);
		},
		runProcess: async () => {
			spawned += 1;
			throw new Error("runner must not be called while OFF");
		},
	});
	try {
		const observation = await gate.requestRun(
			{
				owner: { kind: "attempt", attemptId: "att_off", phase: "critique" },
				runtime: "python",
				script: "print(1)",
				purpose: "off refusal",
			},
			new AbortController().signal,
		);
		assert.equal(observation.approval, "refused_off");
		assert.equal(observation.spawned, false);
		assert.equal(observation.process, null);
		assert.equal(spawned, 0);
		assert.equal(gate.spawnCount(), 0);
		assert.equal(persisted.length, 1);
		assert.deepEqual(await readdir(tempRoot), []);
	} finally {
		gate.dispose();
		await rm(tempRoot, { recursive: true, force: true });
	}
});

test("confirm mode publishes the exact command and waits for approve or deny", async () => {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), "olympiad-gate-confirm-"));
	const settings = defaultSettings();
	settings.localVerifier = {
		...defaultLocalVerifierSettings(),
		enabled: true,
		approvalMode: "confirm",
		pythonExecutable: process.execPath,
	};
	let pendingId: string | null = null;
	let paused = 0;
	let resumed = 0;
	const gate = createVerificationGate({
		readSettings: () => settings,
		tempRoot,
		nowIso: () => "2026-12-22T10:00:00.000Z",
		publishPending: (pending) => {
			pendingId = pending?.approvalId ?? null;
		},
		persistObservation: () => {},
		runProcess: async (input) => {
			assert.equal(input.executable, process.execPath);
			assert.deepEqual(input.args, ["check.py"]);
			assert.equal(input.files?.["check.py"], "process.stdout.write('ok')");
			return {
				status: "exited",
				exitCode: 0,
				stdout: "ok",
				stderr: "",
				stdoutTruncated: false,
				stderrTruncated: false,
			};
		},
	});
	try {
		const runPromise = gate.requestRun(
			{
				owner: { kind: "attempt", attemptId: "att_confirm", phase: "critique" },
				runtime: "python",
				script: "process.stdout.write('ok')",
				purpose: "confirm wait",
			},
			new AbortController().signal,
			{
				pause() {
					paused += 1;
				},
				resume() {
					resumed += 1;
				},
			},
		);
		for (let i = 0; i < 50 && pendingId === null; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.ok(pendingId);
		assert.equal(paused, 1);
		const pending = gate.pending();
		assert.ok(pending);
		assert.equal(pending.executable, process.execPath);
		assert.equal(pending.command.includes("check.py"), true);
		assert.equal(pending.script, "process.stdout.write('ok')");
		gate.deny(pending.approvalId);
		const denied = await runPromise;
		assert.equal(denied.approval, "denied");
		assert.equal(denied.spawned, false);
		assert.equal(resumed, 1);
		assert.equal(gate.pending(), null);

		pendingId = null;
		const approvePromise = gate.requestRun(
			{
				owner: { kind: "attempt", attemptId: "att_confirm", phase: "critique" },
				runtime: "python",
				script: "process.stdout.write('ok')",
				purpose: "confirm approve",
			},
			new AbortController().signal,
		);
		for (let i = 0; i < 50 && pendingId === null; i++) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.ok(pendingId);
		gate.approve(pendingId);
		const approved = await approvePromise;
		assert.equal(approved.approval, "approved");
		assert.equal(approved.spawned, true);
		assert.equal(approved.process?.stdout, "ok");

		const original = settings.localVerifier;
		for (const change of [{ pythonExecutable: "different" }, { timeoutMs: 2_000 }]) {
			settings.localVerifier = original;
			const stale = gate.requestRun(
				{
					owner: { kind: "attempt", attemptId: "att_confirm", phase: "critique" },
					runtime: "python",
					script: "process.stdout.write('ok')",
					purpose: "verify after a settings change",
				},
				new AbortController().signal,
			);
			const request = gate.pending();
			assert.ok(request);
			settings.localVerifier = { ...original, ...change };
			gate.approve(request.approvalId);
			await assert.rejects(stale, /settings changed/);
			assert.equal(gate.spawnCount(), 1);
		}
	} finally {
		gate.dispose();
		await rm(tempRoot, { recursive: true, force: true });
	}
});
