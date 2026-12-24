export const LOCAL_PROCESS_STATUSES = ["exited", "timed_out", "launch_error", "signaled"] as const;
export type LocalProcessStatus = (typeof LOCAL_PROCESS_STATUSES)[number];

export interface LocalProcessObservation {
	readonly status: LocalProcessStatus;
	readonly exitCode: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly stdoutTruncated: boolean;
	readonly stderrTruncated: boolean;
	readonly message?: string;
}
