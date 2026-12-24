import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { AttemptWorkspaceDeps } from "./attempt-workspace-view.ts";
import { hasSubmittableAttemptWork, type AttemptRecord } from "./attempts.ts";
import { formatCritiqueScoreLabel, type AttemptCritiqueRecord } from "./critique.ts";
import {
	ERROR_TAXONOMY_BY_TAG,
	MAX_POSTMORTEM_GAP_SUMMARY_LENGTH,
	MAX_POSTMORTEM_REFLECTION_LENGTH,
	addDaysToCalendarDate,
	buildAttemptHandoffContext,
	buildPracticeHandoffDraft,
	buildTeachHandoffDraft,
	getErrorTaxonomyForTrack,
	isoToCalendarDate,
} from "./postmortem.ts";
import type { SaveAttemptPostmortemInput, SaveAttemptPostmortemOutput, StudioState } from "./protocol.ts";
import type { PublicTaskView } from "./tasks.ts";
import { el, errorMessage, mountButton, mountMarkdownBlock, wrapField } from "./ui-helpers.ts";

function renderCritique(
	ctx: PluginFrontendContext,
	critique: AttemptCritiqueRecord,
	signal: AbortSignal,
): HTMLElement {
	const panel = el("section", "os-attempt-section os-critique");
	const heading = el("div", "os-attempt-section-header");
	heading.append(
		el("h4", "os-section-heading", "Stage 3 · Rubric critique"),
		el("strong", "os-critique-score", formatCritiqueScoreLabel(critique)),
	);
	panel.append(heading);
	const warnings = [...critique.uncertaintyNotices.map((n) => n.message), ...(critique.warnings ?? [])];
	if (warnings.length) {
		const limits = el("div", "os-notice");
		limits.append(el("strong", undefined, "Verification limits"));
		for (const warning of warnings) limits.append(el("p", "os-notice-text", warning));
		panel.append(limits);
	}
	mountMarkdownBlock(ctx.ui, panel, critique.summary, signal);

	const addScore = (label: string, points: number, max: number, feedback: string) => {
		const item = el("div", "os-critique-item");
		const row = el("div", "os-attempt-section-header");
		row.append(el("strong", undefined, label), el("span", "os-pill", `${points} / ${max}`));
		item.append(row, el("p", "os-notes-body", feedback));
		panel.append(item);
		return item;
	};

	if (critique.trackId === "IMO") {
		if (critique.alternativeStrategyAccepted) {
			panel.append(el("strong", undefined, "Alternative strategy accepted"));
		}
		if (critique.alternativeStrategyNote) {
			panel.append(el("p", "os-notes-body", critique.alternativeStrategyNote));
		}
		panel.append(el("h5", "os-section-heading", "Milestones"));
		for (const step of critique.milestones) {
			addScore(step.title, step.awardedPoints, step.maxPoints, step.evidence);
		}
		if (critique.logicalGaps.length) panel.append(el("h5", "os-section-heading", "Logical gaps"));
		for (const gap of critique.logicalGaps) {
			const row = el("div", "os-critique-item");
			row.append(
				el("strong", undefined, `${gap.location} · ${gap.kind.replaceAll("_", " ")} (${gap.severity})`),
				el("p", "os-notes-body", gap.description),
				el("p", "os-notes-body", gap.suggestion),
			);
			panel.append(row);
		}
	} else if (critique.trackId === "IAIO") {
		for (const item of critique.theory) {
			addScore(item.title, item.awardedPoints, item.maxPoints, item.evidence);
		}
		for (const [label, feedback] of [
			["Modeling assumptions", critique.modeling],
			["Data leakage", critique.leakage],
			["Validation", critique.validation],
			["Experiment discipline", critique.experiments],
		]) {
			panel.append(el("h5", "os-section-heading", label), el("p", "os-notes-body", feedback));
		}
	} else if (critique.trackId === "IOI") {
		for (const [label, feedback] of [
			["Time complexity", critique.timeComplexity],
			["Space complexity", critique.spaceComplexity],
			["Edge cases", critique.edgeCases],
			["Subtask progress", critique.subtaskProgress],
		]) {
			panel.append(el("h5", "os-section-heading", label), el("p", "os-notes-body", feedback));
		}
	} else {
		panel.append(el("h5", "os-section-heading", "Sub-part scores"));
		for (const part of critique.subpartScores) {
			const item = addScore(part.label, part.awardedPoints, part.maxPoints, part.feedback);
			if (part.ecf) {
				const { downstreamCreditPoints, sourceSubpartLabel, earlierSlip, rationale } = part.ecf;
				item.append(
					el("strong", undefined, `Error Carried Forward (ECF) · ${downstreamCreditPoints} points included`),
					el("p", "os-notes-body", `${sourceSubpartLabel} · ${earlierSlip}`),
					el("p", "os-notes-body", rationale),
				);
			}
			if (part.dimensionalCheckNote) item.append(el("p", "os-muted", part.dimensionalCheckNote));
		}
	}
	return panel;
}

export function mountCritiqueReview(
	parent: HTMLElement,
	attempt: AttemptRecord,
	initialTask: PublicTaskView,
	{ ctx, getSnapshot, publish }: AttemptWorkspaceDeps,
	signal: AbortSignal,
): ((state: StudioState, task: PublicTaskView) => void) | undefined {
	const { critique, postmortem } = attempt;
	if (!critique) return;
	let task = initialTask;
	parent.append(renderCritique(ctx, critique, signal));
	const panel = el("section", "os-attempt-section os-postmortem");
	panel.append(el("h4", "os-section-heading", "Stage 4 · Post-mortem"));
	const unanswered = !!attempt.contest && !hasSubmittableAttemptWork(attempt);
	if (unanswered) panel.append(el("p", "os-notice-text", "Unanswered. This task received zero credit."));
	parent.append(panel);

	const error = el("p", "os-error");
	error.setAttribute("role", "alert");
	const actions = el("div", "os-actions");
	const selectedTags = postmortem?.errorTags ?? critique.suggestedErrorTags;
	let readFields = () => ({
		errorTags: [...selectedTags],
		reflection: postmortem?.reflection ?? "",
		keyGapSummary: postmortem?.keyGapSummary ?? "",
	});
	const schedule = el("p", "os-notice-text");
	const date = el("input", "os-input");
	date.type = "date";
	date.name = "reattemptDueDate";

	if (attempt.stage === "postmortem") {
		const group = el("fieldset", "os-error-tags");
		group.append(el("legend", "os-label", "What held you back? Adjust the suggested tags."));
		const tags = getErrorTaxonomyForTrack(task.trackId).map(({ tag, label, description }) => {
			const field = el("label", "os-checkbox-label");
			field.title = description;
			const input = el("input");
			input.type = "checkbox";
			input.name = "errorTags";
			input.value = tag;
			input.checked = selectedTags.includes(tag);
			field.append(input, el("span", undefined, label));
			group.append(field);
			return { tag, input };
		});
		panel.append(group);
		const gap = el("input", "os-input");
		gap.name = "keyGapSummary";
		gap.maxLength = MAX_POSTMORTEM_GAP_SUMMARY_LENGTH;
		gap.value = postmortem?.keyGapSummary ?? "";
		wrapField(panel, "Which gap should you work on next?", gap);
		const reflection = el("textarea", "os-input");
		reflection.name = "reflection";
		reflection.maxLength = MAX_POSTMORTEM_REFLECTION_LENGTH;
		reflection.value = postmortem?.reflection ?? "";
		wrapField(panel, "What would you try differently?", reflection);
		readFields = () => ({
			errorTags: tags.filter(({ input }) => input.checked).map(({ tag }) => tag),
			reflection: reflection.value,
			keyGapSummary: gap.value,
		});

		const options = el("div", "os-postmortem-options");
		const outcome = el("select", "os-input");
		outcome.name = "postmortemOutcome";
		outcome.disabled = unanswered;
		for (const value of unanswered ? ["partial"] : ["solved", "partial"]) {
			const option = el("option", undefined, value === "solved" ? "Solved" : "Partial progress");
			option.value = value;
			option.selected = value === critique.suggestedOutcome;
			outcome.append(option);
		}
		wrapField(options, "Outcome", outcome);
		wrapField(options, "Re-attempt date (UTC, optional)", date);
		panel.append(options);
		mountButton(ctx.ui, actions, "Save post-mortem", async () => {
			const state = getSnapshot();
			if (!state) return;
			error.textContent = "";
			if (date.validity?.badInput || (date.value && date.value <= isoToCalendarDate(state.serverNow))) {
				error.textContent = "Choose a future re-attempt date.";
				return;
			}
			const input: SaveAttemptPostmortemInput = {
				attemptId: attempt.id,
				...readFields(),
				outcome: !unanswered && outcome.value === "solved" ? "solved" : "partial",
				finalize: true,
				expectedAttemptsRevision: state.revisions.attempts,
				...(date.value ? {
					scheduleReattempt: { dueDate: date.value },
					expectedReattemptsRevision: state.revisions.reattempts,
				} : {}),
			};
			panel.inert = true;
			try {
				const result = await ctx.call<SaveAttemptPostmortemOutput>("save-attempt-postmortem", input);
				if (!signal.aborted) publish(result.state);
			} catch (cause) {
				if (!signal.aborted) error.textContent = errorMessage(cause);
			} finally {
				panel.inert = false;
			}
		}, signal, { variant: "default" });
	} else if (postmortem) {
		const saved = el("div", "os-actions os-postmortem-saved");
		saved.append(el("strong", undefined, "Post-mortem saved"));
		for (const tag of postmortem.errorTags) saved.append(el("span", "os-pill", ERROR_TAXONOMY_BY_TAG[tag].label));
		panel.append(saved);
		if (postmortem.keyGapSummary) panel.append(el("strong", undefined, postmortem.keyGapSummary));
		if (postmortem.reflection) panel.append(el("p", "os-notes-body", postmortem.reflection));
	}

	const openDraft = (build: typeof buildTeachHandoffDraft) => {
		const state = getSnapshot();
		if (!state) return;
		const nodeId = task.syllabusNodeIds[0];
		const context = buildAttemptHandoffContext({
			task, attempt, syllabi: state.syllabi,
			readinessSummary: nodeId ? state.readiness[task.trackId][nodeId] : undefined,
		});
		try {
			ctx.app.openDraft(build({ ...context, ...readFields() }));
		} catch (cause) {
			error.textContent = errorMessage(cause);
		}
	};
	mountButton(ctx.ui, actions, "Continue in Teach", () => openDraft(buildTeachHandoffDraft), signal);
	mountButton(ctx.ui, actions, "Continue in Practice", () => openDraft(buildPracticeHandoffDraft), signal);
	panel.append(schedule, error, actions,
		el("p", "os-muted", "Teach and Practice open an editable draft. Only you can send it."),
	);

	return (state, updatedTask) => {
		task = updatedTask;
		const reminder = state.reattempts.find((entry) => entry.sourceAttemptId === attempt.id);
		schedule.hidden = !reminder;
		schedule.textContent = reminder ? `Re-attempt scheduled for ${reminder.dueDate} (UTC)` : "";
		date.min = addDaysToCalendarDate(isoToCalendarDate(state.serverNow), 1);
	};
}
