import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "file:///c:/Users/patri/learnharness/node_modules/linkedom/esm/index.js";
import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";

function liveMarkup(svg: string): string[] {
	const { document } = parseHTML(`<!doctype html><html><body><div id="r">${svg}</div></body></html>`);
	const hits: string[] = document.body.children.length === 1 ? [] : ["escaped holder"];
	for (const el of Array.from(document.getElementById("r")!.querySelectorAll("*")) as Element[]) {
		const tag = el.localName.toLowerCase();
		if (/^(script|img|iframe|object|embed|style|a|image|use|animate|set|link|meta|base|form)$/.test(tag)) hits.push(`<${tag}>`);
		if (el.closest("foreignObject") && tag !== "div" && tag !== "foreignobject" && !el.closest("math")) hits.push(`<${tag}> in foreignObject`);
		for (const a of Array.from(el.attributes)) {
			if (/^on|^(xlink:)?href$|^src$/i.test(a.name)) hits.push(`${a.name}=`);
			if (a.name === "style" && /url\s*\(|javascript:|expression\s*\(/i.test(a.value)) hits.push(a.value);
		}
	}
	return hits;
}

describe("chat diagrams (pele) escaping", () => {
	it("model-written chart text never becomes live markup", () => {
		const E = "<img src=x onerror=alert(1)>";
		assert.ok(liveMarkup(`<svg><text>${E}</text></svg>`).length > 0, "checker sanity"); console.log("FO-control:", JSON.stringify(liveMarkup(`<svg><foreignObject><div><b>y</b></div></foreignObject></svg>`)), "MATH-ok:", JSON.stringify(liveMarkup(renderMermaid(`flowchart LR\nA[\"$$x^2$$\"]`).svg!)));
		for (const chart of [
			`flowchart LR\nA["${E} #quot;><script>alert(1)</script> & 'q'"] -->|"${E}"| B\nsubgraph S ["</text></svg>${E}"]\nC\nend\nclick A "javascript:alert(1)" "${E}"\nclick B call alert()`,
			"flowchart LR\nA[\"`" + E + " **b**`\"]",
			`flowchart LR\naccTitle: </title><script>alert(1)</script>\nA-->B`,
			`%%{init: {"themeCSS":"</style><script>alert(1)</script>","flowchart":{"htmlLabels":true}}}%%\nflowchart LR\nA["${E}"]`,
			`block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="alert(1)`,
			`sequenceDiagram\nparticipant A as ${E}\nA->>B: "><script>alert(1)</script>\nNote over A,B: ${E}`,
			`classDiagram\nclass A {\n+${E} m()\n}\nnote for A "${E}"`,
			`stateDiagram-v2\nstate "${E}" as S\nS --> T : ${E}`,
			`erDiagram\n"${E}" ||--o{ B : "${E}"`,
			`flowchart LR\nA["$$${E}$$"] --> B["$$\\verb|${E}|$$"] --> C["$$\\href{javascript:alert(1)}{x}$$"]`,
		]) {
			const { svg, error } = renderMermaid(chart);
			assert.equal(error, null, chart);
			assert.deepEqual(liveMarkup(svg!), [], chart);
		}
	});
});

