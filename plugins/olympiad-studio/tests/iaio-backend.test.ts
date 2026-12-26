import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type {
	AttemptMutationOutput, CreateTaskOutput, StartAttemptOutput, StudioState, SubmitAttemptCritiqueOutput,
} from "../src/protocol.ts";
import { cleanupDir, createHarness, FakeClock, makeTempDir, extractAttemptIdFromPrompt } from "./coach-harness.ts";

async function fixture(t: TestContext, executable = process.execPath) {
	const dataDirectory = makeTempDir();
	const directory = path.join(dataDirectory, "my project");
	fs.mkdirSync(directory);
	const h = createHarness({ dataDirectory, clock: new FakeClock() });
	t.after(async () => {
		await h.deactivate();
		cleanupDir(dataDirectory);
	});
	const state = await h.call<StudioState>("get-state");
	await h.call("save-settings", {
		localVerifier: { pythonExecutable: executable, timeoutMs: 1000, stdoutCapBytes: 1024, stderrCapBytes: 1024 },
		expectedRevision: state.revisions.settings,
	});
	const task = await h.call<CreateTaskOutput>("create-task", {
		trackId: "IAIO", tier: "T3", title: "Validation", statement: "Estimate F1.",
		spoilerVault: { markingScheme: "Justify the objective and validate on unseen data." },
		sourceKind: "curated_external", originFormat: "manual", expectedRevision: state.revisions.tasks,
	});
	const { attempt } = await h.call<StartAttemptOutput>("start-attempt", {
		taskId: task.task.id, expectedRevision: task.state.revisions.attempts,
	});
	const attemptId = attempt.id;
	async function invoke(operation: string, fields: object) {
		const current = await h.call<StudioState>("get-state");
		return h.call<AttemptMutationOutput>(operation, {
			attemptId, expectedRevision: current.revisions.attempts, ...fields,
		});
	}
	return {
		...h, directory, dataDirectory, attemptId,
		invoke,
		bind: (script = "", folder = directory) => invoke("bind-iaio-workspace", { directory: folder, script }),
		run: () => invoke("run-iaio-evaluation", { requestId: "eval_1" }),
		write: (source: string) => fs.writeFileSync(path.join(directory, "eval.js"), source),
	};
}

test("IAIO critique combines theory and bounded code with current metrics, excluding logs and stale evidence", async (t) => {
	const h = await fixture(t);
	fs.writeFileSync(path.join(h.directory, "model.py"), "model.fit(X, y)\n".repeat(2000) + "test_secret = 3");
	fs.writeFileSync(path.join(h.directory, "work.ipynb"), JSON.stringify({
		cells: [{ cell_type: "code", source: ["train_test_split(X)"], outputs: ["private-output"] }],
	}));
	h.write('console.log(JSON.stringify({stale_score:0.25}))');
	await h.bind("eval.js");
	await h.run();
	fs.writeFileSync(path.join(h.directory, "new.js"), 'console.error("private-log");console.log(JSON.stringify({f1:0.75}))');
	await h.bind("new.js");
	await h.run();
	h.agents.setTurnHandler(async turn => {
		assert.ok(!turn.definition.tools?.some(tool => tool.name === "run_local_verification"));
		assert.match(turn.prompt, /leakage/i);
		const attemptId = extractAttemptIdFromPrompt(turn.prompt);
		await turn.callTool("read_task_grounding", { attemptId });
		const work = JSON.stringify((await turn.callTool("read_learner_work", { attemptId })).content);
		for (const evidence of ["Bayes risk", "model.fit", "train_test_split", "f1", "0.75"]) assert.ok(work.includes(evidence));
		assert.doesNotMatch(work, /private-output|private-log|test_secret|stale_score|my project/);
		return JSON.stringify({
			summary: "Split before fitting.",
			theory: [{ title: "Risk", awardedPoints: 1, maxPoints: 2, evidence: "Missing proof." }],
			modeling: "Explain linearity.", leakage: "Check fit order.", validation: "Hold out a test split.",
			experiments: "Report search ranges and F1.", suggestedOutcome: "partial",
			suggestedErrorTags: ["experiment_metric_flaw", "missing_lemma", "physics_modeling"],
		});
	});
	const result = await h.invoke("submit-attempt-critique", { scratchpad: "Bayes risk" }) as SubmitAttemptCritiqueOutput;
	assert.equal(result.critique.trackId, "IAIO");
	assert.equal(result.critique.theory[0]!.awardedPoints, 1);
	assert.match(result.critique.uncertaintyNotices[0]!.message, /local metrics/i);
	assert.deepEqual(result.critique.suggestedErrorTags, ["experiment_metric_flaw", "missing_lemma"]);
	assert.equal(result.attempt.stage, "postmortem");
});

test("binding alone never executes code, local metrics and bounded logs survive reload without AI", async (t) => {
	const h = await fixture(t);
	h.write(`require("node:fs").writeFileSync("marker", "ran");
		console.error("x".repeat(2048));
		console.log("Epoch 1");
		console.log(JSON.stringify({metrics:{accuracy:0.9, F1:0, custom_score:-1.2}}))`);
	await h.bind();
	await assert.rejects(h.run(), /script/i);
	await h.bind("eval.js");
	assert.equal(fs.existsSync(path.join(h.directory, "marker")), false);
	const { attempt } = await h.run();
	assert.equal(fs.readFileSync(path.join(h.directory, "marker"), "utf8"), "ran");
	const first = attempt.iaioRuns![0]!;
	assert.deepEqual(first.metrics, { accuracy: 0.9, F1: 0, custom_score: -1.2 });
	assert.equal(first.process.stderr.length, 1024);
	assert.ok(first.process.stderrTruncated);
	h.write('console.log(JSON.stringify({loss:0.04}))');
	await h.run();
	assert.equal(h.agents.sendCalls.length, 0);
	const reopened = createHarness({ dataDirectory: h.dataDirectory, clock: new FakeClock() });
	t.after(() => reopened.deactivate());
	const stored = (await reopened.call<StudioState>("get-state")).attempts[0]!;
	assert.deepEqual(stored.iaioRuns?.map(run => run.metrics), [first.metrics, { loss: 0.04 }]);
	// Binding stores the directory from fs.promises.realpath(), which expands Windows 8.3 short names.
	// fs.realpathSync() keeps the short name, so compare against the native canonical path.
	assert.equal(stored.iaioWorkspace?.directory, fs.realpathSync.native(h.directory));
});

test("rejects missing paths, traversal and a script replaced by an escaping symlink", async (t) => {
	const h = await fixture(t);
	await assert.rejects(h.bind("", path.join(h.directory, "missing")), /directory/i);
	await assert.rejects(h.bind("", "relative"), /absolute/i);
	await assert.rejects(h.bind("../outside.js"), /relative|inside/i);
	await assert.rejects(h.bind(path.join(h.directory, "eval.js")), /relative/i);
	await assert.rejects(h.bind("missing.js"), /script/i);
	h.write("console.log(1)");
	await h.bind("eval.js");
	fs.unlinkSync(path.join(h.directory, "eval.js"));
	await assert.rejects(h.run(), /script/i);
	if (process.platform !== "win32") {
		const outside = path.join(h.dataDirectory, "outside.js");
		fs.writeFileSync(outside, "throw Error()");
		fs.symlinkSync(outside, path.join(h.directory, "eval.js"));
		await assert.rejects(h.run(), /inside|symlink/i);
	}
});

test("reports missing runtimes, datasets, invalid metrics, truncation and timeout", async (t) => {
	const missing = await fixture(t, "missing-iaio-runtime");
	missing.write("");
	await missing.bind("eval.js");
	assert.match((await missing.run()).attempt.iaioRuns![0]!.diagnostic, /runtime/i);
	const h = await fixture(t);
	h.write('console.error("dataset not found"); process.exit(1)');
	await h.bind("eval.js");
	const last = async () => (await h.run()).attempt.iaioRuns!.at(-1)!;
	assert.match((await last()).process.stderr, /dataset not found/);
	h.write('console.log(JSON.stringify({loss:"NaN"}))');
	assert.match((await last()).diagnostic, /JSON/);
	h.write('console.log("x".repeat(2048))');
	assert.match((await last()).diagnostic, /truncat/i);
	h.write('setInterval(() => {}, 100)');
	assert.equal((await last()).process.status, "timed_out");
});

test("only the matching request can cancel an active evaluation and no partial metrics are saved", async (t) => {
	const h = await fixture(t);
	h.write('require("node:fs").writeFileSync("started", "yes"); setInterval(() => {}, 100)');
	await h.bind("eval.js");
	const pending = h.run();
	for (let i = 0; i < 100 && !fs.existsSync(path.join(h.directory, "started")); i++) await wait(10);
	assert.ok(fs.existsSync(path.join(h.directory, "started")));
	await assert.rejects(h.run(), /already in progress/);
	const cancel = (requestId: string) => h.call("cancel-iaio-evaluation", { attemptId: h.attemptId, requestId });
	assert.deepEqual(await cancel("other"), { cancelled: false });
	assert.deepEqual(await cancel("eval_1"), { cancelled: true });
	assert.deepEqual(await pending, { cancelled: true });
	assert.equal((await h.call<StudioState>("get-state")).attempts[0]!.iaioRuns, undefined);
});
