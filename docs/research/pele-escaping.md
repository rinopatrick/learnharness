# Can model-written diagram text inject live HTML through Pele's SVG? (rinopatrick/learnharness#10)

## Question

Does `pele@1.13.0`, called with the app's `PELE_RENDER_OPTIONS` (`components/mermaid-render.ts:43`, `images: false`, `links: false`, host-fixed font/size, app `math` callback), escape every piece of chart text it writes into the SVG that `components/md-blocks.tsx:186` and `components/session-overlay.tsx:319` insert with `dangerouslySetInnerHTML`?

## Short answer

Yes. No payload produced a live tag, event handler, URL attribute or CSS `url()`. Diagram text reaches the SVG only through Pele's escaper `nt` (escapes `& < > "`, drops XML-invalid characters). HTML-looking tags in labels are turned into style flags or dropped, never emitted. Style directives go through a property allowlist plus a value blocklist. With `links: false`/`images: false`, no `<a>`, `href` or `<image>` is emitted. `%%{init}%%` and front-matter config cannot turn on HTML labels or CSS, because the bundle has no `themeCSS`, `htmlLabels` or `securityLevel` code at all.

Caveats:
1. Pele inserts the `math` callback's HTML into `<foreignObject>` **without filtering**. That path is safe today only because Temml (`trust: false`) escapes its output.
2. `'` is not escaped. This is harmless because every interpolated attribute is double-quoted (static scan found 0 single-quoted interpolations).
3. Three renderers interpolate enum fields into `class` without escaping (latent; see Evidence). Chart text cannot reach these fields.

## Evidence

**Pele source** (`node_modules/pele/dist/pele.js`, minified, cited by line and identifier; version from `package.json`):
- L41 `nt`/`We`: `nt` replaces `[&<>"]` via `{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}` and strips control and lone-surrogate characters. `We(e)=nt(gt(e))` decodes entities first, then escapes. Declared as `esc`/`escText` in `dist/svg/builder.d.ts`.
- L41 label emitter: text spans go out as `<tspan…>${nt(v.text)}</tspan>`, icons as `data-icon="${We(v.icon)}"`, and the body comes from the `icons` resolver (the app passes none, so it is empty).
- L41 `Ow`: `<foreignObject class="pele-math"…><div xmlns=…>${e.html}</div>` inserts the math HTML raw.
- L56 label tag parser: `Cg=/<\/?([a-zA-Z][\w-]*)…>/y`. `iT` maps b/i/code/sub/sup/u to style bits, and `aT` (HTML tag names including script, img, iframe and style) is consumed and not emitted.
- L56 `Mt` style filter: allowed properties are `fill, stroke*, opacity, rx, ry, color, font-*, letter/word-spacing, text-decoration`. Values matching `QR=/url\s*\(|expression\s*\(|javascript:|[<>{};\\]|@import|image-set|\/\*/i` are dropped, and the result is emitted as `style="${nt(…)}"`. `Nt` reduces class names to `[\w-]`. `yg` validates font-family. `ot` escapes `idPrefix` and `accTitle`/`accDescr`.
- L44 URLs: `w_` always blocks `javascript|data|vbscript`. `Io`/`Hm` return `undefined` when `links===false`/`images===false`.
- `README.md:83` and [pele.run/security](https://pele.run/security): "escapes diagram text, filters links and styles". The docs say the app owns icon and math markup and error display. Error display is safe here: `components/mermaid-error.tsx:31` renders `{error}` as React text.

**Runtime** (scratch harness; output parsed as HTML with linkedom; checks for any non-SVG/MathML element, `on*`, `href`/`src`, `javascript:`, CSS `url()`, HTML inside `foreignObject`, and breakout from the holder):
- `renderMermaid` source-level: 13 payloads × 63 templates across 22 diagram families, plus 50 directive, style and math cases, each run in SSR and font mode. Result: 1338 renders, **0 findings** (450 were parse errors, shown as text).
- Model-level: I parsed one sample of each of 37 types, replaced each string field in turn with `<xq1 onxq=1>"'&amp;</xq1><img src=x onerror=alert(1)>` or `javascript:alert(1)`, and rendered with the app options. Result: 1826 renders. The only findings are the 3 enum fields below. No `href` was ever emitted.

| Payload | Output excerpt |
|---|---|
| `A["<img src=x onerror=alert(1)>"]` | `<tspan x="0" y="5.6"> </tspan>` (tag dropped) |
| `A["&lt;img src=x onerror=alert(1)&gt;"]` | `<tspan…>&lt;img src=x</tspan>` |
| `A["A & B &amp; 'a' #quot;q#quot;"]` | `A &amp; B &amp; 'a' &quot;q&quot;` |
| subgraph `["x </text></svg><img…> y"]` | `x &lt;/text&gt;&lt;/svg&gt; y` |
| `accTitle: </title><script>alert(1)</script>` | `<title id="pele-title">&lt;/title&gt;&lt;script&gt;…` |
| `click A "javascript:alert(1)" "<img…>"` | `<title>&lt;img src=x onerror=alert(1)&gt;</title>`, 0 `href`/`<a` |
| `click A call alert()` | no `onclick`, no `<a>` |
| `` A["`<img…> **b**`"] `` | `<tspan> </tspan><tspan font-weight="var(--_w)">b</tspan>` |
| block `style a fill:url(javascript:…),stroke:red" onload="x` | `style="rx:var(--_r);stroke:red&quot; onload=&quot;x;"` (`fill` dropped) |
| flowchart `style`/`classDef`/`linkStyle` containing `url(`, `<`, `"` | parse error, before Pele's style filter is reached |
| `%%{init:{"themeCSS":"</style><script>…","themeVariables":{…}}}%%` | ignored, no `<style>` |
| `sequenceDiagram` `A->>B: "><script>alert(1)</script>` | `m &quot;&gt;alert(1) n` |
| `$$<img src=x onerror=alert(1)>$$` | `<math…><mo>&lt;</mo><mi>i</mi>…` |
| `$$\verb\|<img…>\|$$` / `$$\text{…}$$` | `<mtext…>&lt;img src=x onerror=alert(1)&gt;</mtext>` |
| `$$\href{javascript:…}{x}$$`, `\data`, `\color{red" onload…}` | Temml rejects; literal `$$…$$` text, escaped |

**Latent, unreachable from text:** `pele-c4-${W.kind}` (L68), `pele-em-${…kind}` (L78) and `pele-${w.relationshipType}` (L145) are not escaped. The parsers only produce fixed keywords for these fields (`person`, `external_system_db`, `command`, `association`, …), and `Person<img…>(…)`, `tf 01 <img…> X` and `--<img…>-->` all fail to lex. They are reachable only if a caller passes a hand-built model to `render()`, which the app never does.

## Proposed regression test (append to `tests/light-surfaces.test.tsx`)

This test passes on the current tree (I ran this exact code from a scratch copy with tsx; it has not been through `tsc`). The checker flags HTML inside `foreignObject` and raises no false positive on real `$$x^2$$` output.

```tsx
import { parseHTML } from "linkedom";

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
		assert.ok(liveMarkup(`<svg><text>${E}</text></svg>`).length > 0, "checker sanity");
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
```

## Implications for the decision

- **Pele output sanitizing:** I found no Pele-side need for it. A generic sanitizer such as DOMPurify would also remove the `<foreignObject>` that carries Temml math (Pele's security docs say so), so it would break `$$…$$` labels unless math moved to SVG output.
- **What must stay fixed:** `links: false`, `images: false`, no `icons` resolver, no author-supplied `options`/`options.config`, Temml `trust: false`, and React-text error display. The exact pins `pele 1.13.0`/`temml 0.14.0` mean any upgrade should rerun this test.
- **CSP:** this research does not show a Pele vector that a CSP would be needed to block. A CSP on the Electron window would still be defense-in-depth for the other raw-HTML sinks and future upgrades. That trade-off is a human decision.

## Open questions

1. `MermaidOverlay` figure mode (`session-overlay.tsx:142`) inserts a caller-supplied raw `svg` that does not come from Pele. Where does it come from, and is it sanitized? This was out of scope.
2. linkedom is not a browser parser. Should the test also run in Chromium/Electron (e.g. Playwright) to cover parser differences such as foreign-content breakout?
3. Should the three latent unescaped `class` interpolations be reported upstream (privately, per Pele's policy)?
4. The model-level fuzz covers only fields present in my samples (railroad-beta's default dialect and some optional fields were not exercised). Is that coverage enough?

Reproduction scripts: `%TEMP%\lh-research\scratch\` (`probe.mts`, `modelfuzz.mts`, `reach.mts`, `excerpts.mts`, `escaping.test.tsx`).
