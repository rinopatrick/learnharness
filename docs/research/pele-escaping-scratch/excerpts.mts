import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
import { analyze } from "./analyze.mts";
const C: Record<string, [string, RegExp]> = {
	nodeImg: [`flowchart LR\nA["<img src=x onerror=alert(1)>"] --> B`, /<text[^>]*>[^<]*img[^<]*<\/text>/],
	nodeScriptEnt: [`flowchart LR\nA["#quot;><script>alert(1)</script>"]`, /<text[^>]*>[^<]*script[^<]*<\/text>/],
	nodeAmpQuote: [`flowchart LR\nA["A & B &amp; 'a' #quot;q#quot;"]`, /<text[^>]*>[^<]*&amp;[^<]*<\/text>/],
	nodeEntityDecode: [`flowchart LR\nA["&lt;img src=x onerror=alert(1)&gt;"]`, /<text[^>]*>[^<]*img[^<]*<\/text>/],
	edgeLabel: [`flowchart LR\nA -->|"<img src=x onerror=alert(1)>"| B`, /<text[^>]*>[^<]*img[^<]*<\/text>/],
	subgraph: [`flowchart LR\nsubgraph S1 ["</text></svg><img src=x onerror=alert(1)>"]\nA\nend`, /<text[^>]*>[^<]*img[^<]*<\/text>/],
	markdown: ["flowchart LR\nA[\"`<img src=x onerror=alert(1)> **b**`\"]", /<text[\s\S]{0,400}?<\/text>/],
	clickTooltip: [`flowchart LR\nA["x"]\nclick A "javascript:alert(1)" "<img src=x onerror=alert(1)>"`, /href|<a |<title>[^<]*<\/title>|javascript|tooltip|img/],
	clickHttps: [`flowchart LR\nA["x"]\nclick A "https://example.com/" "tip"`, /href|<a |<title>[^<]*<\/title>|example/],
	clickCall: [`flowchart LR\nA["x"]\nclick A call alert()`, /onclick|alert|<a /],
	atImg: [`flowchart LR\nA@{ img: "https://example.com/x.png", label: "x", pos: "t", h: 60 }`, /<image|href|example/],
	initTheme: [`%%{init: {"themeCSS":"</style><script>alert(1)</script>","themeVariables":{"primaryColor":"red\\"><img src=x onerror=alert(1)>"}}}%%\nflowchart LR\nA-->B`, /script|onerror|themeCSS|<style/],
	seqMsg: [`sequenceDiagram\nparticipant A as <img src=x onerror=alert(1)>\nA->>B: "><script>alert(1)</script>`, /<text[^>]*>[^<]*(img|script)[^<]*<\/text>/g],
	classMember: [`classDiagram\nclass A {\n+<img src=x onerror=alert(1)> m()\n}`, /<text[^>]*>[^<]*img[^<]*<\/text>|<tspan[^>]*>[^<]*img[^<]*<\/tspan>/],
	accTitle: [`flowchart LR\naccTitle: </title><script>alert(1)</script>\nA-->B`, /<title[^>]*>[^<]*<\/title>/],
	styleQuote: [`block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="x`, / style="[^"]*red[^"]*"/],
	mathImg: [`flowchart LR\nA["$$<img src=x onerror=alert(1)>$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathText: [`flowchart LR\nA["$$\\text{</math><img src=x onerror=alert(1)>}$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathHref: [`flowchart LR\nA["$$\\href{javascript:alert(1)}{x}$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathColor: [`flowchart LR\nA["$$\\color{red#quot; onload=#quot;alert(1)}{x}$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathColorCss: [`flowchart LR\nA["$$\\textcolor{red;background:url(javascript:alert(1))}{x}$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathData: [`flowchart LR\nA["$$\\data{onclick=alert(1)}{y}$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathBreakout: [`flowchart LR\nA["$$</div></foreignObject><img src=x onerror=alert(1)>$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathVerb: [`flowchart LR\nA["$$\\verb|<img src=x onerror=alert(1)>|$$"]`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*<\/text>/],
	mathSeq: [`sequenceDiagram\nA->>B: $$\\text{<img src=x onerror=alert(1)>}$$`, /<foreignObject[\s\S]*?<\/foreignObject>|<text[^>]*>[^<]*img[^<]*<\/text>/],
};
for (const [k, [src, re]] of Object.entries(C)) {
	const r = renderMermaid(src);
	if (r.error !== null) { console.log(`## ${k}\nERROR ${r.error.split("\n")[0]}`); continue; }
	const a = analyze(r.svg);
	const ex = re.global ? [...r.svg.matchAll(re)].map((m) => m[0]).join(" … ") : (re.exec(r.svg)?.[0] ?? "(no match)");
	console.log(`## ${k}\nfindings=${JSON.stringify(a.findings.filter((f) => f.kind !== "url-attr"))} hrefs=${(r.svg.match(/href/g) ?? []).length} <a=${(r.svg.match(/<a\b/g) ?? []).length} <image=${(r.svg.match(/<image\b/g) ?? []).length}\n${ex.slice(0, 700)}`);
}
