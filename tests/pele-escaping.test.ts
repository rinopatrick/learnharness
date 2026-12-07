import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { PELE_RENDER_OPTIONS, renderMermaid } from "../components/mermaid-render.ts";

function liveMarkup(svg: string): string[] {
	const { document } = parseHTML(`<!doctype html><html><body><div id="r">${svg}</div></body></html>`);
	const root = document.getElementById("r");
	if (!root || document.body.children.length !== 1) return ["escaped holder"];
	const hits: string[] = [];
	for (const el of Array.from(root.querySelectorAll("*"))) {
		const tag = el.localName.toLowerCase();
		if (/^(script|img|iframe|object|embed|style|a|image|use|animate|set|link|meta|base|form)$/.test(tag)) {
			hits.push(`<${tag}>`);
		}
		if (el.closest("foreignObject, foreignobject") && tag !== "div" && tag !== "foreignobject" && !el.closest("math")) {
			hits.push(`<${tag}> in foreignObject`);
		}
		for (const attr of Array.from(el.attributes)) {
			if (/^on|^(xlink:)?href$|^src$/i.test(attr.name)) hits.push(`${attr.name}=`);
			if (attr.name.toLowerCase() === "style" && /url\s*\(|javascript:|expression\s*\(/i.test(attr.value)) {
				hits.push(attr.value);
			}
		}
	}
	return hits;
}

describe("chat diagrams (pele) escaping regression", () => {
	it("locks host-fixed Pele and Temml security options", () => {
		assert.equal(PELE_RENDER_OPTIONS.images, false);
		assert.equal(PELE_RENDER_OPTIONS.links, false);
		assert.equal("icons" in PELE_RENDER_OPTIONS, false);
		const source = readFileSync(new URL("../components/mermaid-render.ts", import.meta.url), "utf8");
		assert.match(source, /const TEMML_OPTIONS\s*=\s*\{[\s\S]*?\btrust:\s*false\b/);
	});

	it("model-written chart text never becomes live markup while Temml math still renders", () => {
		const payload = "<img src=x onerror=alert(1)>";
		assert.ok(liveMarkup(`<svg><text>${payload}</text></svg>`).length > 0, "checker sanity");

		const validMath = renderMermaid('flowchart LR\nA["$$x^2 + \\frac{1}{2}$$"]');
		assert.equal(validMath.error, null);
		assert.ok(validMath.svg?.includes("<foreignObject"));
		assert.ok(validMath.svg?.includes("<math"));
		assert.deepEqual(liveMarkup(validMath.svg!), []);

		const attackCharts = [
			`flowchart LR\nA["${payload} #quot;><script>alert(1)</script> & 'q'"] -->|"${payload}"| B\nsubgraph S ["</text></svg>${payload}"]\nC\nend\nclick A "javascript:alert(1)" "${payload}"\nclick B call alert()`,
			"flowchart LR\nA[\"`" + payload + " **b**`\"]",
			`flowchart LR\naccTitle: </title><script>alert(1)</script>\nA-->B`,
			`%%{init: {"themeCSS":"</style><script>alert(1)</script>","flowchart":{"htmlLabels":true}}}%%\nflowchart LR\nA["${payload}"]`,
			`block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="alert(1)`,
			`sequenceDiagram\nparticipant A as ${payload}\nA->>B: "><script>alert(1)</script>\nNote over A,B: ${payload}`,
			`classDiagram\nclass A {\n+${payload} m()\n}\nnote for A "${payload}"`,
			`stateDiagram-v2\nstate "${payload}" as S\nS --> T : ${payload}`,
			`erDiagram\n"${payload}" ||--o{ B : "${payload}"`,
			`flowchart LR\nA["$$${payload}$$"] --> B["$$\\verb|${payload}|$$"] --> C["$$\\href{javascript:alert(1)}{x}$$"]`,
			`flowchart LR\nA["$$\\includegraphics{https://evil.test/x.png}$$"] --> B["$$\\style{color:red}{x}$$"] --> C["$$\\htmlData{foo=bar}{x}$$"]`,
		];

		for (const chart of attackCharts) {
			const { svg, error } = renderMermaid(chart);
			assert.equal(error, null, chart);
			assert.ok(svg, chart);
			assert.deepEqual(liveMarkup(svg), [], chart);
		}
	});
});
