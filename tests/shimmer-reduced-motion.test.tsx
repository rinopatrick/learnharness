import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Shimmer } from "../components/ai-elements/shimmer.tsx";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

let root: Root | undefined;
let cleanupDom: (() => void) | undefined;

function mountShimmer(element: React.ReactElement, initialReducedMotion: boolean) {
	const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	let matches = initialReducedMotion;
	const listeners = new Set<(event: MediaQueryListEvent) => void>();
	const pendingRafs = new Set<ReturnType<typeof setTimeout>>();

	const matchMediaStub = ((query: string) => ({
		get matches() {
			return query === REDUCED_MOTION_QUERY ? matches : false;
		},
		media: query,
		onchange: null,
		addEventListener(type: string, listener: (event: MediaQueryListEvent) => void) {
			if (type === "change" && query === REDUCED_MOTION_QUERY) listeners.add(listener);
		},
		removeEventListener(type: string, listener: (event: MediaQueryListEvent) => void) {
			if (type === "change" && query === REDUCED_MOTION_QUERY) listeners.delete(listener);
		},
		addListener() {},
		removeListener() {},
		dispatchEvent: () => false,
	})) as unknown as typeof window.matchMedia;

	dom.window.matchMedia = matchMediaStub;

	const globals: Record<string, unknown> = {
		React,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		SVGElement: dom.window.SVGElement,
		Node: dom.window.Node,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		getComputedStyle: dom.window.getComputedStyle?.bind(dom.window),
		requestAnimationFrame: (cb: FrameRequestCallback) => {
			const timer = setTimeout(() => {
				pendingRafs.delete(timer);
				cb(Date.now());
			}, 16);
			pendingRafs.add(timer);
			return timer as unknown as number;
		},
		cancelAnimationFrame: (id: number) => {
			const timer = id as unknown as ReturnType<typeof setTimeout>;
			pendingRafs.delete(timer);
			clearTimeout(timer);
		},
		IS_REACT_ACT_ENVIRONMENT: true,
	};

	const saved = new Map(
		Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	cleanupDom = () => {
		for (const timer of pendingRafs) clearTimeout(timer);
		pendingRafs.clear();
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

	const setReducedMotion = (next: boolean) => {
		matches = next;
		const event = { matches: next, media: REDUCED_MOTION_QUERY } as MediaQueryListEvent;
		act(() => {
			for (const listener of [...listeners]) listener(event);
		});
	};

	return { container, setReducedMotion };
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

describe("Shimmer reduced-motion support", () => {
	it("SSRs safely without window and preserves text", () => {
		assert.equal(typeof globalThis.window, "undefined");
		const html = renderToStaticMarkup(<Shimmer>Thinking…</Shimmer>);
		assert.match(html, /^<p[^>]*>Thinking…<\/p>$/);
		assert.match(html, /bg-clip-text/);
	});

	it("renders static muted text without gradient styles when prefers-reduced-motion: reduce matches", () => {
		const { container } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			true,
		);
		const el = container.firstElementChild!;
		assert.equal(el.tagName, "SPAN");
		assert.equal(el.textContent, "Thinking…");
		const className = el.getAttribute("class") ?? "";
		assert.match(className, /\btext-muted-foreground\b/);
		assert.match(className, /\btext-xs\b/);
		assert.doesNotMatch(className, /\bbg-clip-text\b/);
		assert.doesNotMatch(className, /\btext-transparent\b/);
		const styleAttr = el.getAttribute("style") ?? "";
		assert.doesNotMatch(styleAttr, /--spread/);
		assert.doesNotMatch(styleAttr, /background-image/i);
	});

	it("renders animated shimmer styles when prefers-reduced-motion does not match", () => {
		const { container } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			false,
		);
		const el = container.firstElementChild!;
		assert.equal(el.tagName, "SPAN");
		assert.equal(el.textContent, "Thinking…");
		const className = el.getAttribute("class") ?? "";
		assert.match(className, /\bbg-clip-text\b/);
		assert.match(className, /\btext-transparent\b/);
		const styleAttr = el.getAttribute("style") ?? "";
		assert.match(styleAttr, /--spread:\s*18px/);
	});

	it("reacts to live OS prefers-reduced-motion changes without hook-order errors", () => {
		const { container, setReducedMotion } = mountShimmer(
			<Shimmer as="span" className="text-xs">Thinking…</Shimmer>,
			false,
		);

		assert.match(container.firstElementChild!.getAttribute("class") ?? "", /\bbg-clip-text\b/);

		setReducedMotion(true);
		const reducedEl = container.firstElementChild!;
		assert.match(reducedEl.getAttribute("class") ?? "", /\btext-muted-foreground\b/);
		assert.doesNotMatch(reducedEl.getAttribute("class") ?? "", /\bbg-clip-text\b/);
		assert.doesNotMatch(reducedEl.getAttribute("style") ?? "", /--spread/);

		setReducedMotion(false);
		const animatedEl = container.firstElementChild!;
		assert.match(animatedEl.getAttribute("class") ?? "", /\bbg-clip-text\b/);
		assert.match(animatedEl.getAttribute("class") ?? "", /\btext-transparent\b/);
	});
});
