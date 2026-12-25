import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import type { LocalProcessObservation, LocalProcessStatus } from "./local-process.ts";

export {
	LOCAL_PROCESS_STATUSES,
	type LocalProcessObservation,
	type LocalProcessStatus,
} from "./local-process.ts";

export interface RunLocalProcessInput {
	readonly executable: string;
	readonly args: readonly string[];
	readonly stdinUtf8?: string;
	readonly timeoutMs: number;
	readonly stdoutCapBytes: number;
	readonly stderrCapBytes: number;
	readonly tempRoot: string;
	readonly signal?: AbortSignal;
	readonly files?: Readonly<Record<string, string>>;
}

export interface RunLocalProcessStep {
	readonly executable: string;
	readonly args: readonly string[];
	readonly stdinUtf8?: string;
	readonly runtimeDirectory?: string;
	readonly onElapsed?: (elapsedMs: number) => void;
}

function checkAbort(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException("Local verification aborted", "AbortError");
}

function capture(limit: number) {
	const bytes = Buffer.alloc(limit);
	let length = 0;
	let truncated = false;
	return {
		append(chunk: Buffer) {
			const remaining = limit - length;
			const count = Math.min(remaining, chunk.length);
			chunk.copy(bytes, length, 0, count);
			length += count;
			if (chunk.length > remaining) truncated = true;
		},
		text() {
			return truncateUtf8Safe(bytes.subarray(0, length), truncated).text;
		},
		truncated: () => truncated,
	};
}

export function truncateUtf8Safe(
	bytes: Buffer,
	truncated: boolean,
): { readonly text: string; readonly truncated: boolean } {
	let end = bytes.length;
	if (truncated && end > 0) {
		let start = end - 1;
		while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start--;
		const lead = bytes[start]!;
		const width =
			lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xc2 && lead <= 0xdf ? 2 : 1;
		if (end - start < width) end = start;
	}
	return { text: bytes.subarray(0, end).toString("utf8"), truncated };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function observeProcess(
	cwd: string,
	input: Pick<RunLocalProcessInput, "timeoutMs" | "stdoutCapBytes" | "stderrCapBytes" | "signal"> & RunLocalProcessStep,
): Promise<LocalProcessObservation> {
	const { signal } = input;
	checkAbort(signal);
	const stdout = capture(input.stdoutCapBytes);
	const stderr = capture(input.stderrCapBytes);
	const result = (
		status: LocalProcessStatus,
		exitCode: number | null,
		message?: string,
	): LocalProcessObservation => ({
		status,
		exitCode,
		stdout: stdout.text(),
		stderr: stderr.text(),
		stdoutTruncated: stdout.truncated(),
		stderrTruncated: stderr.truncated(),
		...(message === undefined ? {} : { message }),
	});

	let child;
	const startedAt = performance.now();
	try {
		child = spawn(input.executable, [...input.args], {
			cwd,
			env: input.runtimeDirectory
				? { ...process.env, PATH: [input.runtimeDirectory, process.env.PATH].filter(Boolean).join(path.delimiter) }
				: process.env,
			shell: false,
			windowsHide: true,
			detached: process.platform !== "win32",
			stdio: ["pipe", "pipe", "pipe"],
		});
	} catch (error) {
		checkAbort(signal);
		return result("launch_error", null, `Could not launch process: ${errorMessage(error)}`);
	}

	return new Promise<LocalProcessObservation>((resolve, reject) => {
		let timedOut = false;
		let launchError: Error | undefined;
		let rootExited = false;
		let pipesClosed = false;
		let finishing = false;
		let exitCode: number | null = null;
		let exitSignal: NodeJS.Signals | null = null;
		let endedAt: number | undefined;
		let termination: Promise<void> | undefined;
		const terminate = (): Promise<void> => {
			endedAt ??= performance.now();
			if (termination) return termination;
			if (child.pid === undefined) return Promise.resolve();
			if (process.platform !== "win32") {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch {
					/* The group may already be gone or have escaped. */
				}
				if (!rootExited) child.kill("SIGKILL");
				termination = Promise.resolve();
			} else {
				termination = new Promise<void>((done) => {
					const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
						stdio: "ignore",
						windowsHide: true,
						shell: false,
					});
					killer.on("error", () => {
						child.kill("SIGKILL");
					});
					killer.on("close", () => {
						child.kill("SIGKILL");
						done();
					});
				});
			}
			return termination;
		};
		const finalize = () => {
			if (finishing || !rootExited || (!pipesClosed && !timedOut && !signal?.aborted)) return;
			finishing = true;
			clearTimeout(timer);
			void (async () => {
				try {
					await terminate();
					checkAbort(signal);
					input.onElapsed?.(Math.ceil((endedAt ?? performance.now()) - startedAt));
					if (timedOut) {
						resolve(result("timed_out", exitCode, `Process exceeded the ${input.timeoutMs}ms timeout`));
					} else if (launchError) {
						resolve(result("launch_error", null, `Could not launch process: ${launchError.message}`));
					} else if (exitSignal !== null) {
						resolve(result("signaled", exitCode, `Process terminated by signal ${exitSignal}`));
					} else if (exitCode === null) {
						resolve(result("launch_error", null, "Process exited without an exit code"));
					} else {
						resolve(result("exited", exitCode));
					}
				} catch (error) {
					reject(error);
				} finally {
					signal?.removeEventListener("abort", onAbort);
				}
			})();
		};
		const stop = () => {
			void terminate();
			child.stdin.destroy();
			child.stdout.destroy();
			child.stderr.destroy();
			finalize();
		};
		const onAbort = () => {
			stop();
		};
		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, input.timeoutMs);
		signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout.on("data", (chunk: Buffer) => {
			stdout.append(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr.append(chunk);
		});
		child.stdin.on("error", () => {});
		child.on("error", (error) => {
			launchError = error;
			if (child.pid === undefined) rootExited = true;
			void terminate();
			finalize();
		});
		child.on("exit", (code, observedSignal) => {
			rootExited = true;
			exitCode = code;
			exitSignal = observedSignal;
			void terminate();
			finalize();
		});
		child.on("close", (code, observedSignal) => {
			if (!rootExited) {
				rootExited = true;
				exitCode = code;
				exitSignal = observedSignal;
			}
			pipesClosed = true;
			finalize();
		});
		if (input.stdinUtf8 !== undefined) {
			child.stdin.end(input.stdinUtf8, "utf8");
		} else {
			child.stdin.end();
		}
		if (signal?.aborted) onAbort();
	});
}

async function writeWorkspaceFiles(
	workspace: string,
	files: Readonly<Record<string, string>> | undefined,
): Promise<void> {
	if (!files) return;
	const { writeFile } = await import("node:fs/promises");
	for (const [name, contents] of Object.entries(files)) {
		if (!name || name === "." || name === ".." || /[/\\\0]/u.test(name) || path.isAbsolute(name)) {
			throw new Error("Workspace file names must be a single safe path segment");
		}
		await writeFile(path.join(workspace, name), contents, "utf8");
	}
}

export async function runLocalProcess(input: RunLocalProcessInput): Promise<LocalProcessObservation> {
	const steps: RunLocalProcessStep[] = [{ executable: input.executable, args: input.args, stdinUtf8: input.stdinUtf8 }];
	const results = await runLocalProcessSequence({ ...input, steps });
	return results[results.length - 1]!;
}

/** Give `use` a fresh directory under `tempRoot`, and remove it however `use` ends. */
export async function withTempWorkspace<T>(
	input: Pick<RunLocalProcessInput, "tempRoot" | "files" | "signal">,
	use: (workspace: string) => Promise<T>,
): Promise<T> {
	checkAbort(input.signal);
	let workspace: string | undefined;
	try {
		await mkdir(input.tempRoot, { recursive: true });
		checkAbort(input.signal);
		workspace = await mkdtemp(path.join(input.tempRoot, "verify-"));
		checkAbort(input.signal);
		await writeWorkspaceFiles(workspace, input.files);
		checkAbort(input.signal);
		return await use(workspace);
	} finally {
		try {
			if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
		} finally {
			checkAbort(input.signal);
		}
	}
}

export async function runLocalProcessSequence(
	input: Omit<RunLocalProcessInput, "executable" | "args" | "stdinUtf8"> & {
		readonly steps: readonly RunLocalProcessStep[];
	},
): Promise<LocalProcessObservation[]> {
	checkAbort(input.signal);
	if (input.steps.length === 0) {
		throw new Error("At least one process step is required.");
	}
	return withTempWorkspace(input, async (workspace) => {
		const observations: LocalProcessObservation[] = [];
		const startedAt = Date.now();
		for (const step of input.steps) {
			const remainingMs = input.timeoutMs - (Date.now() - startedAt);
			if (remainingMs <= 0) {
				observations.push({
					status: "timed_out",
					exitCode: null,
					stdout: "",
					stderr: "",
					stdoutTruncated: false,
					stderrTruncated: false,
					message: `Process exceeded the ${input.timeoutMs}ms timeout`,
				});
				break;
			}
			const observation = await observeProcess(workspace, {
				...input,
				...step,
				timeoutMs: remainingMs,
			});
			observations.push(observation);
			if (observation.status !== "exited" || observation.exitCode !== 0) break;
		}
		return observations;
	});
}
