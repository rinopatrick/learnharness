import { renderMermaid } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
const V: Record<string, string[]> = {
	railroad: [`railroad-beta\nrule = "a" "b" ;`, `railroad-beta\nrule: "a" "b"`, `railroad-beta\nrule ::= "a" | "b"`, `railroad-beta\nrule = "a" | "b" ;`, `railroad-beta\n"title"\nrule = "a" ;`],
	railroadAbnf: [`railroad-abnf-beta\nrule = "a" / "b" ;`, `railroad-abnf-beta\nrule = "a" / "b"\n;`],
	railroadPeg: [`railroad-peg-beta\nrule <- "a" / "b" ;`],
	agentflow: [`agentflow-beta\nA[Start] --> B[Do]`, `agentflow-beta\nA --> B`, `agentflow-beta\nagent A[Start]\nA --> B`],
	swimlane: [`swimlane-beta\nA[Step] --> B[Other]`, `swimlane-beta LR\nsubgraph L1 [Lane one]\nA[Step]\nend\nsubgraph L2\nB\nend\nA --> B`, `swimlane-beta\nlane L1\nA --> B`],
	cynefin: [`cynefin-beta\nclear\n  Clear item`, `cynefin-beta\nclear "Clear item"`, `cynefin-beta\nclear {\n  Clear item\n}`, `cynefin-beta\nclear: "Clear item"`, `cynefin-beta\ntitle C\nclear\n  "Clear item"`, `cynefin-beta\n  clear\n    Clear item\n  complex\n    Cx`],
	eventmodeling: [`eventmodeling\ntf 01 cmd DoThing\ntf 02 evt ThingDone`, `eventmodeling\nframe F1\ncommand Do`, `eventmodeling\ncommand DoThing\nevent ThingDone`, `eventmodeling\ntf 01 ui Screen\ntf 02 cmd Do ->> tf 01\ntf 03 evt Done`],
	usecase: [`usecase-beta\nactor User\nusecase Login\nUser -> Login`, `usecase-beta\nactor User\nUser --> (Login)`, `usecase-beta\nactor User\nUser -- Login`, `usecase-beta\nactor User\nusecase "Log in" as L\nUser --> L`, `usecase-beta\nUser --> Login`],
};
for (const [k, list] of Object.entries(V)) for (const src of list) {
	const r = renderMermaid(src);
	console.log(r.error === null ? `OK   ${k}: ${JSON.stringify(src)}` : `FAIL ${k}: ${JSON.stringify(src)} :: ${r.error.replace(/\n/g, " | ").slice(0, 220)}`);
}
