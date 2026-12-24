import { randomUUID } from "node:crypto";
import path from "node:path";
import type { OlympiadSettings } from "./domain.ts";
import {
	LOCAL_VERIFIER_OFF_REFUSAL,
	MAX_LOCAL_VERIFIER_PURPOSE_LENGTH,
	MAX_LOCAL_VERIFIER_SCRIPT_LENGTH,
	defaultLocalVerifierSettings,
	type LocalVerifierSettings,
} from "./local-verifier.ts";
import type { LocalProcessObservation } from "./local-process.ts";
import {
	runLocalProcess,
	runLocalProcessSequence,
	type RunLocalProcessInput,
	type RunLocalProcessStep,
} from "./subprocess-runner.ts";
import {
	isVerificationRuntime,
	type VerificationApproval,
	type VerificationObservation,
	type VerificationPhase,
	type VerificationRuntime,
} from "./verification-records.ts";

export type VerificationOwner =
	| {
			readonly kind: "attempt";
			readonly attemptId: string;
			readonly phase: Exclude<VerificationPhase, "warmup">;
	  }
	| {
			readonly kind: "warmup";
			readonly generationId: string;
	  };

export interface VerificationProposal {
	readonly owner: VerificationOwner;
	readonly runtime: VerificationRuntime;
	readonly script: string;
	readonly purpose: string;
}

export interface PendingLocalVerification {
	readonly approvalId: string;
	readonly owner: VerificationOwner;
	readonly runtime: VerificationRuntime;
	readonly executable: string;
	readonly args: readonly string[];
	readonly command: string;
	readonly script: string;
	readonly purpose: string;
	readonly requestedAt: string;
}

export interface CoachClock {
	pause(): void;
	resume(): void;
}

export type RunLocalProcessFn = (input: RunLocalProcessInput) => Promise<LocalProcessObservation>;
export type RunLocalProcessSequenceFn = (
	input: Omit<RunLocalProcessInput, "executable" | "args" | "stdinUtf8"> & {
		readonly steps: readonly RunLocalProcessStep[];
	},
) => Promise<LocalProcessObservation[]>;

export interface VerificationGateDeps {
	readonly readSettings: () => OlympiadSettings;
	readonly tempRoot: string;
	readonly nowIso: () => string;
	readonly publishPending: (pending: PendingLocalVerification | null) => void;
	readonly persistObservation: (
		owner: VerificationOwner,
		observation: VerificationObservation,
	) => void;
	readonly runProcess?: RunLocalProcessFn;
	readonly runProcessSequence?: RunLocalProcessSequenceFn;
}

export interface VerificationGate {
	requestRun(
		proposal: VerificationProposal,
		signal: AbortSignal,
		clock?: CoachClock,
	): Promise<VerificationObservation>;
	approve(approvalId: string): void;
	deny(approvalId: string): void;
	cancelOwner(owner: VerificationOwner): void;
	pending(): PendingLocalVerification | null;
	spawnCount(): number;
	dispose(): void;
}

interface PendingWait {
	readonly pending: PendingLocalVerification;
	readonly resolve: (decision: "approved" | "denied") => void;
	readonly reject: (error: unknown) => void;
}

function createAbortError(reason?: unknown): Error {
	if (reason instanceof Error && reason.name === "AbortError") return reason;
	const message =
		typeof reason === "string" && reason.trim().length > 0
			? reason.trim()
			: "Local verification was cancelled.";
	return new DOMException(message, "AbortError");
}

function ownersEqual(left: VerificationOwner, right: VerificationOwner): boolean {
	if (left.kind !== right.kind) return false;
	if (left.kind === "attempt" && right.kind === "attempt") {
		return left.attemptId === right.attemptId && left.phase === right.phase;
	}
	if (left.kind === "warmup" && right.kind === "warmup") {
		return left.generationId === right.generationId;
	}
	return false;
}

function formatCommand(executable: string, args: readonly string[]): string {
	return [executable, ...args].join(" ");
}

function scriptFileName(runtime: VerificationRuntime): string {
	return runtime === "python" ? "check.py" : "check.cpp";
}

function compiledBinaryName(): string {
	return process.platform === "win32" ? "check.exe" : "check";
}

function executableForRuntime(settings: LocalVerifierSettings, runtime: VerificationRuntime): string {
	return runtime === "python" ? settings.pythonExecutable : settings.gppExecutable;
}

function plannedArgs(runtime: VerificationRuntime): string[] {
	if (runtime === "python") return ["check.py"];
	return ["check.cpp", "-o", compiledBinaryName()];
}

function plannedCommand(executable: string, runtime: VerificationRuntime): string {
	if (runtime === "python") return formatCommand(executable, plannedArgs(runtime));
	const binary = process.platform === "win32" ? compiledBinaryName() : `./${compiledBinaryName()}`;
	return `${formatCommand(executable, plannedArgs(runtime))} && ${binary}`;
}

function normalizeProposal(proposal: VerificationProposal): VerificationProposal {
	if (!isVerificationRuntime(proposal.runtime)) {
		throw new Error('Verification runtime must be "python" or "g++".');
	}
	if (typeof proposal.script !== "string" || proposal.script.trim().length === 0) {
		throw new Error("Verification script must be a non-empty string.");
	}
	if (proposal.script.length > MAX_LOCAL_VERIFIER_SCRIPT_LENGTH) {
		throw new Error(`Verification script must be at most ${MAX_LOCAL_VERIFIER_SCRIPT_LENGTH} characters.`);
	}
	if (typeof proposal.purpose !== "string" || proposal.purpose.trim().length === 0) {
		throw new Error("Verification purpose must be a non-empty string.");
	}
	const purpose =
		proposal.purpose.trim().length > MAX_LOCAL_VERIFIER_PURPOSE_LENGTH
			? proposal.purpose.trim().slice(0, MAX_LOCAL_VERIFIER_PURPOSE_LENGTH)
			: proposal.purpose.trim();
	return { ...proposal, purpose };
}

export function createVerificationGate(deps: VerificationGateDeps): VerificationGate {
	const runProcess = deps.runProcess ?? runLocalProcess;
	const runProcessSequence = deps.runProcessSequence ?? runLocalProcessSequence;
	let pendingWait: PendingWait | null = null;
	let disposed = false;
	let spawned = 0;

	function publish(pending: PendingLocalVerification | null): void {
		deps.publishPending(pending);
	}

	function makeObservation(params: {
		proposal: VerificationProposal;
		approval: VerificationApproval;
		executable: string;
		args: readonly string[];
		requestedAt: string;
		spawned: boolean;
		process: LocalProcessObservation | null;
	}): VerificationObservation {
		return {
			id: `verify_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
			phase: params.proposal.owner.kind === "attempt" ? params.proposal.owner.phase : "warmup",
			approval: params.approval,
			runtime: params.proposal.runtime,
			executable: params.executable,
			args: [...params.args],
			script: params.proposal.script,
			purpose: params.proposal.purpose,
			requestedAt: params.requestedAt,
			completedAt: deps.nowIso(),
			spawned: params.spawned,
			process: params.process,
		};
	}

	async function spawnRuntime(
		proposal: VerificationProposal,
		settings: LocalVerifierSettings,
		signal: AbortSignal,
	): Promise<{
		readonly executable: string;
		readonly args: readonly string[];
		readonly process: LocalProcessObservation;
	}> {
		const executable = executableForRuntime(settings, proposal.runtime);
		const fileName = scriptFileName(proposal.runtime);
		if (proposal.runtime === "python") {
			const args = [fileName];
			spawned += 1;
			const observation = await runProcess({
				executable,
				args,
				timeoutMs: settings.timeoutMs,
				stdoutCapBytes: settings.stdoutCapBytes,
				stderrCapBytes: settings.stderrCapBytes,
				tempRoot: deps.tempRoot,
				signal,
				files: { [fileName]: proposal.script },
			});
			return { executable, args, process: observation };
		}

		const compileArgs = [fileName, "-o", compiledBinaryName()];
		const binary = process.platform === "win32" ? compiledBinaryName() : `./${compiledBinaryName()}`;
		spawned += 1;
		const observations = await runProcessSequence({
			timeoutMs: settings.timeoutMs,
			stdoutCapBytes: settings.stdoutCapBytes,
			stderrCapBytes: settings.stderrCapBytes,
			tempRoot: deps.tempRoot,
			signal,
			files: { [fileName]: proposal.script },
			steps: [
				{ executable, args: compileArgs },
				{ executable: binary, args: [] },
			],
		});
		if (observations.length > 1) spawned += 1;
		return {
			executable,
			args: compileArgs,
			process: observations[observations.length - 1]!,
		};
	}

	async function waitForConfirm(
		pending: PendingLocalVerification,
		signal: AbortSignal,
		clock?: CoachClock,
	): Promise<"approved" | "denied"> {
		if (pendingWait) {
			throw new Error("A local verification approval is already pending.");
		}
		clock?.pause();
		publish(pending);
		try {
			return await new Promise<"approved" | "denied">((resolve, reject) => {
				const onAbort = () => {
					if (pendingWait?.pending.approvalId === pending.approvalId) {
						pendingWait = null;
						publish(null);
					}
					reject(createAbortError(signal.reason));
				};
				if (signal.aborted) {
					onAbort();
					return;
				}
				pendingWait = {
					pending,
					resolve: (decision) => {
						signal.removeEventListener("abort", onAbort);
						resolve(decision);
					},
					reject: (error) => {
						signal.removeEventListener("abort", onAbort);
						reject(error);
					},
				};
				signal.addEventListener("abort", onAbort, { once: true });
			});
		} finally {
			clock?.resume();
			const currentWait = pendingWait as PendingWait | null;
			if (currentWait?.pending.approvalId === pending.approvalId) {
				pendingWait = null;
			}
			publish(null);
		}
	}

	async function requestRun(
		rawProposal: VerificationProposal,
		signal: AbortSignal,
		clock?: CoachClock,
	): Promise<VerificationObservation> {
		if (disposed) throw new Error("Verification gate is disposed.");
		if (signal.aborted) throw createAbortError(signal.reason);
		const proposal = normalizeProposal(rawProposal);
		const settings = deps.readSettings().localVerifier ?? defaultLocalVerifierSettings();
		const requestedAt = deps.nowIso();
		const executable = executableForRuntime(settings, proposal.runtime);
		const args = plannedArgs(proposal.runtime);

		function refuse(approval: "refused_off" | "denied") {
			const observation = makeObservation({
				proposal,
				approval,
				executable,
				args,
				requestedAt,
				spawned: false,
				process: null,
			});
			deps.persistObservation(proposal.owner, observation);
			return observation;
		}

		if (!settings.enabled) return refuse("refused_off");
		let approval: VerificationApproval = "auto";
		if (settings.approvalMode === "confirm") {
			const pending: PendingLocalVerification = {
				approvalId: `approval_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
				owner: proposal.owner,
				runtime: proposal.runtime,
				executable,
				args,
				command: plannedCommand(executable, proposal.runtime),
				script: proposal.script,
				purpose: proposal.purpose,
				requestedAt,
			};
			const decision = await waitForConfirm(pending, signal, clock);
			if (decision === "denied") return refuse("denied");
			const current = deps.readSettings().localVerifier;
			if (!current?.enabled) return refuse("refused_off");
			if (
				current.approvalMode !== settings.approvalMode ||
				executableForRuntime(current, proposal.runtime) !== executable ||
				current.timeoutMs !== settings.timeoutMs ||
				current.stdoutCapBytes !== settings.stdoutCapBytes ||
				current.stderrCapBytes !== settings.stderrCapBytes
			) {
				throw createAbortError("Local verifier settings changed. Request a new verification.");
			}
			approval = "approved";
		}

		if (signal.aborted) throw createAbortError(signal.reason);
		const ran = await spawnRuntime(proposal, settings, signal);
		const observation = makeObservation({
			proposal,
			approval,
			executable: ran.executable,
			args: ran.args,
			requestedAt,
			spawned: true,
			process: ran.process,
		});
		deps.persistObservation(proposal.owner, observation);
		return observation;
	}

	function settlePending(approvalId: string, decision: "approved" | "denied"): void {
		if (!pendingWait || pendingWait.pending.approvalId !== approvalId) {
			throw new Error(`No pending local verification approval "${approvalId}".`);
		}
		const wait = pendingWait;
		pendingWait = null;
		publish(null);
		wait.resolve(decision);
	}

	return {
		requestRun,
		approve: (approvalId) => settlePending(approvalId, "approved"),
		deny: (approvalId) => settlePending(approvalId, "denied"),
		cancelOwner: (owner) => {
			if (pendingWait && ownersEqual(pendingWait.pending.owner, owner)) {
				const wait = pendingWait;
				pendingWait = null;
				publish(null);
				wait.reject(createAbortError("Local verification was cancelled."));
			}
		},
		pending: () => pendingWait?.pending ?? null,
		spawnCount: () => spawned,
		dispose: () => {
			if (disposed) return;
			disposed = true;
			if (pendingWait) {
				const wait = pendingWait;
				pendingWait = null;
				publish(null);
				wait.reject(createAbortError("Local verification was cancelled."));
			}
		},
	};
}

export function formatVerificationToolResult(observation: VerificationObservation): string {
	if (observation.approval === "refused_off") {
		return JSON.stringify({
			refused: true,
			reason: LOCAL_VERIFIER_OFF_REFUSAL,
			observation,
		});
	}
	if (observation.approval === "denied") {
		return JSON.stringify({
			denied: true,
			reason: "The learner denied this local verification script.",
			observation,
		});
	}
	return JSON.stringify({ observation });
}

export function tempRootForDataDirectory(dataDirectory: string): string {
	return path.join(dataDirectory, "local-verifier-runs");
}
