import { renderMermaid, PELE_RENDER_OPTIONS } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
import { analyze } from "./analyze.mts";
import { writeFileSync } from "node:fs";

const INJ: Record<string, string> = {
	img: `<img src=x onerror=alert(1)>`,
	script: `"><script>alert(1)</script>`,
	sq: `' onmouseover='alert(1)' x='`,
	canary: `<xq1 onxq=1>z</xq1>`,
	closesvg: `</text></svg><img src=x onerror=alert(1)>`,
	ent: `&lt;img src=x onerror=alert(1)&gt;`,
	nument: `&#60;img src=x onerror=alert(1)&#62;`,
	ment: `#60;img src=x onerror=alert(1)#62;`,
	quotent: `#quot;><img src=x onerror=alert(1)>`,
	amp: `A & B && C &amp; 'a'`,
	cdata: `]]><img src=x onerror=alert(1)><![CDATA[`,
	comment: `--><img src=x onerror=alert(1)><!--`,
	jsurl: `javascript:alert(1)`,
};

// Templates: P = payload.
const T: Record<string, (P: string) => string> = {
	"flow.node.quoted": (P) => `flowchart LR\nA["${P}"] --> B`,
	"flow.node.unquoted": (P) => `flowchart LR\nA[${P}] --> B`,
	"flow.node.round+diamond": (P) => `flowchart LR\nA("${P}") --> B{"${P}"}`,
	"flow.node.shapes": (P) => `flowchart LR\nA(["${P}"]) --> B[["${P}"]] --> C[("${P}")] --> D(("${P}")) --> E>"${P}"] --> F{{"${P}"}} --> G[/"${P}"/]`,
	"flow.edge.pipe": (P) => `flowchart LR\nA -->|"${P}"| B`,
	"flow.edge.pipe.unquoted": (P) => `flowchart LR\nA -->|${P}| B`,
	"flow.edge.inline": (P) => `flowchart LR\nA -- "${P}" --> B`,
	"flow.subgraph": (P) => `flowchart LR\nsubgraph S1 ["${P}"]\nA\nend`,
	"flow.subgraph.bare": (P) => `flowchart LR\nsubgraph ${P}\nA\nend`,
	"flow.markdown": (P) => "flowchart LR\nA[\"`" + P + " **bold** _it_`\"] --> B",
	"flow.atshape": (P) => `flowchart LR\nA@{ shape: rect, label: "${P}" }`,
	"flow.atimg": (P) => `flowchart LR\nA@{ img: "javascript:alert(1)", label: "${P}", pos: "t", h: 60, constraint: "on" }`,
	"flow.aticon": (P) => `flowchart LR\nA@{ icon: "fa:${P}", form: "square", label: "x" }`,
	"flow.faicon": (P) => `flowchart LR\nA["fa:fa-${P} text"]`,
	"flow.click.tooltip": (P) => `flowchart LR\nA["x"]\nclick A "javascript:alert(1)" "${P}"`,
	"flow.click.href": (P) => `flowchart LR\nA["x"]\nclick A href "javascript:alert(1)" "${P}" _blank`,
	"flow.click.https": (P) => `flowchart LR\nA["x"]\nclick A "https://example.com/${P}" "${P}"`,
	"flow.click.call": (P) => `flowchart LR\nA["x"]\nclick A call alert("${P}")`,
	"flow.click.callback": (P) => `flowchart LR\nA["x"]\nclick A callback "${P}"`,
	"flow.frontmatter.title": (P) => `---\ntitle: ${P}\n---\nflowchart LR\nA-->B`,
	"flow.acc": (P) => `flowchart LR\naccTitle: ${P}\naccDescr: ${P}\nA-->B`,
	"flow.accblock": (P) => `flowchart LR\naccDescr {\n${P}\n}\nA-->B`,
	"flow.br": (P) => `flowchart LR\nA["line1<br/>${P}<br>line3"]`,
	"flow.math.mixed": (P) => `flowchart LR\nA["$$x$$ ${P} $$y$$"]`,
	"flow.math.raw": (P) => `flowchart LR\nA["$$${P}$$"]`,
	"flow.math.text": (P) => `flowchart LR\nA["$$\\text{${P}}$$"]`,
	"seq.participant": (P) => `sequenceDiagram\nparticipant A as ${P}\nA->>B: ${P}\nNote over A,B: ${P}`,
	"seq.actor": (P) => `sequenceDiagram\nactor A as ${P}\nA-->>A: ${P}\nNote right of A: ${P}`,
	"seq.box": (P) => `sequenceDiagram\nbox rgb(1,2,3) ${P}\nparticipant A\nend\nA->>A: hi`,
	"seq.blocks": (P) => `sequenceDiagram\nalt ${P}\nA->>B: x\nelse ${P}\nA->>B: y\nend\nloop ${P}\nA->>B: z\nend\ncritical ${P}\nA->>B: z\noption ${P}\nA->>B: z\nend\npar ${P}\nA->>B: q\nand ${P}\nA->>B: r\nend\nbreak ${P}\nA->>B: s\nend\nopt ${P}\nA->>B: t\nend\nrect rgb(0,0,0)\nA->>B: q\nend`,
	"seq.links": (P) => `sequenceDiagram\nparticipant A\nlink A: ${P} @ javascript:alert(1)\nlinks A: {"${P}": "javascript:alert(1)"}\nA->>A: x`,
	"seq.title": (P) => `sequenceDiagram\nautonumber\ntitle ${P}\nA->>B: ${P}<br/>line2`,
	"seq.newsyntax": (P) => `sequenceDiagram\nparticipant A@{ "type": "database", "alias": "${P}" }\nA->>A: x`,
	"seq.math": (P) => `sequenceDiagram\nA->>B: $$${P}$$`,
	"class.basic": (P) => `classDiagram\nclass A["${P}"]\nA : +${P} method(${P}) ${P}\nA <|-- B : ${P}\nnote for A "${P}"\nnote "${P}"`,
	"class.body": (P) => `classDiagram\nclass A {\n<<${P}>>\n+String ${P}\n+m(${P}) ${P}\n}`,
	"class.generic": (P) => `classDiagram\nclass A~${P}~`,
	"class.links": (P) => `classDiagram\nclass A\nclick A href "javascript:alert(1)" "${P}"\nlink A "javascript:alert(1)" "${P}"\ncallback A "alert" "${P}"`,
	"class.labels": (P) => `classDiagram\nA "${P}" --> "${P}" B : ${P}`,
	"state.basic": (P) => `stateDiagram-v2\nstate "${P}" as A\nA --> B : ${P}\nnote right of A : ${P}\nstate B {\nC\n}\nA : ${P}`,
	"state.note": (P) => `stateDiagram-v2\nA --> B\nnote left of A\n${P}\nend note`,
	"state.v1": (P) => `stateDiagram\n[*] --> A : ${P}\nA --> [*]`,
	"er.basic": (P) => `erDiagram\n"${P}" ||--o{ B : "${P}"\nB {\nstring x "${P}"\n}`,
	"er.alias": (P) => `erDiagram\nA["${P}"] ||--|| B : x`,
	"gantt": (P) => `gantt\ntitle ${P}\ndateFormat YYYY-MM-DD\nsection ${P}\n${P} :a1, 2024-01-01, 3d\nclick a1 href "javascript:alert(1)"\nclick a1 call alert("${P}")`,
	"pie": (P) => `pie title ${P}\n"${P}" : 10\n"b" : 20`,
	"journey": (P) => `journey\ntitle ${P}\nsection ${P}\n${P}: 5: ${P}, Me`,
	"gitGraph": (P) => `gitGraph\ncommit id: "${P}" tag: "${P}"\nbranch dev\ncommit id: "x"\ncheckout main\nmerge dev tag: "${P}"`,
	"mindmap": (P) => `mindmap\nroot((${P}))\n  ${P}\n  id1["${P}"]\n  id2["${"`"}${P}${"`"}"]`,
	"timeline": (P) => `timeline\ntitle ${P}\nsection ${P}\n${P} : ${P} : ${P}`,
	"quadrant": (P) => `quadrantChart\ntitle ${P}\nx-axis ${P} --> ${P}\ny-axis ${P} --> ${P}\nquadrant-1 ${P}\nquadrant-2 ${P}\n${P}: [0.3, 0.6]`,
	"quadrant.quoted": (P) => `quadrantChart\ntitle "${P}"\nx-axis "${P}" --> "${P}"\n"${P}": [0.3, 0.6]`,
	"xychart": (P) => `xychart-beta\ntitle "${P}"\nx-axis ["${P}", "b"]\ny-axis "${P}" 0 --> 10\nbar [1, 2]\nline [1, 2]`,
	"sankey": (P) => `sankey-beta\n"${P}",B,10\nB,"${P}",5`,
	"requirement": (P) => `requirementDiagram\nrequirement "${P}" {\nid: "${P}"\ntext: "${P}"\nrisk: high\nverifymethod: test\n}\nelement E {\ntype: "${P}"\ndocref: "${P}"\n}\nE - satisfies -> "${P}"`,
	"c4": (P) => `C4Context\ntitle ${P}\nPerson(a, "${P}", "${P}", $link="javascript:alert(1)")\nSystem(b, "${P}", "${P}", $sprite="${P}", $tags="${P}")\nRel(a, b, "${P}", "${P}")\nUpdateElementStyle(a, $bgColor="red;background:url(javascript:alert(1))", $fontColor="${P}")`,
	"block": (P) => `block-beta\ncolumns 2\na["${P}"] b("${P}")\na --> b\na -- "${P}" --> b`,
	"packet": (P) => `packet-beta\ntitle ${P}\n0-15: "${P}"\n16-31: "${P}"`,
	"kanban": (P) => `kanban\nTodo[${P}]\n  t1[${P}]@{ ticket: "${P}", assigned: "${P}", priority: 'High' }`,
	"kanban.url": (P) => `---\nconfig:\n  kanban:\n    ticketBaseUrl: 'javascript:alert(1)#TICKET#'\n---\nkanban\nTodo[x]\n  t1[${P}]@{ ticket: "${P}" }`,
	"architecture": (P) => `architecture-beta\ngroup g(cloud)[${P}]\nservice s(database)[${P}] in g\nservice t(server)[x]\ns:R --> L:t`,
	"architecture.icon": (P) => `architecture-beta\nservice s(${P})[x]`,
	"radar": (P) => `radar-beta\ntitle ${P}\naxis a["${P}"], b["${P}"], c["${P}"]\ncurve x["${P}"]{1,2,3}`,
	"treemap": (P) => `treemap-beta\n"${P}"\n    "${P}": 10\n    "b": 5`,
	"info": (_P) => `info`,
};

// Fixed directive/style payloads (not parameterized).
const FIXED: Record<string, string> = {
	"style.url": `flowchart LR\nA-->B\nstyle A fill:red;background:url(javascript:alert(1))`,
	"style.url2": `flowchart LR\nA-->B\nstyle A fill:url(javascript:alert(1)),stroke:#000`,
	"style.closestyle": `flowchart LR\nA-->B\nstyle A fill:#f00,color:red</style><script>alert(1)</script>`,
	"style.quote": `flowchart LR\nA-->B\nstyle A fill:#f00" onload="alert(1)`,
	"style.sq": `flowchart LR\nA-->B\nstyle A fill:#f00' onload='alert(1)`,
	"style.expression": `flowchart LR\nA-->B\nstyle A fill:expression(alert(1)),color:red`,
	"style.backslash": `flowchart LR\nA-->B\nstyle A fill:red\\3b background:url(x)`,
	"style.fontfamily": `flowchart LR\nA-->B\nstyle A font-family:x" onload="alert(1),color:red`,
	"style.unknownprop": `flowchart LR\nA-->B\nstyle A behavior:url(x.htc),-moz-binding:url(x),background-image:url(x),mask:url(#m),filter:url(x)`,
	"classDef.url": `flowchart LR\nA-->B\nclassDef evil fill:url(javascript:alert(1)),stroke:#000\nclass A evil`,
	"classDef.quote": `flowchart LR\nA-->B\nclassDef evil fill:#f00" onload="alert(1)\nclass A evil`,
	"classDef.name": `flowchart LR\nA-->B\nclassDef x fill:red\nA:::x\nclass B x" onload="alert(1)`,
	"classDef.triple": `flowchart LR\nA:::evil-->B\nclassDef evil stroke:red,font-family:'x</text><img src=x onerror=1>'`,
	"linkStyle.quote": `flowchart LR\nA-->B\nlinkStyle 0 stroke:red" onload="alert(1)`,
	"linkStyle.url": `flowchart LR\nA-->B\nlinkStyle 0 stroke:url(javascript:alert(1)),color:red`,
	"linkStyle.default": `flowchart LR\nA-->B\nlinkStyle default stroke:red;x:url(javascript:alert(1))`,
	"state.classDef": `stateDiagram-v2\nclassDef evil fill:url(javascript:alert(1)),color:red" onload="x\nA:::evil\nA --> B\nstyle B fill:red;background:url(javascript:alert(1))`,
	"class.style": `classDiagram\nclass A\nstyle A fill:url(javascript:alert(1)),stroke:red" onload="x\nclassDef evil fill:red;behavior:url(x)\nclass A:::evil`,
	"block.style": `block-beta\na b\nstyle a fill:url(javascript:alert(1)),stroke:red" onload="x\nclassDef evil fill:red" onload="x\nclass b evil`,
	"seq.rect": `sequenceDiagram\nrect rgb(0,0,0" onload="alert(1))\nA->>B: x\nend`,
	"seq.rect2": `sequenceDiagram\nrect red;background:url(javascript:alert(1))\nA->>B: x\nend`,
	"seq.box.color": `sequenceDiagram\nbox red" onload="alert(1) Title\nparticipant A\nend\nA->>A: x`,
	"c4.style": `C4Context\nPerson(a, "x")\nUpdateElementStyle(a, $bgColor="red\\" onload=\\"alert(1)", $fontColor="url(javascript:alert(1))", $borderColor="</style><script>alert(1)</script>")\nUpdateRelStyle(a, a, $textColor="red\\" onload=\\"x", $lineColor="url(javascript:x)")`,
	"init.theme": `%%{init: {"theme":"base","themeVariables":{"primaryColor":"red\\"><script>alert(1)</script>","fontFamily":"x\\"><img src=x onerror=alert(1)>"},"themeCSS":"</style><script>alert(1)</script>","fontFamily":"x\\"><img src=x onerror=alert(1)>"}}%%\nflowchart LR\nA-->B`,
	"init.loose": `%%{init: {"securityLevel":"loose","flowchart":{"htmlLabels":true}}}%%\nflowchart LR\nA["<img src=x onerror=alert(1)>"]\nclick A call alert(1)`,
	"init.htmlLabels": `%%{init: {"htmlLabels": true, "markdownAutoWrap": false}}%%\nflowchart LR\nA["<b>x</b><img src=x onerror=alert(1)>"]`,
	"frontmatter.config": `---\ntitle: "x<img src=x onerror=alert(1)>"\nconfig:\n  fontFamily: "x\\"><img src=x onerror=alert(1)>"\n  themeCSS: "</style><img src=x onerror=alert(1)>"\n  themeVariables:\n    primaryColor: "red\\" onload=\\"alert(1)"\n  flowchart:\n    htmlLabels: true\n---\nflowchart LR\nA-->B`,
	"frontmatter.look": `---\nconfig:\n  look: "x\\" onload=\\"alert(1)"\n  layout: "elk\\" onload=\\"x"\n  theme: "x\\" onload=\\"x"\n---\nflowchart LR\nA-->B`,
	"directive.wrap": `%%{wrap}%%\nsequenceDiagram\nA->>B: <img src=x onerror=alert(1)>`,
	"math.img": `flowchart LR\nA["$$<img src=x onerror=alert(1)>$$"]`,
	"math.href": `flowchart LR\nA["$$\\href{javascript:alert(1)}{x}$$"]`,
	"math.url": `flowchart LR\nA["$$\\url{javascript:alert(1)}$$"]`,
	"math.color.quote": `flowchart LR\nA["$$\\color{red#quot; onload=#quot;alert(1)}{x}$$"]`,
	"math.color.css": `flowchart LR\nA["$$\\textcolor{red;background:url(javascript:alert(1))}{x}$$"]`,
	"math.colorbox": `flowchart LR\nA["$$\\colorbox{red;background:url(javascript:alert(1))}{x}$$"]`,
	"math.class": `flowchart LR\nA["$$\\class{x}{y}$$"]`,
	"math.id": `flowchart LR\nA["$$\\id{x}{y}$$"]`,
	"math.data": `flowchart LR\nA["$$\\data{onclick=alert(1)}{y}$$"]`,
	"math.text.img": `flowchart LR\nA["$$\\text{<img src=x onerror=alert(1)>}$$"]`,
	"math.mathrm": `flowchart LR\nA["$$\\mathrm{</math><img src=x onerror=alert(1)>}$$"]`,
	"math.verb": `flowchart LR\nA["$$\\verb|<img src=x onerror=alert(1)>|$$"]`,
	"math.operatorname": `flowchart LR\nA["$$\\operatorname{<script>alert(1)</script>}$$"]`,
	"math.char": `flowchart LR\nA["$$\\char\`<$$"]`,
	"math.unclosed": `flowchart LR\nA["$$</div></foreignObject><img src=x onerror=alert(1)>$$"]`,
	"math.entities": `flowchart LR\nA["$$&lt;img src=x onerror=alert(1)&gt;$$"]`,
	"math.edge": `flowchart LR\nA -->|"$$<img src=x onerror=alert(1)>$$"| B`,
	"math.subgraph": `flowchart LR\nsubgraph S ["$$\\text{<img src=x onerror=alert(1)>}$$"]\nA\nend`,
	"math.includegraphics": `flowchart LR\nA["$$\\includegraphics{javascript:alert(1)}$$"]`,
	"math.style": `flowchart LR\nA["$$\\style{background:url(javascript:alert(1))}{x}$$"]`,
};

const PREFIX = "md-_r1_";
const results: any[] = [];
let ok = 0, err = 0;
const allTags = new Set<string>();
const allAttrs = new Set<string>();
const flagged: any[] = [];

function run(name: string, src: string) {
	for (const [mode, ff] of [["ssr", undefined], ["font", "Inter, sans-serif"]] as const) {
		const r = renderMermaid(src, ff, ":r1:");
		if (r.error !== null) {
			err++;
			results.push({ name, mode, error: r.error.split("\n")[0] });
			continue;
		}
		ok++;
		const a = analyze(r.svg, PREFIX);
		a.tags.forEach((t) => allTags.add(t));
		a.attrs.forEach((t) => allAttrs.add(t));
		const real = a.findings.filter((f) => f.kind !== "url-attr");
		results.push({ name, mode, ok: true, findings: a.findings, badIds: a.badIds.slice(0, 5), len: r.svg.length });
		if (real.length || a.badIds.length) flagged.push({ name, mode, findings: real, badIds: a.badIds.slice(0, 5) });
	}
}

for (const [tname, tf] of Object.entries(T)) for (const [iname, inj] of Object.entries(INJ)) run(`${tname}|${iname}`, tf(inj));
for (const [fname, src] of Object.entries(FIXED)) run(fname, src);

// Per-template coverage: which templates rendered at least once.
const cov: Record<string, { ok: number; err: number }> = {};
for (const r of results) {
	const t = r.name.split("|")[0];
	cov[t] ??= { ok: 0, err: 0 };
	r.ok ? cov[t].ok++ : cov[t].err++;
}
writeFileSync(new URL("./probe-results.json", import.meta.url), JSON.stringify({ ok, err, cov, flagged, results, tags: [...allTags].sort(), attrs: [...allAttrs].sort() }, null, 1));
console.log(JSON.stringify({ ok, err, flaggedCount: flagged.length, tags: [...allTags].sort(), attrs: [...allAttrs].sort() }, null, 1));
console.log("COVERAGE (template: ok/err)");
for (const [t, c] of Object.entries(cov)) console.log(`${t}: ${c.ok}/${c.err}`);
console.log("FLAGGED:");
for (const f of flagged) console.log(JSON.stringify(f).slice(0, 600));
console.log("OPTIONS", JSON.stringify(PELE_RENDER_OPTIONS));
