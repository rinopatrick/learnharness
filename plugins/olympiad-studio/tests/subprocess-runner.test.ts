import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { runLocalProcess } from "../src/subprocess-runner.ts";

async function fixture(t: TestContext) {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), "olympiad-verifier-runner-"));
	t.after(() => rm(tempRoot, { recursive: true, force: true }));
	return { tempRoot };
}

function nodeRun(
	tempRoot: string,
	source: string,
	overrides: Partial<Parameters<typeof runLocalProcess>[0]> = {},
) {
	return runLocalProcess({
		executable: process.execPath,
		args: ["-e", source],
		timeoutMs: 5_000,
		stdoutCapBytes: 1_024,
		stderrCapBytes: 1_024,
		tempRoot,
		...overrides,
	});
}

async function assertEmptyTempRoot(tempRoot: string): Promise<void> {
	assert.deepEqual(await readdir(tempRoot), []);
}

function assertDead(pid: number): void {
	if (process.platform === "win32") return;
	try {
		process.kill(pid, 0);
	} catch (error) {
		assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
		return;
	}
	if (process.platform === "linux") {
		const observation = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
		if (observation.stdout.trim().startsWith("Z")) return;
	}
	assert.fail(`Process ${pid} is still running`);
}

async function waitForFile(file: string): Promise<string> {
	for (let attempt = 0; attempt < 200; attempt++) {
		try {
			return await readFile(file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			await delay(20);
		}
	}
	throw new Error(`Fixture did not create ${file}`);
}

const descendantSource = `
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: ['ignore', 'inherit', 'inherit']});
fs.writeFileSync(process.argv[1], JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);
`;

test("records exit status, isolates a temp workspace, and removes it afterward", async (t) => {
	const { tempRoot } = await fixture(t);
	const result = await nodeRun(
		tempRoot,
		`
const fs = require('node:fs');
process.stdout.write(JSON.stringify({
  cwd: process.cwd(),
  files: fs.readdirSync('.'),
  args: process.argv.slice(1),
}));
process.exitCode = 7;
`,
		{ files: { "check.py": "print('unused')" } },
	);
	assert.equal(result.status, "exited");
	assert.equal(result.exitCode, 7);
	const payload = JSON.parse(result.stdout) as { cwd: string; files: string[]; args: string[] };
	assert.equal(path.isAbsolute(payload.cwd), true);
	assert.equal(path.dirname(payload.cwd), tempRoot);
	assert.deepEqual(payload.files, ["check.py"]);
	await assert.rejects(access(payload.cwd));
	await assertEmptyTempRoot(tempRoot);
});

test("passes argv literally without an implicit shell", async (t) => {
	const { tempRoot } = await fixture(t);
	const args = ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", "hello world", "*", "; echo injected"];
	const result = await runLocalProcess({
		executable: process.execPath,
		args,
		timeoutMs: 5_000,
		stdoutCapBytes: 1_024,
		stderrCapBytes: 1_024,
		tempRoot,
	});
	assert.equal(result.status, "exited");
	assert.equal(result.exitCode, 0);
	assert.deepEqual(JSON.parse(result.stdout), ["hello world", "*", "; echo injected"]);
	await assertEmptyTempRoot(tempRoot);
});

test("truncates each stream at the configured byte cap with UTF-8-safe boundaries", async (t) => {
	const { tempRoot } = await fixture(t);
	const result = await nodeRun(
		tempRoot,
		`process.stdout.write("a".repeat(1022) + "€tail"); process.stderr.write("b".repeat(2000));`,
	);
	assert.equal(result.status, "exited");
	assert.equal(result.stdout, "a".repeat(1022));
	assert.equal(result.stdout.includes("\ufffd"), false);
	assert.equal(result.stdoutTruncated, true);
	assert.equal(result.stderr, "b".repeat(1024));
	assert.equal(result.stderrTruncated, true);
	await assertEmptyTempRoot(tempRoot);
});

test("times out, kills the child tree, and still removes the temp workspace", { timeout: 8_000 }, async (t) => {
	const { tempRoot } = await fixture(t);
	const marker = path.join(tempRoot, "..", `olympiad-timeout-pids-${process.pid}.json`);
	t.after(() => rm(marker, { force: true }));
	const result = await runLocalProcess({
		executable: process.execPath,
		args: ["-e", descendantSource, marker],
		timeoutMs: 400,
		stdoutCapBytes: 1_024,
		stderrCapBytes: 1_024,
		tempRoot,
	});
	assert.equal(result.status, "timed_out");
	assert.match(result.message ?? "", /timeout/i);
	const pids = JSON.parse(await readFile(marker, "utf8")) as number[];
	for (const pid of pids) assertDead(pid);
	await assertEmptyTempRoot(tempRoot);
});

test("AbortSignal cancellation kills the child tree and removes the temp workspace", { timeout: 8_000 }, async (t) => {
	const { tempRoot } = await fixture(t);
	const marker = path.join(os.tmpdir(), `olympiad-abort-pids-${process.pid}-${Date.now()}.json`);
	t.after(() => rm(marker, { force: true }));
	const controller = new AbortController();
	const running = runLocalProcess({
		executable: process.execPath,
		args: ["-e", descendantSource, marker],
		timeoutMs: 10_000,
		stdoutCapBytes: 1_024,
		stderrCapBytes: 1_024,
		tempRoot,
		signal: controller.signal,
	});
	const rejected = assert.rejects(running, { name: "AbortError" });
	const pids = JSON.parse(await waitForFile(marker)) as number[];
	controller.abort();
	await rejected;
	for (const pid of pids) assertDead(pid);
	await assertEmptyTempRoot(tempRoot);
});
