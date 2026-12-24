import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { AttemptRecord } from "./attempts.ts";
import { IAIO_LIMITS, matchesWorkspace, type IaioRun, type IaioWorkspace } from "./iaio.ts";
import { MAX_WORKSPACE_PATH_LENGTH } from "./media.ts";
import type { AttemptMutationOutput, RunIaioEvaluationOutput, StudioState } from "./protocol.ts";
import { createClientRequestId, el, errorMessage, mountButton, wrapField } from "./ui-helpers.ts";

function renderRun(run: IaioRun, binding: IaioWorkspace | undefined, latest: boolean) {
	const item = el("details", "os-iaio-run");
	item.open = latest;
	const metrics = Object.entries(run.metrics).map(([name, value]) => `${name}: ${value}`).join(" · ");
	const previous = matchesWorkspace(run, binding) ? "" : " · Previous workspace snapshot";
	item.append(el("summary", undefined, `${new Date(run.createdAt).toLocaleString()} · ${metrics || run.process.status}${previous}`));
	item.append(el("p", "os-muted", `${run.workspace.directory} · ${run.workspace.script} · Exit ${run.process.exitCode ?? "unavailable"}`));
	if (run.diagnostic) item.append(el("p", "os-error", run.diagnostic));
	if (run.process.message && run.process.message !== run.diagnostic) {
		item.append(el("p", "os-muted", run.process.message));
	}
	const logs = el("details");
	logs.append(el("summary", undefined, "Evaluation logs"));
	for (const stream of ["stdout", "stderr"] as const) {
		const truncated = run.process[`${stream}Truncated`];
		if (!run.process[stream] && !truncated) continue;
		logs.append(el("strong", undefined, stream + (truncated ? " (truncated)" : "")), el("pre", undefined, run.process[stream]));
	}
	if (run.process.stdout || run.process.stderr) item.append(logs);
	return item;
}

export interface IaioFields {
	directory: string;
	script: string;
}

export function mountIaioWorkspace(options: {
	ctx: PluginFrontendContext;
	signal: AbortSignal;
	initialAttempt: AttemptRecord;
	defaultDirectory?: string;
	localDraft?: { iaio?: IaioFields };
	readOnly: boolean;
	getSnapshot(): StudioState | null;
	flush(): Promise<void>;
	publish(result: AttemptMutationOutput): void;
}) {
	const { ctx, initialAttempt, signal, readOnly } = options;
	const draft = options.localDraft?.iaio;
	let binding = initialAttempt.iaioWorkspace;
	let pending: "binding" | "evaluating" | undefined;
	let requestId: string | undefined;
	let cancellation: Promise<boolean> | undefined;
	const element = el("section", "os-attempt-section os-iaio");
	element.append(el("h4", "os-section-heading", "Local ML project"));
	const directory = el("input", "os-input");
	directory.name = "iaioDirectory";
	directory.value = draft?.directory ?? binding?.directory ?? options.defaultDirectory ?? "";
	directory.placeholder = "Absolute path to your project";
	const script = el("input", "os-input");
	script.name = "iaioScript";
	script.value = draft?.script ?? binding?.script ?? "";
	script.placeholder = "e.g. scripts/evaluate.py";
	for (const input of [directory, script]) {
		input.maxLength = MAX_WORKSPACE_PATH_LENGTH;
		input.addEventListener("input", () => {
			if (options.localDraft) options.localDraft.iaio = { directory: directory.value, script: script.value };
			status.textContent = "";
			refresh();
		}, { signal });
	}
	wrapField(element, "Project directory", directory);
	wrapField(element, "Evaluation script relative to project (optional)", script);
	const actions = el("div", "os-actions");
	const status = el("p", "os-muted");
	status.setAttribute("role", "status");
	const results = el("div", "os-iaio-results");
	const preview = el("details");
	const bind = mountButton(ctx.ui, actions, "Bind workspace", () => perform("binding"), signal);
	const run = mountButton(ctx.ui, actions, "Run Local Evaluation", () => perform("evaluating"), signal);
	const stop = mountButton(ctx.ui, actions, "Cancel run", cancel, signal, { variant: "ghost" });
	if (!readOnly) {
		element.append(
			el("p", "os-muted", "Bind to capture Python and notebook excerpts. Rebind or run again after editing. Submitting for critique shares the excerpts and local metrics with the coach."),
			el("p", "os-muted", 'Run uses the Python executable in Plugin Settings with your OS permissions, without a sandbox or AI calls. Print JSON on the last line, e.g. {"accuracy":0.9}.'),
			actions, status,
		);
	}
	element.append(preview, el("p", "os-muted", IAIO_LIMITS), results);

	function matchesBinding() {
		return directory.value.trim() === binding?.directory && script.value.trim() === binding.script;
	}

	function refresh() {
		directory.disabled = script.disabled = readOnly || !!pending;
		bind.update({ disabled: !!pending || !directory.value.trim() });
		run.update({ disabled: !!pending || !matchesBinding() || !binding?.script });
		stop.update({ disabled: pending !== "evaluating" || !!cancellation });
	}

	async function cancel() {
		if (pending !== "evaluating" || cancellation || ctx.signal.aborted) return;
		cancellation = requestId
			? ctx.call<{ cancelled: boolean }>("cancel-iaio-evaluation", { attemptId: initialAttempt.id, requestId })
				.then(result => result.cancelled, () => false)
			: Promise.resolve(true);
		refresh();
		if (!await cancellation && pending && !signal.aborted) {
			cancellation = undefined;
			status.textContent = "Cancellation unconfirmed. Try again if still running.";
			refresh();
		}
	}

	async function perform(action: "binding" | "evaluating") {
		if (readOnly || pending) return;
		pending = action;
		status.textContent = action === "binding" ? "Checking directory…" : "Running locally…";
		refresh();
		try {
			await options.flush();
			if (signal.aborted || cancellation) return;
			const state = options.getSnapshot();
			if (!state) throw new Error("Olympiad Studio state is not loaded.");
			const input = { attemptId: initialAttempt.id, expectedRevision: state.revisions.attempts };
			let result: RunIaioEvaluationOutput;
			if (action === "binding") {
				result = await ctx.call<AttemptMutationOutput>("bind-iaio-workspace", {
					...input, directory: directory.value.trim(), script: script.value.trim(),
				});
			} else {
				if (!matchesBinding()) throw new Error("Bind the updated workspace first.");
				requestId = createClientRequestId("iaio");
				result = await ctx.call<RunIaioEvaluationOutput>("run-iaio-evaluation", { ...input, requestId });
			}
			if (!signal.aborted) {
				if ("cancelled" in result) {
					status.textContent = "Run cancelled.";
					return;
				}
				options.publish(result);
				status.textContent = action === "binding" ? "Workspace bound." : "Evaluation finished.";
			}
		} catch (error) {
			if (!signal.aborted) status.textContent = errorMessage(error);
		} finally {
			if (await cancellation && !signal.aborted) status.textContent = "Run cancelled.";
			pending = undefined;
			requestId = undefined;
			cancellation = undefined;
			if (!signal.aborted) refresh();
		}
	}

	signal.addEventListener("abort", () => { void cancel(); }, { once: true });
	let previousRuns: IaioRun[] | undefined;
	return {
		element,
		get running() { return !!pending; },
		get unboundChanges() { return !!binding && !matchesBinding(); },
		sync(attempt: AttemptRecord) {
			const changed = JSON.stringify(binding) !== JSON.stringify(attempt.iaioWorkspace);
			if (changed && (pending === "binding" || matchesBinding())) {
				if (options.localDraft) delete options.localDraft.iaio;
				directory.value = attempt.iaioWorkspace?.directory ?? "";
				script.value = attempt.iaioWorkspace?.script ?? "";
			}
			binding = attempt.iaioWorkspace;
			preview.hidden = !binding;
			if (binding && (changed || !preview.childNodes.length)) {
				preview.replaceChildren(el("summary", undefined, "Code excerpts for critique"),
					el("pre", undefined, binding.codeSummary || "No matching Python or notebook code found."));
			}
			if (changed || JSON.stringify(previousRuns) !== JSON.stringify(attempt.iaioRuns)) {
				previousRuns = attempt.iaioRuns;
				results.replaceChildren(...(previousRuns ?? []).slice().reverse().map((item, i) => renderRun(item, binding, i === 0)));
			}
			refresh();
		},
	};
}
