/** Client-safe accounting folds. Rates and calculation live on the server,
 * using Pi's catalog and calculateCost; no copied pricing table lives here. */
import type { CallUsage, ChatRecord, JobRecord, TurnUsage } from "./contracts.ts";
import { NATIVE_SUBSCRIPTIONS } from "./contracts/subscriptions.ts";

export type CallPricer = (usage: Partial<CallUsage>, model: string) => number | null;
export interface SessionPricing {
	cost: number;
	unpriced: number;
	subscription?: number;
	subscriptionProviders?: string[];
	/** Derived at read time, keyed by the persisted turn's id. Never stored. */
	turnCosts: Record<string, number | null>;
}

export function isChatGPTPlan(model: string | undefined): boolean {
	return model?.startsWith("chatgpt:") === true;
}
export function subscriptionLabel(model: string | undefined): string | undefined {
	if (isChatGPTPlan(model)) return "ChatGPT";
	return NATIVE_SUBSCRIPTIONS.find((p) => model?.startsWith(`${p.logicalId}:`))?.label;
}
export function isSubscriptionModel(model: string | undefined): boolean { return subscriptionLabel(model) !== undefined; }
export function subscriptionLabels(models: readonly (string | undefined)[]): string[] {
	return [...new Set(models.flatMap((model) => { const label = subscriptionLabel(model); return label ? [label] : []; }))];
}

/** Absent stays absent. Long-cache precision is unknown if any write-bearing
 * step lacks the split; never silently turn that missing detail into zero. */
export function sumSteps(steps: readonly CallUsage[]): CallUsage {
	let inputTokens: number | undefined;
	let outputTokens: number | undefined;
	let cacheReadTokens: number | undefined;
	let cacheWriteTokens: number | undefined;
	let cacheWrite1hTokens: number | undefined;
	let reasoningTokens: number | undefined;
	let missing1hSplit = false;
	for (let i = 0; i < steps.length; i++) {
		const s = steps[i]!;
		if (s.inputTokens !== undefined) inputTokens = (inputTokens ?? 0) + s.inputTokens;
		if (s.outputTokens !== undefined) outputTokens = (outputTokens ?? 0) + s.outputTokens;
		if (s.cacheReadTokens !== undefined) cacheReadTokens = (cacheReadTokens ?? 0) + s.cacheReadTokens;
		if (s.cacheWriteTokens !== undefined) cacheWriteTokens = (cacheWriteTokens ?? 0) + s.cacheWriteTokens;
		if ((s.cacheWriteTokens ?? 0) > 0 && s.cacheWrite1hTokens === undefined) missing1hSplit = true;
		else if (!missing1hSplit && s.cacheWrite1hTokens !== undefined) cacheWrite1hTokens = (cacheWrite1hTokens ?? 0) + s.cacheWrite1hTokens;
		if (s.reasoningTokens !== undefined) reasoningTokens = (reasoningTokens ?? 0) + s.reasoningTokens;
	}
	return {
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		cacheWrite1hTokens: missing1hSplit ? undefined : cacheWrite1hTokens,
		reasoningTokens,
	};
}

/** Observed session-wide token reuse, not a prediction of cache warmth.
 * Pi's fresh input excludes both cache buckets. Weight by prompt tokens,
 * never by call percentages; writes count once (the 1h bucket is a subset).
 * Missing cache counts mean no recorded reuse, not proven cache misses.
 * Hide until positive reads exist; incomplete/invalid input cannot yield a rate.
 */
export function sessionCacheHitRate(record: Pick<ChatRecord, "turns">): number | null {
	let promptTokens = 0;
	let cacheReadTokens = 0;
	for (const turn of record.turns ?? []) {
		for (const step of turn.steps) {
			const input = step.inputTokens;
			const read = step.cacheReadTokens ?? 0;
			const write = step.cacheWriteTokens ?? 0;
			if (input === undefined || [input, read, write].some((v) => !Number.isFinite(v) || v < 0)) return null;
			promptTokens += input + read + write;
			cacheReadTokens += read;
		}
	}
	return cacheReadTokens > 0 && Number.isFinite(promptTokens)
		? cacheReadTokens / promptTokens : null;
}

export function turnCost(turn: Pick<TurnUsage, "model" | "steps">, price: CallPricer): number | null {
	if (isSubscriptionModel(turn.model) || turn.steps.length === 0) return null;
	let total = 0;
	for (const step of turn.steps) {
		const cost = price(step, turn.model);
		if (cost === null) return null;
		total += cost;
	}
	return total;
}

export function sessionCost(record: Pick<ChatRecord, "turns">, price: CallPricer): SessionPricing {
	let cost = 0;
	let unpriced = 0;
	let subscription = 0;
	const turnCosts: Record<string, number | null> = {};
	for (const turn of record.turns ?? []) {
		const dollars = turnCost(turn, price);
		turnCosts[turn.id] = dollars;
		if (isSubscriptionModel(turn.model)) subscription++;
		else if (dollars === null) unpriced++;
		else cost += dollars;
	}
	return { cost, unpriced, ...(subscription ? { subscription, subscriptionProviders: subscriptionLabels((record.turns ?? []).map((turn) => turn.model)) } : {}), turnCosts };
}

export function jobCost(job: Pick<JobRecord, "usage">, price: CallPricer): number | null {
	const usage = job.usage;
	if (!usage || isSubscriptionModel(usage.model)) return null;
	if (usage.calls && usage.calls.length === usage.steps) {
		return turnCost({ model: usage.model, steps: usage.calls }, price);
	}
	// An old one-call job is fully reconstructible from its total. For a
	// multi-call job, the server resolver decides whether aggregate pricing
	// is safe for this model (tiered models need the lost per-call sizes).
	return price(usage, usage.model);
}
