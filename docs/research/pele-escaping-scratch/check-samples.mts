import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
import { SAMPLES } from "./samples.mts";
const only = process.argv.slice(2);
for (const [k, src] of Object.entries(SAMPLES)) {
	if (only.length && !only.includes(k)) continue;
	const r = renderMermaid(src);
	console.log(r.error === null ? `OK   ${k} (${r.svg.length})` : `FAIL ${k}: ${r.error.replace(/\n/g, " | ").slice(0, 300)}`);
}
