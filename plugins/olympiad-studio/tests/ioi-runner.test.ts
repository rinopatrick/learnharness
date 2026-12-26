import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runIoiTests } from "../src/ioi-runner.ts";
import { defaultLocalVerifierSettings } from "../src/local-verifier.ts";

async function fixture(t: TestContext) {
	const tempRoot = await mkdtemp(path.join(os.tmpdir(), "ioi-runs-"));
	const testdataPath = await mkdtemp(path.join(os.tmpdir(), "ioi-tests-"));
	t.after(async () => {
		await rm(testdataPath, { recursive: true, force: true });
		await rm(tempRoot, { recursive: true, force: true });
	});
	return {
		tempRoot, testdataPath,
		signal: new AbortController().signal,
		settings: { ...defaultLocalVerifierSettings(), pythonExecutable: process.execPath, gppExecutable: process.execPath },
	};
}

const echo = "process.stdin.pipe(process.stdout)";

test("sample runs compare tokens and report each verdict in an isolated workspace while AI is off", async (t) => {
	const options = await fixture(t);
	const { cases } = await runIoiTests({
		...options,
		mode: "sample",
		draft: {
			language: "python",
			source: `require("node:fs").writeFileSync("marker", "", { flag: "wx" }); ${echo}`,
			samples: [
				{ input: "a  b\n", expected: "a\tb" },
				{ input: "c", expected: "d" },
				{ input: "e", expected: "e" },
			],
		},
	});
	assert.deepEqual(cases.map(c => c.passed), [true, false, true]);
	assert.ok(cases.every(c => c.elapsedMs > 0));
	assert.equal(cases[1]?.actual, "c");
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("solution timeouts and truncated prefixes never count as successful tests", async (t) => {
	const options = await fixture(t);
	const mode = "sample";
	const samples = [{ input: "", expected: "a".repeat(1024) }];
	const { cases: [truncated] } = await runIoiTests({
		...options, mode,
		settings: { ...options.settings, stdoutCapBytes: 1024 },
		draft: { language: "python", samples, source: "process.stdout.write('a'.repeat(2048))" },
	});
	assert.equal(truncated?.passed, false);
	assert.match(truncated!.detail, /byte limit/u);
	const { cases: [timeout] } = await runIoiTests({
		...options, mode,
		settings: { ...options.settings, timeoutMs: 1_000 },
		draft: { language: "python", samples, source: "setInterval(() => {}, 1000)" },
	});
	assert.equal(timeout?.passed, false);
	assert.match(timeout!.detail, /timeout/u);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("cancellation stops the active test and skips the remaining cases", async (t) => {
	const options = await fixture(t);
	const controller = new AbortController();
	const marker = path.join(options.testdataPath, "running");
	const running = runIoiTests({
		...options, signal: controller.signal, mode: "sample",
		draft: {
			language: "python", samples: [{ input: "a", expected: "" }, { input: "b", expected: "" }],
			source: `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "x"); setInterval(() => {}, 1000);`,
		},
	});
	const rejected = assert.rejects(running, { name: "AbortError" });
	try {
		for (let i = 0; i < 250 && !(await readdir(options.testdataPath)).includes("running"); i++) {
			await new Promise(resolve => setTimeout(resolve, 20));
		}
	} finally {
		controller.abort();
	}
	await rejected;
	assert.equal(await readFile(marker, "utf8"), "x");
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("local tests match .out and .ans in filename order and compile the solution once", async (t) => {
	const options = await fixture(t);
	const { testdataPath } = options;
	for (const [file, text] of Object.entries({
		"b.in": "console.log(7)", "b.ans": "8", "a.in": "console.log(6)", "a.out": "6",
		"generator.py": "throw Error('not part of Run Local Tests')",
	})) await writeFile(path.join(testdataPath, file), text);
	const marker = path.join(testdataPath, "compiled");
	const { cases } = await runIoiTests({
		...options,
		mode: "local",
		draft: {
			language: "cpp", samples: [],
			source: `const fs = require("node:fs");
				fs.appendFileSync(${JSON.stringify(marker)}, "x");
				fs.copyFileSync(process.execPath, process.argv[process.argv.indexOf("-o") + 1]);`,
		},
	});
	assert.deepEqual(cases.map(c => [c.name, c.passed]), [["a.in", true], ["b.in", false]]);
	assert.ok(cases.every(c => c.elapsedMs > 0));
	assert.deepEqual(await readdir(options.tempRoot), []);
	assert.equal(await readFile(marker, "utf8"), "x");
});

// The fake compiler is Node: it runs solution.cpp as a script, and its "binary" is Node reading a program from stdin.
const fakeCompiler = "require('node:fs').copyFileSync(process.execPath, process.argv[process.argv.indexOf('-o') + 1]);";

test("C++ cases run in separate directories that contain neither earlier files nor the build", async (t) => {
	const options = await fixture(t);
	const input = `const fs = require("node:fs"); console.log(fs.readdirSync(".").length); fs.writeFileSync("left-behind", "");`;
	const { cases } = await runIoiTests({
		...options, mode: "sample",
		draft: { language: "cpp", source: fakeCompiler, samples: [{ input, expected: "0" }, { input, expected: "0" }] },
	});
	assert.deepEqual(cases.map(c => [c.passed, c.detail]), [[true, "Passed"], [true, "Passed"]]);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("every mode compiles grader.cpp and its headers with the solution and leaves the testdata untouched", async (t) => {
	const options = await fixture(t);
	const { testdataPath } = options;
	const files = {
		"grader.cpp": "// grader", "nile.h": "// header", "nile.hpp": "", "notes.txt": "",
		"a.in": "console.log(1)", "a.out": "1",
		"generator.py": "console.log('console.log(7)')", "brute.py": "console.log(7)",
	};
	for (const [file, text] of Object.entries(files)) await writeFile(path.join(testdataPath, file), text);
	await mkdir(path.join(testdataPath, "nested"));
	const before = (await readdir(testdataPath)).sort();
	const source = `const assert = require("node:assert"), fs = require("node:fs");
		assert.deepEqual(fs.readdirSync(".").sort(), ["grader.cpp", "nile.h", "solution.cpp"]);
		assert.equal(fs.readFileSync("nile.h", "utf8"), "// header");
		assert.ok(process.argv.includes("grader.cpp"));
		${fakeCompiler}`;
	for (const mode of ["sample", "local", "stress"] as const) {
		const run = await runIoiTests({
			...options, mode, draft: { language: "cpp", source, samples: [{ input: "console.log(1)", expected: "1" }] },
		});
		assert.ok(run.cases.every(c => c.passed), JSON.stringify(run.cases));
		assert.equal(run.testdataPath, testdataPath);
	}
	assert.deepEqual((await readdir(testdataPath)).sort(), before);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("grader Tasks explain a missing header and require C++", async (t) => {
	const options = await fixture(t);
	await writeFile(path.join(options.testdataPath, "grader.cpp"), "");
	const samples = [{ input: "", expected: "" }];
	await assert.rejects(runIoiTests({
		...options, mode: "sample",
		draft: { language: "cpp", samples, source: "console.error('nile.h: No such file or directory'); process.exitCode = 1;" },
	}), /Compilation failed.*\nnile\.h: No such file/u);
	await assert.rejects(runIoiTests({
		...options, mode: "sample", draft: { language: "python", samples, source: echo },
	}), /grader\.cpp.*C\+\+/u);
	await rm(path.join(options.testdataPath, "grader.cpp"));
	await mkdir(path.join(options.testdataPath, "grader.cpp"));
	await assert.rejects(runIoiTests({
		...options, mode: "sample", draft: { language: "cpp", samples, source: fakeCompiler },
	}), /grader\.cpp must be a regular file/u);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("samples without a grader ignore the testdata directory", async (t) => {
	const options = await fixture(t);
	await writeFile(path.join(options.testdataPath, "nile.h"), "");
	const draft = {
		language: "cpp" as const, samples: [{ input: "console.log(1)", expected: "1" }],
		source: `require("node:assert").deepEqual(require("node:fs").readdirSync("."), ["solution.cpp"]); ${fakeCompiler}`,
	};
	for (const testdataPath of [options.testdataPath, path.join(options.testdataPath, "deleted"), undefined]) {
		const run = await runIoiTests({ ...options, testdataPath, mode: "sample", draft });
		assert.ok(run.cases[0]?.passed, run.cases[0]?.detail);
		assert.equal(run.testdataPath, undefined);
	}
});

test("a compile error or timeout is reported once and runs no case", async (t) => {
	const options = await fixture(t);
	const samples = [{ input: "", expected: "" }, { input: "", expected: "" }];
	const run = (source: string, timeoutMs: number) => runIoiTests({
		...options, mode: "sample", settings: { ...options.settings, timeoutMs },
		draft: { language: "cpp", samples, source },
	});
	await assert.rejects(run("console.error('expected ;'); process.exitCode = 2;", 30_000), /^Error: Compilation failed\. Exit code 2\nexpected ;/u);
	await assert.rejects(run("setInterval(() => {}, 1000)", 1_000), /^Error: Compilation failed\. Process exceeded the 1000ms timeout/u);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("slow compilation does not reduce the time a solution may use", async (t) => {
	const options = await fixture(t);
	const { cases: [result] } = await runIoiTests({
		...options, mode: "sample", settings: { ...options.settings, timeoutMs: 4_000 },
		draft: {
			language: "cpp", source: `setTimeout(() => { ${fakeCompiler} }, 2_500);`,
			samples: [{ input: "setTimeout(() => console.log('done'), 2_500)", expected: "done" }],
		},
	});
	assert.ok(result?.passed, result?.detail);
});

test("cancelling during compilation stops the compiler and removes the build", async (t) => {
	const options = await fixture(t);
	const controller = new AbortController();
	const marker = path.join(options.testdataPath, "compiling");
	const rejected = assert.rejects(runIoiTests({
		...options, signal: controller.signal, mode: "sample",
		draft: {
			language: "cpp", samples: [{ input: "", expected: "" }],
			source: `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`,
		},
	}), { name: "AbortError" });
	let pid = 0;
	try {
		for (let i = 0; i < 250 && !pid; i++) {
			await new Promise(resolve => setTimeout(resolve, 20));
			pid = Number(await readFile(marker, "utf8").catch(() => "0"));
		}
	} finally {
		controller.abort();
	}
	await rejected;
	assert.ok(pid);
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("Windows solutions can find the configured compiler's runtime outside PATH", { skip: process.platform !== "win32" }, async (t) => {
	const options = await fixture(t);
	const compiler = path.join(options.testdataPath, "ioi-compiler.exe");
	await copyFile(process.execPath, compiler);
	const originalPath = process.env.PATH;
	const { cases: [result] } = await runIoiTests({
		...options, mode: "sample",
		settings: { ...options.settings, gppExecutable: compiler },
		draft: {
			language: "cpp",
			source: `require("node:fs").copyFileSync(process.execPath, process.argv[3]);`,
			samples: [{
				input: `console.log(require("node:child_process").execFileSync("ioi-compiler.exe", ["-p", "42"]).toString())`,
				expected: "42",
			}],
		},
	});
	assert.ok(result?.passed, result?.detail);
	assert.equal(process.env.PATH, originalPath);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("testdata rejects redirects and incomplete pairs without launching the solution", async (t) => {
	const options = await fixture(t);
	const run = (testdataPath: string) => runIoiTests({
		...options, testdataPath, mode: "local", draft: { language: "python", samples: [], source: echo },
	});
	const redirected = path.join(options.testdataPath, "link");
	await symlink(options.tempRoot, redirected, "junction");
	await assert.rejects(run(redirected), /testdata directory/);
	await writeFile(path.join(options.testdataPath, "a.in"), "unpaired");
	await assert.rejects(run(options.testdataPath), /a\.out or a\.ans/);
	await mkdir(path.join(options.testdataPath, "a.out"));
	await assert.rejects(run(options.testdataPath), /regular file/);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("a truncated generator cannot create a false counterexample", async (t) => {
	const options = await fixture(t);
	await writeFile(path.join(options.testdataPath, "generator.py"), "console.log('x'.repeat(2048));");
	await writeFile(path.join(options.testdataPath, "brute.py"), echo);
	await assert.rejects(runIoiTests({
		...options,
		mode: "stress",
		settings: { ...options.settings, stdoutCapBytes: 1024 },
		draft: { language: "python", samples: [], source: "console.log(1)" },
	}), /generator\.py failed.+byte limit/);
	assert.deepEqual(await readdir(options.tempRoot), []);
});

test("stress runs generator.py with a seed and brute.py with stdin until the first counterexample", async (t) => {
	const options = await fixture(t);
	await writeFile(path.join(options.testdataPath, "generator.py"), "process.stdout.write(process.argv[2]);");
	await writeFile(path.join(options.testdataPath, "brute.py"), echo);
	const { cases } = await runIoiTests({
		...options,
		mode: "stress",
		draft: { language: "python", samples: [], source: "console.log(1)" },
	});
	assert.deepEqual(cases.map(c => c.passed), [true, false]);
	assert.equal(cases[1]?.input, "2");
	assert.equal(cases[1]?.expected, "2");
	assert.equal(cases[1]?.actual?.trim(), "1");
	assert.deepEqual(await readdir(options.tempRoot), []);
});
