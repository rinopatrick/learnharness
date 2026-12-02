import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
import { analyze } from "./analyze.mts";

const cases: Record<string, string> = {
	baseline: `flowchart LR\nA-->B\nstyle A fill:#f9f,stroke:#333,color:red`,
	"url-paren": `flowchart LR\nA-->B\nstyle A fill:url(#x)`,
	"url-js": `flowchart LR\nA-->B\nstyle A fill:url(javascript:alert(1))`,
	"semicolon": `flowchart LR\nA-->B\nstyle A fill:red;stroke:blue`,
	"lt": `flowchart LR\nA-->B\nstyle A fill:red<script>`,
	"quote-in-value": `flowchart LR\nA-->B\nstyle A font-family:"x" y`,
	"sq-in-value": `flowchart LR\nA-->B\nstyle A font-family:'x' y`,
	"background": `flowchart LR\nA-->B\nstyle A background:red,fill:blue`,
	"important": `flowchart LR\nA-->B\nstyle A fill:red !important`,
	"classDef-ok": `flowchart LR\nA:::c-->B\nclassDef c fill:#f00,stroke:#00f,color:#fff,font-weight:bold`,
	"classDef-url": `flowchart LR\nA:::c-->B\nclassDef c fill:url(x)`,
	"classDef-name-chars": `flowchart LR\nA:::c-d_e-->B\nclassDef c-d_e fill:#f00`,
	"linkStyle-ok": `flowchart LR\nA-->B\nlinkStyle 0 stroke:#f00,stroke-width:4px`,
	"linkStyle-url": `flowchart LR\nA-->B\nlinkStyle 0 stroke:url(x)`,
	"state-classDef-url": `stateDiagram-v2\nclassDef evil fill:url(javascript:alert(1)),color:red\nA:::evil\nA --> B`,
	"state-classDef-quote": `stateDiagram-v2\nclassDef evil fill:red" onload="x\nA:::evil\nA --> B`,
	"state-style": `stateDiagram-v2\nA --> B\nstyle B fill:red;background:url(javascript:alert(1))`,
	"block-style": `block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="x`,
	"block-classDef": `block-beta\na b\nclassDef evil fill:red" onload="x\nclass b evil`,
	"seq-rect-quote": `sequenceDiagram\nrect rgb(0,0,0" onload="alert(1))\nA->>B: x\nend`,
	"seq-box-color": `sequenceDiagram\nbox red" onload="alert(1) Title\nparticipant A\nend\nA->>A: x`,
	"c4-style": `C4Context\nPerson(a, "x")\nUpdateElementStyle(a, $bgColor="red\\" onload=\\"alert(1)", $fontColor="url(javascript:alert(1))", $borderColor="</style><script>alert(1)</script>")`,
	"class-cssClass": `classDiagram\nclass A\ncssClass "A" evil" onload="x`,
	"class-style-ok": `classDiagram\nclass A\nstyle A fill:#f9f,stroke:#333`,
	"class-style-url": `classDiagram\nclass A\nstyle A fill:url(x)`,
	"pie-color-config": `---\nconfig:\n  themeVariables:\n    pie1: "red\\" onload=\\"alert(1)"\n    pieOuterStrokeColor: "url(javascript:alert(1))"\n---\npie\n"a": 1`,
	"xychart-config": `---\nconfig:\n  xyChart:\n    plotColorPalette: "red\\" onload=\\"x, url(javascript:x)"\n---\nxychart-beta\nbar [1,2]`,
};
for (const [name, src] of Object.entries(cases)) {
	const r = renderMermaid(src, undefined, "t");
	if (r.error !== null) { console.log(`${name}: ERROR ${r.error.split("\n")[0]} | ${r.error.split("\n")[1] ?? ""}`); continue; }
	const a = analyze(r.svg, "t");
	const styles = [...r.svg.matchAll(/ (?:style|fill|stroke|color|class)="([^"]*)"/g)].map((m) => m[0]).filter((s) => !/var\(--|^ class="pele/.test(s.trim()) || /url|onload|script|evil|f9f|f00|red/.test(s)).slice(0, 6);
	console.log(`${name}: findings=${JSON.stringify(a.findings.filter(f=>f.kind!=="url-attr"))} attrs=${JSON.stringify(styles)}`);
}
