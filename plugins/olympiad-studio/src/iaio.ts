import { isPlainObject } from "./domain.ts";
import type { LocalProcessObservation } from "./local-process.ts";
import { MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES } from "./local-verifier.ts";
import { hasExactKeys, isValidIsoTimestamp, MAX_WORKSPACE_PATH_LENGTH } from "./media.ts";
import { isValidLocalProcessObservation } from "./verification-records.ts";

export const MAX_IAIO_RUNS = 10;
export const MAX_CODE_SUMMARY = 6000;
export const IAIO_LIMITS = "Local metrics depend on the learner's dataset, split and runtime. Code excerpts are incomplete. Hidden tests and generalization are unverified.";

export interface IaioWorkspace {
	directory: string;
	script: string;
	codeSummary: string;
}

export interface IaioRun {
	workspace: IaioWorkspace;
	createdAt: string;
	process: LocalProcessObservation;
	metrics: Record<string, number>;
	diagnostic: string;
}

export function isWorkspacePath(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_WORKSPACE_PATH_LENGTH &&
		value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function isIaioWorkspace(value: unknown): value is IaioWorkspace {
	return isPlainObject(value) && hasExactKeys(value, ["directory", "script", "codeSummary"]) &&
		isWorkspacePath(value.directory) && (value.script === "" || isWorkspacePath(value.script)) &&
		typeof value.codeSummary === "string" && value.codeSummary.length <= MAX_CODE_SUMMARY;
}

export function isMetricMap(value: unknown): value is Record<string, number> {
	if (!isPlainObject(value)) return false;
	const entries = Object.entries(value);
	return entries.length <= 64 && entries.every(([key, score]) =>
		/^[\w][\w ./%-]{0,63}$/u.test(key) && key !== "__proto__" && Number.isFinite(score));
}

export function isIaioRunList(value: unknown): value is IaioRun[] {
	return Array.isArray(value) && value.length <= MAX_IAIO_RUNS && value.every(run =>
		isPlainObject(run) && hasExactKeys(run, ["workspace", "createdAt", "process", "metrics", "diagnostic"]) &&
		isIaioWorkspace(run.workspace) && run.workspace.script && isValidIsoTimestamp(run.createdAt) &&
		isValidLocalProcessObservation(run.process) &&
		run.process.stdout.length <= MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES &&
		run.process.stderr.length <= MAX_LOCAL_VERIFIER_OUTPUT_CAP_BYTES &&
		isMetricMap(run.metrics) && typeof run.diagnostic === "string" && run.diagnostic.length <= 2000);
}

export function matchesWorkspace(run: IaioRun, workspace: IaioWorkspace | undefined): boolean {
	return run.workspace.directory === workspace?.directory && run.workspace.script === workspace.script &&
		run.workspace.codeSummary === workspace.codeSummary;
}
