import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { BackupsSection } from "../components/settings/backups-section.tsx";
import type { ProfileBackupsSnapshot } from "../src/core/storage-health.ts";

let root: Root | null = null;
let cleanupGlobals: (() => void) | null = null;

function setupDom(onFetch?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : String(input);
		if (onFetch) return await onFetch(url, init);
		return new Response(JSON.stringify({ backups: [], retentionLimit: 5, backupSubdirectory: "backups" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	};
	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		fetch: mockFetch,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, globals);
	cleanupGlobals = () => {
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(dom.document.querySelector("#root")!);
	async function render(snapshot?: ProfileBackupsSnapshot | null) {
		await act(async () => {
			root!.render(<BackupsSection initialSnapshot={snapshot} />);
		});
	}
	return { dom, render };
}

afterEach(async () => {
	if (root) {
		await act(async () => { root!.unmount(); });
		root = null;
	}
	cleanupGlobals?.();
	cleanupGlobals = null;
});

test("renders empty state, lists verified snapshots with plugin data badge, and supports manual create and delete", async () => {
	const createdSnapshot: ProfileBackupsSnapshot = {
		retentionLimit: 5,
		backupSubdirectory: "backups",
		backups: [
			{
				id: "backup-2026-12-16T12-00-00-000Z-abcdef12",
				createdAt: "2026-12-16T12:00:00.000Z",
				trigger: "manual",
				appVersion: "0.9.0",
				fileCount: 14,
				totalBytes: 42_000,
				includesPluginData: true,
				verified: true,
			},
		],
	};
	const calls: { url: string; method: string }[] = [];
	const { dom, render } = setupDom((url, init) => {
		const method = init?.method ?? "GET";
		calls.push({ url, method });
		if (method === "POST") {
			return new Response(JSON.stringify({ backup: createdSnapshot.backups[0], ...createdSnapshot }), {
				status: 201,
				headers: { "Content-Type": "application/json" },
			});
		}
		if (method === "DELETE") {
			return new Response(JSON.stringify({ backups: [], retentionLimit: 5, backupSubdirectory: "backups" }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		return new Response(JSON.stringify({ backups: [], retentionLimit: 5, backupSubdirectory: "backups" }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	});

	await render({ backups: [], retentionLimit: 5, backupSubdirectory: "backups" });
	assert.ok(dom.document.querySelector('[data-testid="backups-empty"]'));
	assert.equal(dom.document.body.textContent?.includes("Restore"), false, "no live in-app Restore button");

	const createBtn = dom.document.querySelector('[data-testid="backup-create"]') as HTMLButtonElement;
	assert.ok(createBtn);
	await act(async () => { createBtn.click(); });
	assert.deepEqual(calls[0], { url: "/api/storage/backups", method: "POST" });
	const row = dom.document.querySelector('[data-testid="backup-item-backup-2026-12-16T12-00-00-000Z-abcdef12"]');
	assert.ok(row);
	assert.match(row.textContent ?? "", /Manual/);
	assert.match(row.textContent ?? "", /Verified/);
	assert.match(row.textContent ?? "", /14 files/);
	assert.match(row.textContent ?? "", /includes plugin data/);

	const deleteBtn = dom.document.querySelector('[data-testid="backup-delete-backup-2026-12-16T12-00-00-000Z-abcdef12"]') as HTMLButtonElement;
	assert.ok(deleteBtn);
	await act(async () => { deleteBtn.click(); });
	assert.deepEqual(calls[1], {
		url: "/api/storage/backups/backup-2026-12-16T12-00-00-000Z-abcdef12",
		method: "DELETE",
	});
	assert.ok(dom.document.querySelector('[data-testid="backups-empty"]'));
});
