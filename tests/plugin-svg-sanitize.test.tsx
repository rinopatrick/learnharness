import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { sanitizePluginSvg } from "../lib/sanitize-plugin-svg.ts";
import { createPluginUiStore, PluginUiHost as Host } from "../components/plugin-ui-host.tsx";
import { PluginSidebarActions } from "../components/plugin-chrome.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

function PluginUiHost(props: React.ComponentProps<typeof Host>) {
	return <InteractionLayersProvider><Host {...props} /></InteractionLayersProvider>;
}

async function withDom(run: (dom: ReturnType<typeof parseHTML>) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div><div id='target'></div></body></html>");
	const values = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	try {
		await run(dom);
	} finally {
		await new Promise((resolve) => setTimeout(resolve, 5));
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

describe("sanitizePluginSvg", () => {
	it("preserves safe SVG geometry, currentColor presentation, local url(#id), title/desc, and data-* hooks", () => {
		const raw = [
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">',
			"<title>Brush</title>",
			"<defs><linearGradient id=\"grad-1\"><stop offset=\"0%\" stop-color=\"currentColor\" /></linearGradient></defs>",
			'<g clip-path="url(#clip-1)"><path data-fixture-svg="true" data-glyph="brush" d="M2 2h20v20H2z" fill="url(#grad-1)" /></g>',
			"</svg>",
		].join("");
		const clean = sanitizePluginSvg(raw);
		assert.ok(clean);
		const { document } = parseHTML(`<div>${clean}</div>`);
		const svg = document.querySelector("svg");
		assert.ok(svg);
		assert.equal(svg.getAttribute("stroke"), "currentColor");
		assert.equal(svg.getAttribute("stroke-width"), "2");
		assert.equal(svg.querySelector("title")?.textContent, "Brush");
		assert.equal(svg.querySelector("g")?.getAttribute("clip-path"), "url(#clip-1)");
		const path = svg.querySelector("path");
		assert.equal(path?.getAttribute("data-fixture-svg"), "true");
		assert.equal(path?.getAttribute("data-glyph"), "brush");
		assert.equal(path?.getAttribute("fill"), "url(#grad-1)");
	});

	it("strips dangerous elements, handlers, style, external URLs, and entity-encoded scripts", () => {
		const nasty = [
			'<svg viewBox="0 0 24 24" onload="alert(1)" style="background:url(https://evil.test/x)">',
			"<!-- comment --><script>alert(1)</script><style>body{display:none}</style>",
			'<foreignObject><img src=x onerror=alert(1)></foreignObject>',
			'<use href="https://evil.test/sprite.svg#x" />',
			'<image xlink:href="javascript:alert(1)" />',
			'<a href="javascript:alert(1)"><path d="M0 0" /></a>',
			'<animate attributeName="href" to="javascript:alert(1)" />',
			'<path /onclick="alert(2)" d="M1 1h5" fill="url(https://evil.test/bg)" stroke="java&#x73;cript:alert(3)" />',
			'<circle cx="12" cy="12" r="4" fill="currentColor" />',
			"</svg><script>alert(9)</script>",
		].join("");
		const clean = sanitizePluginSvg(nasty);
		assert.ok(clean);
		const { document } = parseHTML(`<div id="wrap">${clean}</div>`);
		const wrap = document.getElementById("wrap")!;
		assert.equal(wrap.querySelectorAll("script, style, foreignObject, foreignobject, img, use, image, a, animate").length, 0);
		assert.equal(wrap.innerHTML.toLowerCase().includes("javascript:"), false);
		assert.equal(wrap.innerHTML.toLowerCase().includes("evil.test"), false);
		assert.equal(wrap.innerHTML.toLowerCase().includes("alert("), false);
		for (const el of Array.from(wrap.querySelectorAll("*"))) {
			for (const attr of Array.from(el.attributes)) {
				assert.equal(/^on/i.test(attr.name), false, `unexpected handler ${attr.name}`);
				assert.notEqual(attr.name.toLowerCase(), "style");
			}
		}
		assert.ok(wrap.querySelector("path"));
		assert.equal(wrap.querySelector("circle")?.getAttribute("fill"), "currentColor");
	});

	it("returns null for non-SVG HTML, malformed tags, or oversized input", () => {
		assert.equal(sanitizePluginSvg('<img src=x onerror="alert(1)">'), null);
		assert.equal(sanitizePluginSvg("   "), null);
		assert.equal(sanitizePluginSvg('<svg viewBox="0 0 16 16"><path d="M0 0"'), null);
		assert.equal(sanitizePluginSvg(`<svg>${"a".repeat(70_000)}</svg>`), null);
	});
});

describe("plugin icon sink sanitization in chrome and UI host", () => {
	it("sanitizes action.icon in PluginSidebarActions and falls back to PuzzleIcon for non-SVG input", async () => {
		const f = await mountPluginChrome(
			{
				activate(ctx) {
					ctx.registerAction({
						id: "xss-svg",
						name: "Sanitized",
						icon: '<svg viewBox="0 0 16 16" onload="alert(1)"><script>alert(1)</script><path data-safe="1" d="M2 2h12" /></svg>',
						run() {},
					});
					ctx.registerAction({
						id: "non-svg",
						name: "Fallback",
						icon: '<img src=x onerror="alert(1)">',
						run() {},
					});
					ctx.placeAction({ id: "a1", actionId: "xss-svg", location: "sidebar" });
					ctx.placeAction({ id: "a2", actionId: "non-svg", location: "sidebar" });
				},
			},
			<PluginSidebarActions><button type="button">Teaching</button></PluginSidebarActions>,
		);
		try {
			const b1 = f.document.querySelector('[data-plugin-action="fixture/a1"]')!;
			const svg1 = b1.querySelector("svg")!;
			assert.equal(svg1.getAttribute("onload"), null);
			assert.equal(b1.querySelector("script"), null);
			assert.ok(b1.querySelector('path[data-safe="1"]'));

			const b2 = f.document.querySelector('[data-plugin-action="fixture/a2"]')!;
			assert.equal(b2.querySelector("img"), null);
			assert.ok(b2.querySelector("svg"), "falls back to host PuzzleIcon");
		} finally {
			await f.close();
		}
	});

	it("sanitizes props.icon in mountButton and rejects non-SVG icons for iconOnly buttons", () =>
		withDom(async () => {
			const store = createPluginUiStore();
			const scope = new AbortController();
			const ui = store.createUi({ signal: scope.signal });
			const target = document.querySelector<HTMLElement>("#target")!;
			const root = createRoot(document.querySelector("#root")!);
			try {
				assert.throws(
					() => ui.mountButton(target, { label: "Bad", iconOnly: true, icon: '<img src=x onerror="alert(1)">', onClick() {} }, { signal: scope.signal }),
					TypeError,
				);
				await act(async () => {
					root.render(<PluginUiHost store={store} />);
					ui.mountButton(
						target,
						{
							label: "Clean",
							icon: '<svg viewBox="0 0 16 16" onclick="alert(1)"><foreignObject><img src=x onerror=alert(1)></foreignObject><path data-glyph="ok" d="M1 1h14" /></svg>',
							onClick() {},
						},
						{ signal: scope.signal },
					);
				});
				const button = target.querySelector("button")!;
				assert.equal(button.querySelector("foreignObject, foreignobject, img"), null);
				assert.equal(button.querySelector("svg")?.getAttribute("onclick"), null);
				assert.ok(button.querySelector('path[data-glyph="ok"]'));

				await act(async () => {
					ui.mountButton(target, { label: "NoIcon", icon: '<img src=x onerror="alert(1)">', onClick() {} }, { signal: scope.signal });
				});
				const buttons = target.querySelectorAll("button");
				assert.equal(buttons[1]!.querySelector('[data-slot="button-icon"]'), null);
				assert.equal(buttons[1]!.textContent, "NoIcon");
			} finally {
				await act(async () => {
					scope.abort();
					root.unmount();
				});
			}
		}));
});
