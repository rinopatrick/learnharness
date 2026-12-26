import type { TranscriptGroup } from "./transcript-flow";

export interface TranscriptGroupSource {
	key: string;
	/** Everything `render` reads that can change. Compared by identity. */
	inputs: readonly unknown[];
	render(): TranscriptGroup;
}

/** Reuse a row's drawn nodes while its inputs are unchanged, so React skips
 * settled rows during streaming (ADR 0006). Seams stay with renderTranscriptFlow,
 * which still sees every row on every frame. */
export function createTranscriptGroupCache() {
	let previous = new Map<string, { inputs: readonly unknown[]; group: TranscriptGroup }>();
	return (sources: readonly TranscriptGroupSource[]): TranscriptGroup[] => {
		const next: typeof previous = new Map();
		const groups = sources.map(({ key, inputs, render }) => {
			// Legacy records can repeat a key. Only its first row may use the cache.
			if (next.has(key)) return render();
			const old = previous.get(key);
			const entry = old && old.inputs.length === inputs.length && old.inputs.every((input, i) => Object.is(input, inputs[i]))
				? old : { inputs, group: render() };
			next.set(key, entry);
			return entry.group;
		});
		previous = next;
		return groups;
	};
}
