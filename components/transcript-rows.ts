import type { LhViewMessage } from "@/src/core";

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
		if (candidate && sameViewMessage(candidate, item)) {
			stabilized[i] = candidate;
			if (candidate !== positional) allReused = false;
		} else {
			stabilized[i] = item;
			allReused = false;
		}
	}
	return allReused ? prev : stabilized;
}

export function sameFlatMap<K, V>(
	a: ReadonlyMap<K, V> | undefined,
	b: ReadonlyMap<K, V> | undefined,
	eq: (x: V, y: V) => boolean = Object.is,
): boolean {
	if (a === b) return true;
	const sizeA = a?.size ?? 0;
	const sizeB = b?.size ?? 0;
	if (sizeA === 0 && sizeB === 0) return true;
	if (!a || !b || sizeA !== sizeB) return false;
	for (const [key, value] of a) {
		if (!b.has(key) || !eq(value, b.get(key)!)) return false;
	}
	return true;
}
