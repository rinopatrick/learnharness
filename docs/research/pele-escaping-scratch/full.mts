import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
const cases = {
  nodeImg: `flowchart LR\nA["<img src=x onerror=alert(1)>"] --> B`,
  nodeImgText: `flowchart LR\nA["before <img src=x onerror=alert(1)> after <b>bold</b> <script>alert(1)</script> end"]`,
  nodeEntityDecode: `flowchart LR\nA["&lt;img src=x onerror=alert(1)&gt;"]`,
  nodeScriptEnt: `flowchart LR\nA["#quot;><script>alert(1)</script>"]`,
  unquoted: `flowchart LR\nA[<img src=x onerror=alert(1)>]`,
  edge: `flowchart LR\nA -->|"x <img src=x onerror=alert(1)> y"| B`,
  subgraph: `flowchart LR\nsubgraph S1 ["x </text></svg><img src=x onerror=alert(1)> y"]\nA\nend`,
  seqMsg: `sequenceDiagram\nparticipant A as P <img src=x onerror=alert(1)> Q\nA->>B: m "><script>alert(1)</script> n`,
  initTheme: `%%{init: {"themeCSS":"</style><script>alert(1)</script>","themeVariables":{"primaryColor":"red\\"><img src=x onerror=alert(1)>"}}}%%\nflowchart LR\nA-->B`,
  mathImg: `flowchart LR\nA["$$<img src=x onerror=alert(1)>$$"]`,
  mathColor: `flowchart LR\nA["$$\\color{red#quot; onload=#quot;alert(1)}{x}$$"]`,
  mathVerb: `flowchart LR\nA["$$\\verb|<img src=x onerror=alert(1)>|$$"]`,
  mathLt: `flowchart LR\nA["$$a < b > c$$"]`,
};
const which = process.argv.slice(2);
for (const [k, src] of Object.entries(cases)) {
  if (which.length && !which.includes(k)) continue;
  const r = renderMermaid(src);
  if (r.error) { console.log("## " + k + " ERROR " + r.error.split("\n")[0]); continue; }
  const body = r.svg.replace(/^<svg[^>]*>/, "<svg …>").replace(/<path [^>]*\/>/g, "").replace(/<rect [^>]*\/>/g, "");
  console.log("## " + k + "\n" + body.slice(0, 1600));
}
