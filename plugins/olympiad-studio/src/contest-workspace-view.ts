import type { AttemptWorkspaceDeps } from "./attempt-workspace-view.ts";
import type { AttemptRecord } from "./attempts.ts";
import { contestMembers } from "./contest.ts";
import { mountContestScorecard } from "./contest-scorecard-view.ts";
import type { ContestOutput, StudioState } from "./protocol.ts";
import { el, errorMessage, lifetime, mountButton } from "./ui-helpers.ts";
import { startPendingVerificationWatch } from "./verification-approval-dialog.ts";

export function mountContestReview(
	{ ctx, signal, publish, getSnapshot }: AttemptWorkspaceDeps,
	openAttempt: (attemptId: string) => void,
) {
	const element = el("div", "os-contest-review");
	element.hidden = true;
	let scope = lifetime(signal);
	const grading = new Map<string, { status: "grading" } | { status: "failed"; message: string }>();
	let displayedContest: string | undefined;

	async function grade(contestId: string) {
		grading.set(contestId, { status: "grading" });
		const stop = startPendingVerificationWatch({
			ctx, signal, getSnapshot, publish,
			async onCancel() {
				const owner = getSnapshot()?.pendingLocalVerification?.owner;
				if (owner?.kind === "attempt") {
					await ctx.call("cancel-attempt-critique", { attemptId: owner.attemptId });
				}
			},
		});
		try {
			const { state } = await ctx.call<ContestOutput>("grade-contest", { contestId });
			grading.delete(contestId);
			if (!signal.aborted && state.revisions.attempts >= (getSnapshot()?.revisions.attempts ?? 0)) publish(state);
		} catch (cause) {
			if (signal.aborted) return;
			grading.set(contestId, { status: "failed", message: errorMessage(cause) });
			if (displayedContest === contestId) showProgress(contestId);
		} finally {
			stop();
		}
	}

	function showProgress(contestId: string) {
		const progress = grading.get(contestId);
		const status = el("p", "os-notice-text", "Grading contest tasks…");
		status.setAttribute("role", "status");
		element.replaceChildren(status);
		if (progress?.status !== "failed") return;
		status.setAttribute("role", "alert");
		status.textContent = `Grading stopped. ${progress.message} Completed reviews are saved.`;
		mountButton(ctx.ui, element, "Retry grading", () => {
			void grade(contestId);
			showProgress(contestId);
		}, scope.signal);
	}

	return {
		element,
		update(state: StudioState, attempt: AttemptRecord, canStart: boolean) {
			const { contest } = attempt;
			scope.abort();
			scope = lifetime(signal);
			element.replaceChildren();
			element.hidden = true;
			displayedContest = undefined;
			if (!contest || contest.status === "active" || contest.status === "aborted") return;
			displayedContest = contest.id;
			element.hidden = false;
			const members = contestMembers(state.attempts, contest.id);
			if (members.every(member => member.critique)) {
				element.append(mountContestScorecard({ ctx, signal: scope.signal, state, contestId: contest.id, openAttempt }));
			} else {
				if (canStart && !grading.has(contest.id)) void grade(contest.id);
				showProgress(contest.id);
			}
		},
	};
}
