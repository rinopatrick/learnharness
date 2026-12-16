/**
 * Lightweight preflight check for startup job and probe-handoff recovery.
 * Reads only the fs stores + pure core predicates so normal startups with no
 * unfinished jobs or probe handoffs avoid importing chat-handler / pi-ai.
 */

import { buildProbeHandoffSteer, steerDelivered } from "../core/contracts.ts";
import { probeHandoffOwed } from "../core/native-messages.ts";
import { chatStore } from "../store/chats.ts";
import { jobStore } from "../store/jobs.ts";

export function hasPendingStartupRecovery(): boolean {
	for (const job of jobStore.listJobs()) {
		if (job.status !== "running" && job.delivery?.status !== "pending") continue;
		if (chatStore.getChat(job.chatId) !== null) return true;
	}
	for (const summary of chatStore.listChats()) {
		const record = chatStore.getChat(summary.id);
		if (!record) continue;
		if (probeHandoffOwed(record.messages) && !steerDelivered(record.messages, buildProbeHandoffSteer(summary.id).id)) {
			return true;
		}
	}
	return false;
}
