// Can diagram source control the enum fields that pele interpolates without escaping?
import { parse } from "file:///c:/Users/patri/learnharness/node_modules/pele/dist/pele.js";
import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
const tryParse = (src: string, pick: (m: any) => unknown) => {
	try { return JSON.stringify(pick(parse(src))); } catch (e: any) { return "PARSE-ERROR " + String(e.message).split("\n")[0]; }
};
const c4Macros = ["Person", "Person_Ext", "System", "System_Ext", "SystemDb", "SystemDb_Ext", "SystemQueue", "SystemQueue_Ext", "Container", "Container_Ext", "ContainerDb", "ContainerDb_Ext", "ContainerQueue", "ContainerQueue_Ext", "Component", "Component_Ext", "ComponentDb", "ComponentDb_Ext", "ComponentQueue", "ComponentQueue_Ext", "Foo", "person", "Person<img>", "Person_Ext_X", "System_Boundary"];
const kinds = new Set<string>();
for (const m of c4Macros) {
	const r = tryParse(`C4Context\n${m}(a, "x")`, (md) => md.shapes?.map((s: any) => s.kind));
	console.log(`C4 ${m}: ${r}`);
	if (!r.startsWith("PARSE")) for (const k of JSON.parse(r) ?? []) kinds.add(k);
}
console.log("C4 kinds seen:", [...kinds].join(","));
for (const t of ["cmd", "evt", "rmo", "ui", "pcr", "xyz", "cmd<img>", "CMD", "cmd-x", "Cmd"]) {
	console.log(`EM ${t}: ${tryParse(`eventmodeling\ntf 01 ${t} DoThing`, (md) => md.boxes?.map((b: any) => b.kind))}`);
}
for (const arrow of ["-->", "--", "-.->", "<--", "--o", "--x", "o--", "x--", "..>", "--|>", "-->>", "<|--", "-[x]->", "-->x<img>"]) {
	console.log(`UC ${arrow}: ${tryParse(`usecase-beta\nUser ${arrow} Login`, (md) => md.relationships?.map((r: any) => r.type + "|" + r.relationshipType))}`);
}
// And through the app's real entry point: do any of these sources put an unescaped "<" into a class attribute?
for (const src of [`C4Context\nPerson<img src=x onerror=alert(1)>(a, "x")`, `eventmodeling\ntf 01 <img src=x onerror=alert(1)> DoThing`, `usecase-beta\nUser --<img src=x onerror=alert(1)>--> Login`]) {
	const r = renderMermaid(src);
	console.log(`APP ${JSON.stringify(src)} -> ${r.error === null ? (/class="[^"]*</.test(r.svg) ? "UNESCAPED" : "rendered, no '<' in class") : "error: " + r.error.split("\n")[0]}`);
}
