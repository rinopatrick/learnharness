import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
for (const src of [`railroad-beta\nrule = "a" ;`, `railroad-beta\nrule = a b ;`, `railroad-beta\nrule = 'a' ;`, `railroad-beta\nrule = "a" | b ;`, `railroad-beta\nrule = ( "a" ) ;`]) {
  const r = renderMermaid(src); console.log(r.error === null ? "OK " + JSON.stringify(src) : "FAIL " + JSON.stringify(src) + " :: " + r.error.replace(/\n/g, " | ").slice(0, 160));
}
