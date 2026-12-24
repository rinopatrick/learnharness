import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { StudioState } from "./protocol.ts";
import type { PendingLocalVerification } from "./verification-gate.ts";
import { el, lifetime, mountButton, openStudioDialog } from "./ui-helpers.ts";

export interface VerificationApprovalDialogDeps {
	readonly ctx: PluginFrontendContext;
	readonly parentSignal: AbortSignal;
	readonly pending: PendingLocalVerification;
	readonly onApprove: () => Promise<void>;
	readonly onDeny: () => Promise<void>;
	readonly onCancel: () => Promise<void>;
}

export function openVerificationApprovalDialog(deps: VerificationApprovalDialogDeps): void {
	const { ctx, parentSignal, pending, onApprove, onDeny, onCancel } = deps;
	if (parentSignal.aborted || ctx.signal.aborted) return;

	openStudioDialog(
		ctx.ui,
		ctx.signal,
		"Approve local verification",
		parentSignal,
		({ body, actions, signal: dialogSignal, run, close }) => {
			body.append(
				el("p", "os-muted", pending.purpose),
				el("p", "os-label", "Executable"),
				el("pre", "os-verification-executable", pending.executable),
				el("p", "os-label", "Command"),
				el("pre", "os-verification-command", pending.command),
				el("p", "os-label", "Script"),
				el("pre", "os-verification-script", pending.script),
			);

			mountButton(
				ctx.ui,
				actions,
				"Approve",
				run(async () => {
					await onApprove();
					if (!dialogSignal.aborted) close();
				}),
				dialogSignal,
				{ variant: "default" },
			);
			mountButton(
				ctx.ui,
				actions,
				"Deny",
				run(async () => {
					await onDeny();
					if (!dialogSignal.aborted) close();
				}),
				dialogSignal,
				{ variant: "outline" },
			);
			mountButton(
				ctx.ui,
				actions,
				"Cancel",
				run(async () => {
					await onCancel();
					if (!dialogSignal.aborted) close();
				}),
				dialogSignal,
				{ variant: "ghost" },
			);
		},
		{
			hideDefaultCancel: true,
			dialogClassName: "os-verification-dialog",
		},
	);
}

export function startPendingVerificationWatch(input: {
	readonly ctx: PluginFrontendContext;
	readonly signal: AbortSignal;
	readonly getSnapshot: () => StudioState | null;
	readonly publish: (next: StudioState) => void;
	readonly onCancel: () => Promise<void>;
}): () => void {
	const scope = lifetime(input.signal);
	let openedApprovalId: string | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const tick = async (): Promise<void> => {
		if (scope.signal.aborted) return;
		try {
			const state = await input.ctx.call<StudioState>("get-state");
			if (scope.signal.aborted) return;
			input.publish(state);
			const pending = state.pendingLocalVerification;
			if (pending && pending.approvalId !== openedApprovalId) {
				openedApprovalId = pending.approvalId;
				openVerificationApprovalDialog({
					ctx: input.ctx,
					parentSignal: scope.signal,
					pending,
					onApprove: async () => {
						await input.ctx.call("approve-local-verification", { approvalId: pending.approvalId });
					},
					onDeny: async () => {
						await input.ctx.call("deny-local-verification", { approvalId: pending.approvalId });
					},
					onCancel: input.onCancel,
				});
			}
			if (!pending) openedApprovalId = null;
		} catch {
			/* Keep polling while the in-flight RPC is running. */
		}
		if (!scope.signal.aborted) {
			timer = setTimeout(() => {
				void tick();
			}, 150);
		}
	};

	void tick();
	return () => {
		scope.abort();
		if (timer !== undefined) clearTimeout(timer);
	};
}
