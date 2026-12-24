import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isPlainObject } from "./domain.ts";
import { isMetricMap, isWorkspacePath, MAX_CODE_SUMMARY, type IaioWorkspace } from "./iaio.ts";
import type { LocalVerifierSettings } from "./local-verifier.ts";
import { observeProcess, type LocalProcessObservation } from "./subprocess-runner.ts";

async function projectDirectory(value: unknown): Promise<string> {
	if (!isWorkspacePath(value) || !path.isAbsolute(value) || /^[\\/]{2}/u.test(value) ||
		value.split(/[\\/]/u).includes("..") || value === path.parse(value).root) {
		throw new Error("Choose an absolute local project directory without parent traversal.");
	}
	try {
		const directory = await realpath(value);
		if (directory !== path.parse(directory).root && (await stat(directory)).isDirectory()) return directory;
	} catch {
		// Report missing and inaccessible directories the same way.
	}
	throw new Error("Cannot open the project directory. Check its location and read permissions.");
}

async function scriptPath(directory: string, script: unknown): Promise<string> {
	if (!isWorkspacePath(script) || path.win32.isAbsolute(script) ||
		script.includes(":") || script.split(/[\\/]/u).includes("..")) {
		throw new Error("Use a relative evaluation script path inside the project directory.");
	}
	const file = await realpath(path.resolve(directory, script)).catch(() => undefined);
	if (!file || !(await stat(file).catch(() => undefined))?.isFile()) {
		throw new Error("Evaluation script missing. Check the script path and read permissions.");
	}
	const relative = path.relative(directory, file);
	if (path.isAbsolute(relative) || relative.split(path.sep)[0] === "..") {
		throw new Error("The evaluation script must stay inside the project directory.");
	}
	return file;
}

function notebookCode(text: string): string {
	const notebook: unknown = JSON.parse(text);
	if (!isPlainObject(notebook) || !Array.isArray(notebook.cells)) return "";
	return notebook.cells.flatMap(cell => {
		if (!isPlainObject(cell) || cell.cell_type !== "code") return [];
		return Array.isArray(cell.source) ? cell.source.join("") : String(cell.source ?? "");
	}).join("\n");
}

async function codeSummary(directory: string): Promise<string> {
	const entries = await opendir(directory);
	let scanned = 0;
	const names: string[] = [];
	for await (const entry of entries) {
		if (++scanned > 256) break;
		if (entry.isFile() && !entry.name.startsWith(".") && /\.(py|ipynb)$/iu.test(entry.name)) names.push(entry.name);
	}
	let summary = "";
	for (const name of names.sort().slice(0, 6)) {
		const file = path.join(directory, name);
		try {
			if (!(await lstat(file)).isFile() || path.dirname(await realpath(file)) !== directory) continue;
			const handle = await open(file, "r");
			let text: string;
			try {
				const { buffer, bytesRead } = await handle.read(Buffer.alloc(256 * 1024));
				text = buffer.toString("utf8", 0, bytesRead);
			} finally {
				await handle.close();
			}
			if (name.toLowerCase().endsWith(".ipynb")) text = notebookCode(text);
			const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(line =>
				/^(def |class |import |from )|split|fold|train|valid|test|fit|predict|transform|model|loss|score|metric|optim|epoch|seed|learning_rate/iu.test(line));
			if (lines.length) summary += name + ":\n" + lines.join("\n").slice(0, 1200) + "\n";
		} catch {
			continue;
		}
	}
	return summary.slice(0, MAX_CODE_SUMMARY);
}

export async function bindIaioWorkspace(folder: unknown, script: unknown): Promise<IaioWorkspace> {
	const directory = await projectDirectory(folder);
	if (typeof script !== "string") throw new Error("Specify a relative script path or leave it blank.");
	if (script) await scriptPath(directory, script);
	return { directory, script, codeSummary: await codeSummary(directory) };
}

function readMetrics(result: LocalProcessObservation): Record<string, number> {
	if (result.status !== "exited" || result.exitCode !== 0 || result.stdoutTruncated) return {};
	const output = result.stdout.trim();
	for (const candidate of [output, output.slice(output.lastIndexOf("\n") + 1)]) {
		try {
			const parsed: unknown = JSON.parse(candidate);
			const metrics = isPlainObject(parsed) && isPlainObject(parsed.metrics) ? parsed.metrics : parsed;
			if (isMetricMap(metrics)) return metrics;
		} catch {
			continue;
		}
	}
	return {};
}

function diagnostic(result: LocalProcessObservation, hasMetrics: boolean): string {
	if (result.status === "launch_error") return "Cannot start the runtime. Check the Python executable in Plugin Settings.";
	if (result.status !== "exited") return result.message ?? "Evaluation stopped.";
	if (result.exitCode !== 0) return "Evaluation failed. Check the logs, dataset paths and project dependencies.";
	if (result.stdoutTruncated) return "Output truncated. Reduce logging or increase the stdout cap in Plugin Settings.";
	return hasMetrics ? "" : 'No metrics found. Print a numeric JSON object such as {"accuracy":0.9} on the final line.';
}

export async function runIaioEvaluation(
	binding: IaioWorkspace, settings: LocalVerifierSettings, signal: AbortSignal,
) {
	if (!binding.script) throw new Error("Bind an evaluation script before running.");
	const directory = await projectDirectory(binding.directory);
	if (directory !== binding.directory) throw new Error("Project directory changed. Bind the workspace again.");
	const workspace = { ...binding, codeSummary: await codeSummary(directory) };
	const script = await scriptPath(directory, binding.script);
	const result = await observeProcess(directory, {
		executable: settings.pythonExecutable, args: [script], signal,
		timeoutMs: settings.timeoutMs, stdoutCapBytes: settings.stdoutCapBytes, stderrCapBytes: settings.stderrCapBytes,
	});
	const metrics = readMetrics(result);
	return { workspace, process: result, metrics, diagnostic: diagnostic(result, Object.keys(metrics).length > 0) };
}
