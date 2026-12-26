import { lstat, opendir, readFile } from "node:fs/promises";
import path from "node:path";
import { type IoiCaseResult, type IoiDraft, type IoiMode, MAX_IOI_CASES, MAX_IOI_DETAIL } from "./ioi.ts";
import type { LocalVerifierSettings } from "./local-verifier.ts";
import {
	observeProcess, runLocalProcess, runLocalProcessSequence, withTempWorkspace, type LocalProcessObservation,
} from "./subprocess-runner.ts";

interface IoiRunInput {
	readonly draft: IoiDraft;
	readonly mode: IoiMode;
	readonly testdataPath?: string;
	readonly settings: LocalVerifierSettings;
	readonly tempRoot: string;
	readonly signal: AbortSignal;
}

export interface IoiRunOutput {
	readonly cases: IoiCaseResult[];
	/** The testdata directory, when this run used files from it. */
	readonly testdataPath?: string;
}

const MAX_GRADER_FILES = 33;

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

/** Read grader.cpp and the top-level headers, or nothing when the directory has no grader. */
async function readGrader(directory: string, signal: AbortSignal): Promise<Record<string, string> | undefined> {
	const names: string[] = [];
	for await (const { name } of await opendir(directory)) {
		signal.throwIfAborted();
		if (name === "grader.cpp" || name.endsWith(".h")) names.push(name);
	}
	if (!names.includes("grader.cpp")) return undefined;
	if (names.length > MAX_GRADER_FILES) throw new Error(`Keep at most ${MAX_GRADER_FILES - 1} .h files next to grader.cpp.`);
	const files: Record<string, string> = {};
	for (const name of names) files[name] = await readAsset(directory, signal, name);
	return files;
}

/** Compile solution.cpp in `directory` and return the program's absolute path. */
async function compile(options: IoiRunInput, directory: string, withGrader: boolean): Promise<string> {
	const { settings, signal } = options;
	const binary = process.platform === "win32" ? "solution.exe" : "solution";
	const result = await observeProcess(directory, {
		...settings, signal,
		executable: settings.gppExecutable,
		args: ["solution.cpp", ...(withGrader ? ["grader.cpp"] : []), "-o", binary, "-std=c++17", "-O2"],
	});
	const issue = failure({ ...result, stdoutTruncated: false });
	if (issue) throw new Error(bounded(`Compilation failed. ${issue}`));
	return path.join(directory, binary);
}

async function runCase(options: IoiRunInput, test: TestCase, program?: string): Promise<IoiCaseResult> {
	const { draft, settings, tempRoot, signal } = options;
	const runtimeDirectory = process.platform === "win32" && path.isAbsolute(settings.gppExecutable)
		? path.dirname(settings.gppExecutable) : undefined;
	let elapsedMs = 0;
	const [result] = await runLocalProcessSequence({
		...settings, tempRoot, signal,
		files: program ? {} : { "solution.py": draft.source },
		steps: [{
			...(program ? { executable: program, args: [], runtimeDirectory }
				: { executable: settings.pythonExecutable, args: ["solution.py"] }),
			stdinUtf8: test.input,
			onElapsed: (ms: number) => { elapsedMs = ms; },
		}],
	});
	const issue = failure(result!);
	const passed = !issue && tokens(result!.stdout) === tokens(test.expected);
	const detail = issue ?? (passed ? "Passed" : "Wrong answer");
	return {
		name: test.name, passed, elapsedMs, detail: bounded(detail),
		...(!passed && !issue ? {
			input: bounded(test.input), expected: bounded(test.expected), actual: bounded(result!.stdout),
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

async function isTestdataDirectory(directory: string): Promise<boolean> {
	if (!path.isAbsolute(directory)) return false;
	const info = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	return info?.isDirectory() ?? false;
}

async function* selectCases(options: IoiRunInput): AsyncGenerator<TestCase> {
	const { draft, mode, testdataPath, signal } = options;
	if (mode === "sample") {
		if (!draft.samples.length || draft.samples.length > MAX_IOI_CASES) throw new Error(`Provide 1 to ${MAX_IOI_CASES} samples.`);
		for (const [i, sample] of draft.samples.entries()) yield { name: `Sample ${i + 1}`, ...sample };
		return;
	}
	if (!testdataPath || !await isTestdataDirectory(testdataPath)) {
		throw new Error("Configure an absolute IOI testdata directory on the Task.");
	}
	yield* mode === "stress" ? stressCases(testdataPath, options) : localCases(testdataPath, signal);
}

async function runCases(options: IoiRunInput, build?: { directory: string; withGrader: boolean }): Promise<IoiCaseResult[]> {
	const results: IoiCaseResult[] = [];
	let program: string | undefined;
	for await (const test of selectCases(options)) {
		if (build) program ??= await compile(options, build.directory, build.withGrader);
		const result = await runCase(options, test, program);
		results.push(result);
		if (options.mode === "stress" && !result.passed) break;
	}
	return results;
}

export async function runIoiTests(options: IoiRunInput): Promise<IoiRunOutput> {
	const { draft, mode, testdataPath, tempRoot, signal } = options;
	signal.throwIfAborted();
	if (!draft.source.trim()) throw new Error("Enter solution code before running tests.");
	const grader = testdataPath && await isTestdataDirectory(testdataPath)
		? await readGrader(testdataPath, signal) : undefined;
	const used = grader || mode !== "sample" ? { testdataPath } : {};
	if (draft.language !== "cpp") {
		if (grader) throw new Error("This Task provides grader.cpp, which needs a C++ solution. Switch the language to C++.");
		return { ...used, cases: await runCases(options) };
	}
	const cases = await withTempWorkspace(
		{ tempRoot, signal, files: { ...grader, "solution.cpp": draft.source } },
		(directory) => runCases(options, { directory, withGrader: !!grader }),
	);
	return { ...used, cases };
}
