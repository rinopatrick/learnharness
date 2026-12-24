import { lstat, opendir, readFile } from "node:fs/promises";
import path from "node:path";
import { type IoiCaseResult, type IoiDraft, type IoiMode, MAX_IOI_CASES, MAX_IOI_DETAIL } from "./ioi.ts";
import type { LocalVerifierSettings } from "./local-verifier.ts";
import { runLocalProcess, runLocalProcessSequence, type LocalProcessObservation } from "./subprocess-runner.ts";

interface IoiRunInput {
	readonly draft: IoiDraft;
	readonly mode: IoiMode;
	readonly testdataPath?: string;
	readonly settings: LocalVerifierSettings;
	readonly tempRoot: string;
	readonly signal: AbortSignal;
}

interface TestCase {
	name: string;
	input: string;
	expected: string;
}

function bounded(value: string): string {
	return value.length <= MAX_IOI_DETAIL ? value : value.slice(0, MAX_IOI_DETAIL - 1) + "…";
}

function failure(result: LocalProcessObservation): string | undefined {
	if (result.status !== "exited" || result.exitCode !== 0) {
		const reason = result.message ?? `Exit code ${result.exitCode}`;
		return result.stderr ? `${reason}\n${result.stderr}` : reason;
	}
	if (result.stdoutTruncated) return "Output exceeded the configured byte limit.";
	return undefined;
}

function tokens(text: string): string {
	return text.trim().replace(/\s+/gu, " ");
}

async function runCase(options: IoiRunInput, test: TestCase): Promise<IoiCaseResult> {
	const { draft, settings, tempRoot, signal } = options;
	const cpp = draft.language === "cpp";
	const binary = process.platform === "win32" ? "solution.exe" : "solution";
	const runtimeDirectory = process.platform === "win32" && path.isAbsolute(settings.gppExecutable)
		? path.dirname(settings.gppExecutable) : undefined;
	let elapsedMs = 0;
	const execution = {
		stdinUtf8: test.input,
		onElapsed: (ms: number) => { elapsedMs = ms; },
	};
	const results = await runLocalProcessSequence({
		...settings, tempRoot, signal,
		files: { [cpp ? "solution.cpp" : "solution.py"]: draft.source },
		steps: cpp ? [
			{ executable: settings.gppExecutable, args: ["solution.cpp", "-o", binary, "-std=c++17", "-O2"] },
			{ executable: `./${binary}`, args: [], runtimeDirectory, ...execution },
		] : [{ executable: settings.pythonExecutable, args: ["solution.py"], ...execution }],
	});
	const last = results[results.length - 1]!;
	const issue = failure(last);
	const passed = !issue && tokens(last.stdout) === tokens(test.expected);
	const detail = cpp && results.length === 1 ? `Compilation failed. ${issue}` : issue ?? (passed ? "Passed" : "Wrong answer");
	return {
		name: test.name, passed, elapsedMs, detail: bounded(detail),
		...(!passed && !issue ? {
			input: bounded(test.input), expected: bounded(test.expected), actual: bounded(last.stdout),
		} : {}),
	};
}

async function readAsset(directory: string, signal: AbortSignal, ...names: string[]): Promise<string> {
	for (const name of names) {
		signal.throwIfAborted();
		const file = path.join(directory, name);
		const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		if (!info) continue;
		if (!info.isFile() || info.size > 16 * 1024 * 1024) {
			throw new Error(`${name} must be a regular file of at most 16 MiB.`);
		}
		return readFile(file, { encoding: "utf8", signal });
	}
	throw new Error(`Missing IOI testdata. Provide ${names.join(" or ")}.`);
}

async function* localCases(directory: string, signal: AbortSignal): AsyncGenerator<TestCase> {
	const names: string[] = [];
	for await (const entry of await opendir(directory)) {
		signal.throwIfAborted();
		if (!entry.name.endsWith(".in")) continue;
		if (names.length >= MAX_IOI_CASES) throw new Error(`Run at most ${MAX_IOI_CASES} tests at once.`);
		names.push(entry.name);
	}
	if (!names.length) throw new Error("No .in tests found. Pair each .in file with a .out or .ans file.");
	for (const name of names.sort()) {
		const base = name.slice(0, -3);
		const input = await readAsset(directory, signal, name);
		const expected = await readAsset(directory, signal, base + ".out", base + ".ans");
		yield { name: name.slice(0, 256), input, expected };
	}
}

async function* stressCases(directory: string, options: IoiRunInput): AsyncGenerator<TestCase> {
	const { signal, tempRoot, settings } = options;
	const generator = await readAsset(directory, signal, "generator.py");
	const brute = await readAsset(directory, signal, "brute.py");
	async function runHelper(file: string, script: string, args: string[], stdinUtf8?: string): Promise<string> {
		const result = await runLocalProcess({
			...settings, tempRoot, signal,
			executable: settings.pythonExecutable,
			args: [file, ...args],
			files: { [file]: script },
			stdinUtf8,
		});
		const issue = failure(result);
		if (issue) throw new Error(bounded(`${file} failed. ${issue}`));
		return result.stdout;
	}
	for (let seed = 1; seed <= 10; seed++) {
		const input = await runHelper("generator.py", generator, [String(seed)]);
		const expected = await runHelper("brute.py", brute, [], input);
		yield { name: `Seed ${seed}`, input, expected };
	}
}

export async function runIoiTests(options: IoiRunInput): Promise<IoiCaseResult[]> {
	const { draft, mode, testdataPath, signal } = options;
	signal.throwIfAborted();
	if (!draft.source.trim()) throw new Error("Enter solution code before running tests.");
	const results: IoiCaseResult[] = [];
	if (mode === "sample") {
		if (!draft.samples.length || draft.samples.length > MAX_IOI_CASES) throw new Error(`Provide 1 to ${MAX_IOI_CASES} samples.`);
		for (const [i, sample] of draft.samples.entries()) {
			results.push(await runCase(options, { name: `Sample ${i + 1}`, ...sample }));
		}
		return results;
	}
	if (!testdataPath || !path.isAbsolute(testdataPath) || !(await lstat(testdataPath)).isDirectory()) {
		throw new Error("Configure an absolute IOI testdata directory on the Task.");
	}
	const cases = mode === "stress" ? stressCases(testdataPath, options) : localCases(testdataPath, signal);
	for await (const test of cases) {
		const result = await runCase(options, test);
		results.push(result);
		if (mode === "stress" && !result.passed) break;
	}
	return results;
}
