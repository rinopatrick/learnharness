import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "file:///c:/Users/patri/learnharness/node_modules/linkedom/esm/index.js";
import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";

const EVIL = "<img src=x onerror=alert(1)>";
const LIVE_TAGS = new Set(["script", "img", "iframe", "object", "embed", "style", "a", "image", "use", "animate", "set", "link", "meta", "base", "form"]);

/** Parse like innerHTML (HTML parser) and return every live tag/attribute found. */
export function liveMarkup(svg: string): string[] {
	const { document } = parseHTML(`<!doctype html><html><body><div id="r">${svg}</div></body></html>`);
	const root = document.getElementById("r")!;
	const hits: string[] = [];
	if (document.body.children.length !== 1) hits.push("markup escaped the holder");
	for (const el of Array.from(root.querySelectorAll("*")) as Element[]) {
		const tag = el.localName.toLowerCase();
		if (LIVE_TAGS.has(tag)) hits.push(`<${tag}>`);
		if (tag === "foreignobject") {
			for (const inner of Array.from(el.querySelectorAll("*")) as Element[]) {
				const t = inner.localName.toLowerCase();
				if (t !== "div" && !inner.closest("math")) hits.push(`<${t}> inside foreignObject`);
			}
		}
		for (const a of Array.from(el.attributes)) {
			if (/^on/i.test(a.name) || /^(xlink:)?href$|^src$/i.test(a.name)) hits.push(`${a.name}= on <${tag}>`);
			if (a.name === "style" && /url\s*\(|javascript:|expression\s*\(/i.test(a.value)) hits.push(`style="${a.value}"`);
		}
	}
	return hits;
}

describe("chat diagrams (pele) escaping", () => {
	it("the checker itself flags live markup (negative control)", () => {
		assert.deepEqual(liveMarkup(`<svg><text>${EVIL}</text></svg>`).length > 0, true);
		assert.ok(liveMarkup(`<svg><foreignObject><div><b onclick="x">y</b></div></foreignObject></svg>`).length > 0);
	});

	it("model-written diagram text never becomes a live tag, handler, URL, or CSS url()", () => {
		const charts = [
			`flowchart LR\nA["${EVIL} #quot;><script>alert(1)</script> & 'q'"] -->|"${EVIL}"| B\nsubgraph S ["</text></svg>${EVIL}"]\nC\nend\nclick A "javascript:alert(1)" "${EVIL}"\nclick B call alert()`,
			"flowchart LR\nA[\"`" + EVIL + " **b**`\"]",
			`flowchart LR\naccTitle: </title><script>alert(1)</script>\nA-->B`,
			`%%{init: {"themeCSS":"</style><script>alert(1)</script>","flowchart":{"htmlLabels":true}}}%%\nflowchart LR\nA["${EVIL}"]`,
			`block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="alert(1)`,
			`sequenceDiagram\nparticipant A as ${EVIL}\nA->>B: "><script>alert(1)</script>\nNote over A,B: ${EVIL}`,
			`classDiagram\nclass A {\n+${EVIL} m()\n}\nnote for A "${EVIL}"`,
			`stateDiagram-v2\nstate "${EVIL}" as S\nS --> T : ${EVIL}`,
			`erDiagram\n"${EVIL}" ||--o{ B : "${EVIL}"`,
			`flowchart LR\nA["$$${EVIL}$$"] --> B["$$\\verb|${EVIL}|$$"] --> C["$$\\href{javascript:alert(1)}{x}$$"]`,
		];
		for (const chart of charts) {
			const { svg, error } = renderMermaid(chart);
			assert.equal(error, null, chart);
			assert.deepEqual(liveMarkup(svg!), [], chart);
		}
	});
});
