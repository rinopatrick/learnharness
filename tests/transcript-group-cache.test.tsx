import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { renderTranscriptFlow, type TranscriptEntryKind, type TranscriptGroup } from "../components/transcript-flow.tsx";
import { createTranscriptGroupCache, type TranscriptGroupSource } from "../components/transcript-group-cache.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

/** Rows whose bodies count their own renders, drawn the way Chat draws them. */
function transcript() {
	const renders: Record<string, number> = {};
	const reuse = createTranscriptGroupCache();
	const Body = ({ id, text }: { id: string; text: string }) => {
		renders[id] = (renders[id] ?? 0) + 1;
		return <p data-row={id}>{text}</p>;
	};
	const row = (id: string, text: string): TranscriptGroupSource => ({
		key: id, inputs: [text],
		render: (): TranscriptGroup => ({ key: id, entries: [{ key: id, kind: "prose", rail: true, node: <Body id={id} text={text} /> }] }),
	});
	const Page = ({ rows }: { rows: TranscriptGroupSource[] }) => <main>{renderTranscriptFlow(reuse(rows))}</main>;
	return { renders, row, Page };
}

it("streaming into the last row leaves settled rows alone, and a changed input redraws only its own row", async () => {
	const { renders, row, Page } = transcript();
	const fixture = await mountPluginChrome({ activate() {} }, <Page rows={[row("a", "settled"), row("b", "settled"), row("live", "0")]} />);
	try {
		for (let i = 1; i <= 5; i++) await act(async () => { await fixture.render(<Page rows={[row("a", "settled"), row("b", "settled"), row("live", String(i))]} />); });
		assert.deepEqual(renders, { a: 1, b: 1, live: 6 });
		await fixture.render(<Page rows={[row("a", "settled"), row("b", "edited"), row("live", "5")]} />);
		assert.deepEqual(renders, { a: 1, b: 2, live: 6 });
		assert.equal(fixture.document.querySelector('[data-row="b"]')?.textContent, "edited");
	} finally { await fixture.close(); }
});

it("rows sharing a key never borrow each other's content, and a removed row is forgotten", () => {
	const reuse = createTranscriptGroupCache();
	const source = (key: string, text: string): TranscriptGroupSource => ({ key, inputs: ["same"], render: () => ({ key, entries: [{ key: text, kind: "prose", node: text }] }) });
	const texts = (rows: TranscriptGroupSource[]) => reuse(rows).map(group => group.entries[0]!.node);
	assert.deepEqual(texts([source("k", "first"), source("k", "second")]), ["first", "second"]);
	assert.deepEqual(texts([source("k", "first"), source("k", "second")]), ["first", "second"]);
	assert.deepEqual(texts([source("other", "x")]), ["x"]);
	assert.deepEqual(texts([source("k", "third")]), ["third"], "nothing is kept for rows that left the transcript");
});

it("a settled row redraws its own seam when a later row changes what follows it", async () => {
	const reuse = createTranscriptGroupCache();
	const source = (key: string, kind: TranscriptEntryKind): TranscriptGroupSource => ({ key, inputs: [kind], render: () => ({ key, entries: [{ key, kind, node: <p data-row={key} /> }] }) });
	const Page = ({ last }: { last: TranscriptEntryKind }) => <main>{renderTranscriptFlow(reuse([source("prose", "prose"), source("waiting", "transient"), source("last", last)]))}</main>;
	const fixture = await mountPluginChrome({ activate() {} }, <Page last="prose" />);
	try {
		const seams = () => [...fixture.document.querySelectorAll("main > *")].map(element => element.getAttribute("data-row") ?? element.getAttribute("data-testid") ?? "space");
		assert.deepEqual(seams(), ["prose", "space", "waiting", "space", "last"]);
		await fixture.render(<Page last="block" />);
		assert.deepEqual(seams(), ["prose", "transcript-prose-rule", "waiting", "space", "last"]);
		await fixture.render(<Page last="prose" />);
		assert.deepEqual(seams(), ["prose", "space", "waiting", "space", "last"]);
	} finally { await fixture.close(); }
});
