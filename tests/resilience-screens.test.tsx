import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import AppError from "../app/error.tsx";
import GlobalError from "../app/global-error.tsx";
import Loading from "../app/loading.tsx";
import NotFound from "../app/not-found.tsx";
import { GlobalErrorView } from "../components/global-error-view.tsx";
import { extractErrorDetails } from "../components/resilience-screens.tsx";

let root: Root | undefined;
let cleanupDom: (() => void) | undefined;

function mount(element: React.ReactElement, clipboardWrites: string[] = []) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const fakeNavigator = {
		clipboard: {
			writeText: async (text: string) => {
				clipboardWrites.push(text);
			},
		},
	};
	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		Node: dom.window.Node,
		navigator: fakeNavigator,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(
		Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	cleanupDom = () => {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	const container = dom.document.getElementById("root")!;
	root = createRoot(container);
	act(() => {
		root!.render(element);
	});
	return { dom, container };
}

afterEach(() => {
	if (root) {
		act(() => {
			root!.unmount();
		});
		root = undefined;
	}
	cleanupDom?.();
	cleanupDom = undefined;
});

describe("extractErrorDetails", () => {
	it("extracts digest reference and redacts bearer/api-key secrets", () => {
		const details = extractErrorDetails(
			Object.assign(new Error("Failed with Bearer secret_token_xyz and sk-proj-abcdef12345"), {
				digest: "dig_42",
			}),
		);
		assert.equal(details.reference, "dig_42");
		assert.doesNotMatch(details.summary, /secret_token_xyz/);
		assert.doesNotMatch(details.summary, /sk-proj-abcdef12345/);
		assert.match(details.summary, /\[REDACTED\]/);
		assert.match(details.copyPayload, /Reference: dig_42/);
	});

	it("handles string and unknown errors cleanly", () => {
		const strDetails = extractErrorDetails("Route failed ?token=abc999");
		assert.equal(strDetails.reference, null);
		assert.doesNotMatch(strDetails.summary, /abc999/);

		const unknownDetails = extractErrorDetails(null);
		assert.equal(unknownDetails.reference, null);
		assert.equal(unknownDetails.summary, "An unexpected error interrupted this view.");
	});
});

describe("app/error.tsx", () => {
	it("renders inside sidebar toggle layout with collapsed details, retry, home link, and copy feedback", async () => {
		const consoleErrors: unknown[] = [];
		const originalConsoleError = console.error;
		console.error = (...args: unknown[]) => consoleErrors.push(args);

		try {
			const clipboardWrites: string[] = [];
			let retried = 0;
			const err = Object.assign(new Error("boom"), { digest: "err_digest_1" });
			const { dom } = mount(
				<AppError error={err} retry={() => { retried++; }} reset={() => {}} />,
				clipboardWrites,
			);

			assert.equal(consoleErrors.length, 1);
			const toggle = dom.document.querySelector('button[aria-label="Open sidebar"]');
			assert.ok(toggle, "SidebarToggle should remain present");

			const details = dom.document.querySelector("details");
			assert.ok(details);
			assert.equal(details.hasAttribute("open"), false);
			assert.match(details.textContent ?? "", /Reference: err_digest_1/);

			const homeLink = dom.document.querySelector('a[href="/"]');
			assert.equal(homeLink?.textContent, "Back to sessions");

			const buttons = [...dom.document.querySelectorAll("button")];
			const tryAgain = buttons.find((b) => b.textContent === "Try again");
			assert.ok(tryAgain);
			act(() => {
				tryAgain.click();
			});
			assert.equal(retried, 1);

			const copyBtn = buttons.find((b) => b.textContent === "Copy details");
			assert.ok(copyBtn);
			await act(async () => {
				copyBtn.click();
				await Promise.resolve();
			});
			assert.equal(clipboardWrites.length, 1);
			assert.match(clipboardWrites[0]!, /Reference: err_digest_1/);
			assert.equal(copyBtn.textContent, "Copied details");
		} finally {
			console.error = originalConsoleError;
		}
	});

	it("falls back to reset when retry is not provided", () => {
		const originalConsoleError = console.error;
		console.error = () => {};
		try {
			let resetCalls = 0;
			const { dom } = mount(<AppError error={new Error("reset check")} reset={() => { resetCalls++; }} />);
			const tryAgain = [...dom.document.querySelectorAll("button")].find((b) => b.textContent === "Try again");
			assert.ok(tryAgain);
			act(() => {
				tryAgain.click();
			});
			assert.equal(resetCalls, 1);
		} finally {
			console.error = originalConsoleError;
		}
	});
});

describe("app/global-error.tsx", () => {
	it("renders a standalone themed HTML document with LhMark and collapsed details", () => {
		const html = renderToStaticMarkup(
			<GlobalError
				error={Object.assign(new Error("Root crash"), { digest: "global_99" })}
				retry={() => {}}
				reset={() => {}}
			/>,
		);
		assert.match(html, /^<html lang="en">/);
		assert.match(html, /--lh-line-strong:\s*#e6e6e6/);
		assert.match(html, /@media \(prefers-color-scheme:\s*light\)/);
		assert.match(html, /<svg/);
		assert.match(html, /LearnHarness couldn&#x27;t load/);
		assert.match(html, /<details[^>]*>/);
		assert.doesNotMatch(html, /<details[^>]*open/);
		assert.match(html, /Reference: global_99/);
		assert.match(html, /Reload app/);
		assert.match(html, /href="\/"/);
	});

	it("invokes retry on GlobalErrorView and logs the error", () => {
		const consoleErrors: unknown[] = [];
		const originalConsoleError = console.error;
		console.error = (...args: unknown[]) => consoleErrors.push(args);
		try {
			let reloadCalls = 0;
			const { dom } = mount(
				<GlobalErrorView error={new Error("Fatal")} retry={() => { reloadCalls++; }} reset={() => {}} />,
			);
			const reloadBtn = [...dom.document.querySelectorAll("button")].find((b) => b.textContent === "Reload app");
			assert.ok(reloadBtn);
			act(() => {
				reloadBtn.click();
			});
			assert.equal(reloadCalls, 1);
			assert.equal(consoleErrors.length, 1);
		} finally {
			console.error = originalConsoleError;
		}
	});

	it("falls back to reset on GlobalErrorView when retry is omitted", () => {
		const consoleErrors: unknown[] = [];
		const originalConsoleError = console.error;
		console.error = (...args: unknown[]) => consoleErrors.push(args);
		try {
			let resetCalls = 0;
			const { dom } = mount(
				<GlobalErrorView error={new Error("Fatal reset")} reset={() => { resetCalls++; }} />,
			);
			const reloadBtn = [...dom.document.querySelectorAll("button")].find((b) => b.textContent === "Reload app");
			assert.ok(reloadBtn);
			act(() => {
				reloadBtn.click();
			});
			assert.equal(resetCalls, 1);
			assert.equal(consoleErrors.length, 1);
		} finally {
			console.error = originalConsoleError;
		}
	});
});

describe("app/not-found.tsx and app/loading.tsx", () => {
	it("renders themed 404 screen inside sidebar layout", () => {
		const { dom } = mount(<NotFound />);
		const text = dom.document.body.textContent ?? "";
		assert.match(text, /404 · Not found/);
		assert.match(text, /Session or page not found/);
		assert.ok(dom.document.querySelector('button[aria-label="Open sidebar"]'));
		assert.equal(dom.document.querySelector('a[href="/"]')?.textContent, "Back to sessions");
		assert.equal(dom.document.querySelector('a[href="/chat/new"]')?.textContent, "New session");
	});

	it("renders minimal loading screen with BrailleSpinner inside sidebar layout", () => {
		const { dom } = mount(<Loading />);
		assert.ok(dom.document.querySelector('button[aria-label="Open sidebar"]'));
		assert.ok(dom.document.querySelector('[data-testid="braille-spinner"]'));
		assert.match(dom.document.body.textContent ?? "", /Loading…/);
	});
});
