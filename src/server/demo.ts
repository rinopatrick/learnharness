import type { DemoResult, SteerDetails } from "../core/contracts.ts";
import { stores } from "./stores.ts";

const SAFE_DEMO_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Resolve stored demo HTML for a specific chat/message pair.
 *  Only returns non-empty HTML belonging to a `kind === "demo"` steer in `chatId`
 *  (with a bounded `jobStore` fallback while an accepted `steer_<jobId>` is staged). */
export function resolveDemoHtml(chatId: string, messageId: string): string | null {
	if (!SAFE_DEMO_ID_RE.test(chatId) || !SAFE_DEMO_ID_RE.test(messageId)) {
		return null;
	}
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) {
		return null;
	}
	const target = chat.messages.find((m) => m.id === messageId);
	if (target) {
		const details = (target as { details?: unknown }).details as Partial<SteerDetails> | undefined;
		if (details?.kind !== "demo") return null;
		const result = details.result as Partial<DemoResult> | undefined;
		return typeof result?.html === "string" && result.html.length > 0 ? result.html : null;
	}
	if (messageId.startsWith("steer_")) {
		const jobId = messageId.slice("steer_".length);
		if (SAFE_DEMO_ID_RE.test(jobId)) {
			const job = stores.jobStore.getJob(jobId);
			if (job && job.chatId === chatId && job.kind === "demo") {
				const result = job.result as Partial<DemoResult> | undefined;
				if (typeof result?.html === "string" && result.html.length > 0) return result.html;
			}
		}
	}
	return null;
}
