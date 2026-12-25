import { MAX_WORKSPACE_PATH_LENGTH } from "./media.ts";

export const IOI_TIMING_DISCLAIMER =
	"Local wall-clock timings are machine-dependent estimates. They are not sandboxed Online Judge time or memory limit (TL/ML) verdicts.";
export const MAX_IOI_CASES = 100;
export const MAX_IOI_DETAIL = 2048;
export const MAX_IOI_SOURCE = 60_000;
export const MAX_IOI_SAMPLE_FIELD = 65_536;

export type IoiMode = "sample" | "local" | "stress";

export interface IoiDraft {
	language: "cpp" | "python";
	source: string;
	samples: { input: string; expected: string }[];
}

export interface IoiCaseResult {
	name: string;
	passed: boolean;
	elapsedMs: number;
	detail: string;
	input?: string;
	expected?: string;
	actual?: string;
}

export interface IoiRun {
	mode: IoiMode;
	/** Always set for local and stress runs. Set for a sample run only when it used a grader. */
	testdataPath?: string;
	disclaimer: string;
	stale: boolean;
	cases: IoiCaseResult[];
}

export function defaultIoiDraft(): IoiDraft {
	return { language: "cpp", source: "", samples: [{ input: "", expected: "" }] };
}

export function isIoiMode(value: unknown): value is IoiMode {
	return value === "sample" || value === "local" || value === "stress";
}

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value) &&
		Object.keys(value).every((key) => keys.includes(key));
}

function text(value: unknown, limit: number): value is string {
	return typeof value === "string" && value.length <= limit;
}

export function isIoiDraft(value: unknown): value is IoiDraft {
	return record(value, ["language", "source", "samples"]) &&
		(value.language === "cpp" || value.language === "python") &&
		text(value.source, MAX_IOI_SOURCE) &&
		Array.isArray(value.samples) && value.samples.length <= MAX_IOI_CASES &&
		value.samples.every((pair: unknown) =>
			record(pair, ["input", "expected"]) &&
			text(pair.input, MAX_IOI_SAMPLE_FIELD) && text(pair.expected, MAX_IOI_SAMPLE_FIELD));
}

function isCaseResult(value: unknown): value is IoiCaseResult {
	return record(value, ["name", "passed", "elapsedMs", "detail", "input", "expected", "actual"]) &&
		text(value.name, 256) && typeof value.passed === "boolean" &&
		typeof value.elapsedMs === "number" && Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0 &&
		text(value.detail, MAX_IOI_DETAIL) &&
		[value.input, value.expected, value.actual].every((v) => v === undefined || text(v, MAX_IOI_DETAIL));
}

export function isIoiRunList(value: unknown): value is IoiRun[] {
	if (!Array.isArray(value) || value.length > 3) return false;
	const seen = new Set<IoiMode>();
	for (const run of value) {
		if (!record(run, ["mode", "testdataPath", "disclaimer", "stale", "cases"]) || !isIoiMode(run.mode) ||
			!(text(run.testdataPath, MAX_WORKSPACE_PATH_LENGTH) || (run.mode === "sample" && run.testdataPath === undefined)) ||
			seen.has(run.mode) || run.disclaimer !== IOI_TIMING_DISCLAIMER || typeof run.stale !== "boolean" ||
			!Array.isArray(run.cases) || !run.cases.length || run.cases.length > MAX_IOI_CASES ||
			!run.cases.every(isCaseResult)) return false;
		seen.add(run.mode);
	}
	return true;
}

export function ioiInputsChanged(mode: IoiMode, prior: IoiDraft, next: IoiDraft): boolean {
	return prior.language !== next.language || prior.source !== next.source ||
		(mode === "sample" && JSON.stringify(prior.samples) !== JSON.stringify(next.samples));
}

export function updateIoiDraft(
	attempt: { trackId: string; ioiDraft?: IoiDraft; ioiRuns?: IoiRun[] },
	draft: IoiDraft,
): void {
	if (attempt.trackId !== "IOI" || !isIoiDraft(draft)) throw new Error("Invalid ioiDraft for this attempt.");
	const prior = attempt.ioiDraft;
	for (const run of attempt.ioiRuns ?? []) {
		if (!prior || ioiInputsChanged(run.mode, prior, draft)) run.stale = true;
	}
	attempt.ioiDraft = structuredClone(draft);
}
