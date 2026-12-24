import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { cpp } from "@codemirror/lang-cpp";
import { python } from "@codemirror/lang-python";
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { AttemptRecord } from "./attempts.ts";
import {
	MAX_IOI_CASES, MAX_IOI_SAMPLE_FIELD, MAX_IOI_SOURCE, defaultIoiDraft, ioiInputsChanged,
	type IoiDraft, type IoiMode, type IoiRun,
} from "./ioi.ts";
import { createClientRequestId, el, errorMessage, lifetime, mountButton, setSelectValue, wrapField } from "./ui-helpers.ts";

const modes: Record<IoiMode, string> = { sample: "Run Sample", local: "Run Local Tests", stress: "Run Stress" };
const languages = { cpp, python };

interface PendingRun {
	id: string;
	dispatched: boolean;
	cancellation?: Promise<boolean>;
}

function renderResult(run: IoiRun) {
	const section = el("div", "os-ioi-run");
	const passed = run.cases.filter(test => test.passed).length;
	const heading = el("strong", undefined, `${modes[run.mode]} · ${passed}/${run.cases.length} passed`);
	const stale = el("span", "os-muted", "Stale result. Run again to check your changes.");
	section.append(heading, stale, el("p", "os-muted", run.disclaimer));
	for (const test of run.cases) {
		const row = el("details");
		row.open = !test.passed;
		const summary = el("summary", undefined, `${test.name} · ${test.passed ? "Pass" : "Fail"} · ${test.elapsedMs} ms`);
		row.append(summary, el("p", "os-muted", test.detail));
		for (const [label, text] of [["Input", test.input], ["Expected", test.expected], ["Actual", test.actual]]) {
			if (text !== undefined) row.append(el("strong", undefined, label), el("pre", undefined, text));
		}
		section.append(row);
	}
	return { section, stale, run };
}

export function mountIoiWorkspace(options: {
	ctx: PluginFrontendContext;
	signal: AbortSignal;
	initialAttempt: AttemptRecord;
	readOnly: boolean;
	onChange(draft: IoiDraft): void;
	run(mode: IoiMode, requestId: string, beginDispatch: () => boolean): Promise<void>;
}) {
	const { ctx, signal, initialAttempt, readOnly } = options;
	let draft = initialAttempt.ioiDraft ?? defaultIoiDraft();
	let saved = draft;
	let testdata: string | undefined;
	let pending: PendingRun | undefined;
	let rows: ReturnType<typeof renderResult>[] = [];

	const element = el("section", "os-attempt-section os-ioi");
	const header = el("div", "os-attempt-section-header");
	const select = el("select", "os-input");
	select.name = "ioiLanguage";
	select.setAttribute("aria-label", "Solution language");
	select.disabled = readOnly;
	for (const [value, label] of [["cpp", "C++"], ["python", "Python"]] as const) {
		const option = el("option", undefined, label);
		option.value = value;
		select.append(option);
	}
	setSelectValue(select, draft.language);
	header.append(el("h4", "os-section-heading", "IOI solution"), select);
	element.append(header);
	const language = new Compartment();
	let syncing = false;
	const editor = new EditorView({
		parent: element,
		doc: draft.source,
		extensions: [
			lineNumbers(), history(), bracketMatching(), keymap.of([...defaultKeymap, ...historyKeymap]),
			syntaxHighlighting(defaultHighlightStyle), language.of(languages[draft.language]()),
			EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
			EditorView.contentAttributes.of({ "aria-label": "IOI solution code" }),
			EditorView.updateListener.of(update => {
				if (update.docChanged && !syncing && !readOnly) change({ source: update.state.doc.toString() });
			}),
		],
	});
	select.addEventListener("change", () => {
		const value = select.value;
		if (value !== "cpp" && value !== "python") return;
		editor.dispatch({ effects: language.reconfigure(languages[value]()) });
		change({ language: value });
	}, { signal });

	const samples = el("div", "os-ioi-samples");
	element.append(samples);
	let sampleScope = lifetime(signal);
	function renderSamples() {
		sampleScope.abort();
		sampleScope = lifetime(signal);
		samples.replaceChildren();
		for (const [index, sample] of draft.samples.entries()) {
			const pair = el("div", "os-ioi-pair");
			for (const key of ["input", "expected"] as const) {
				const field = el("textarea", "os-input");
				field.readOnly = readOnly;
				field.spellcheck = false;
				field.maxLength = MAX_IOI_SAMPLE_FIELD;
				field.name = key === "input" ? "ioiInput" : "ioiExpected";
				field.value = sample[key];
				field.addEventListener("input", () => {
					const next = draft.samples.slice();
					next[index] = { ...next[index]!, [key]: field.value };
					change({ samples: next });
				}, { signal: sampleScope.signal });
				wrapField(pair, `Sample ${index + 1} ${key === "input" ? "input" : "expected output"}`, field);
			}
			if (!readOnly && draft.samples.length > 1) {
				mountButton(ctx.ui, pair, `Remove sample ${index + 1}`, () => {
					change({ samples: draft.samples.filter((_, i) => i !== index) });
					renderSamples();
				}, sampleScope.signal, { variant: "ghost" });
			}
			samples.append(pair);
		}
		if (!readOnly) mountButton(ctx.ui, samples, "Add sample", () => {
			change({ samples: [...draft.samples, { input: "", expected: "" }] });
			renderSamples();
		}, sampleScope.signal, { disabled: draft.samples.length >= MAX_IOI_CASES });
	}
	renderSamples();

	const paths = el("p", "os-muted");
	const actions = el("div", "os-actions");
	const status = el("p", "os-muted");
	status.setAttribute("role", "status");
	const error = el("p", "os-error");
	error.setAttribute("role", "alert");
	const results = el("div", "os-ioi-results");
	const buttons = (Object.keys(modes) as IoiMode[]).map(mode => ({
		mode, button: mountButton(ctx.ui, actions, modes[mode], () => run(mode), signal),
	}));
	const cancelButton = mountButton(ctx.ui, actions, "Cancel run", cancel, signal, { variant: "ghost" });
	if (!readOnly) {
		element.append(
			el("p", "os-muted", "Local runs are not sandboxed. Code runs with your operating-system user permissions. Only run code and scripts you trust. The AI coach stays silent."),
			paths, actions, status, error,
		);
	}
	element.append(results);

	function refresh() {
		for (const row of rows) {
			row.stale.hidden = !(row.run.stale || ioiInputsChanged(row.run.mode, saved, draft));
		}
		for (const { mode, button } of buttons) {
			button.update({ disabled: !!pending || !draft.source.trim() || draft.source.length > MAX_IOI_SOURCE ||
				(mode === "sample" ? !draft.samples.length : !testdata) });
		}
		cancelButton.update({ disabled: !pending || !!pending.cancellation });
	}

	function change(patch: Partial<IoiDraft>) {
		draft = { ...draft, ...patch };
		options.onChange(draft);
		status.textContent = draft.source.length > MAX_IOI_SOURCE
			? `Shorten your code to ${MAX_IOI_SOURCE} characters to save and run it.` : "";
		refresh();
	}

	async function requestCancellation(request: PendingRun): Promise<boolean> {
		if (!request.dispatched) return true;
		try {
			const result = await ctx.call<{ cancelled: boolean }>("cancel-ioi-tests", {
				attemptId: initialAttempt.id, requestId: request.id,
			});
			return result.cancelled;
		} catch (cause) {
			if (!signal.aborted) error.textContent = errorMessage(cause);
			return false;
		}
	}

	async function cancel() {
		if (!pending || pending.cancellation || ctx.signal.aborted) return;
		const request = pending;
		request.cancellation = requestCancellation(request);
		status.textContent = "Cancelling…";
		error.textContent = "";
		refresh();
		if (!await request.cancellation && pending === request && !signal.aborted) {
			request.cancellation = undefined;
			status.textContent = "Cancellation was not confirmed. Try again if the run is still active.";
			refresh();
		}
	}

	async function run(mode: IoiMode) {
		if (pending || readOnly) return;
		const request: PendingRun = { id: createClientRequestId("ioi"), dispatched: false };
		pending = request;
		status.textContent = "Running locally…";
		error.textContent = "";
		refresh();
		let failure: string | undefined;
		try {
			await options.run(mode, request.id, () => {
				if (request.cancellation) return false;
				request.dispatched = true;
				return true;
			});
		} catch (cause) {
			failure = errorMessage(cause);
		}
		const cancelled = request.cancellation && await request.cancellation;
		pending = undefined;
		if (!signal.aborted) {
			status.textContent = cancelled ? "Run cancelled." : "";
			if (failure && !cancelled) error.textContent = failure;
			refresh();
		}
	}

	signal.addEventListener("abort", () => {
		void cancel();
		editor.destroy();
	}, { once: true });

	return {
		element,
		get running() { return !!pending; },
		sync(attempt: AttemptRecord, directory: string | undefined, dirty?: IoiDraft) {
			saved = attempt.ioiDraft ?? defaultIoiDraft();
			testdata = directory;
			paths.textContent = directory
				? `Local tests compare .in files with .out or .ans files in ${directory}. Run Stress executes ${directory}/generator.py and ${directory}/brute.py with seeds 1 to 10 until the first mismatch.`
				: "Attach a testdata directory to the task to run local tests and stress tests.";
			if (!dirty) {
				const prior = draft;
				draft = saved;
				if (prior.language !== draft.language || prior.source !== draft.source) {
					syncing = true;
					try {
						setSelectValue(select, draft.language);
						editor.dispatch({
							changes: { from: 0, to: editor.state.doc.length, insert: draft.source },
							effects: language.reconfigure(languages[draft.language]()),
						});
					} finally {
						syncing = false;
					}
				}
				if (JSON.stringify(prior.samples) !== JSON.stringify(draft.samples)) renderSamples();
			}
			const runs = attempt.ioiRuns ?? [];
			if (JSON.stringify(runs) !== JSON.stringify(rows.map(row => row.run))) {
				rows = runs.map(renderResult);
				results.replaceChildren(...rows.map(row => row.section));
			}
			refresh();
		},
	};
}
