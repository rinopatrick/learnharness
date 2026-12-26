import { teachStepIndex, transcriptViewSource, type LhViewMessage, type LhViewPart, type Phase3 } from "@/src/core";

/** Match the transcript's exact Teaching cut, including inside a group
 * whose earlier provider step is still presenting the Plan. */
export function transcriptTeachingCut(message: LhViewMessage, index: number, phases: readonly Phase3[]): number | null {
	return message.role === "assistant" && index > 0 && phases[index] === "teach" && phases[index - 1] !== "teach"
		? teachStepIndex(message.parts) : null;
}

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

/** Structural deep-equality for projected view values, short-circuiting on shared
 * immutable object references retained by SessionModel. */
export function sameViewValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!sameViewValue(a[i], b[i])) return false;
		}
		return true;
	}
	if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const keys = Object.keys(aObj);
	if (keys.length !== Object.keys(bObj).length) return false;
	for (let i = 0; i < keys.length; i++) {
		const key = keys[i]!;
		if (!Object.prototype.hasOwnProperty.call(bObj, key) || !sameViewValue(aObj[key], bObj[key])) return false;
	}
	return true;
}

export function sameViewMessage(a: LhViewMessage, b: LhViewMessage): boolean {
	if (a === b) return true;
	if (a.id !== b.id || a.role !== b.role || a.parts.length !== b.parts.length) return false;
	if (!sameViewValue(a.metadata, b.metadata)) return false;
	for (let i = 0; i < a.parts.length; i++) {
		if (!sameViewValue(a.parts[i], b.parts[i])) return false;
	}
	return true;
}

/** A row's identity comes from the exact record message behind it, so equal
 * content from a refetched or shifted record is not the same row. */
function sameViewSource(a: LhViewMessage | LhViewPart, b: LhViewMessage | LhViewPart): boolean {
	const left = transcriptViewSource(a), right = transcriptViewSource(b);
	return left === right || (left?.message === right?.message
		&& left?.messageIndex === right?.messageIndex && left?.contentIndex === right?.contentIndex);
}

/** Reuse previous LhViewMessage references for unchanged transcript rows across
 * projectView() calls so React.memo row wrappers skip re-rendering settled turns. */
export function stabilizeViewMessages(
	prev: LhViewMessage[],
	next: LhViewMessage[],
): LhViewMessage[] {
	if (prev === next) return next;
	if (prev.length === 0 || next.length === 0) return next;
	let prevById: Map<string, LhViewMessage> | undefined;
	const stabilized: LhViewMessage[] = new Array(next.length);
	let allReused = prev.length === next.length;
	for (let i = 0; i < next.length; i++) {
		const item = next[i]!;
		const positional = prev[i];
		let candidate: LhViewMessage | undefined;
		if (positional && positional.id === item.id) {
			candidate = positional;
		} else if (item.id) {
			if (!prevById) {
				prevById = new Map();
				for (const entry of prev) {
					if (entry.id && !prevById.has(entry.id)) prevById.set(entry.id, entry);
				}
			}
			candidate = prevById.get(item.id);
		}
		if (candidate && sameViewMessage(candidate, item) && sameViewSource(candidate, item)
			&& candidate.parts.every((part, at) => sameViewSource(part, item.parts[at]!))) {
			stabilized[i] = candidate;
			if (candidate !== positional) allReused = false;
		} else {
			stabilized[i] = item;
			allReused = false;
		}
	}
	return allReused ? prev : stabilized;
}
