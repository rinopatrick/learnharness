// Heuristic static scan of pele's bundle: list template-literal interpolations that land in
// SVG text content or attribute values, grouped by the wrapping function.
import { readFileSync } from "node:fs";
const src = readFileSync("c:/Users/patri/learnharness/node_modules/pele/dist/pele.js", "utf8");
const lineOf = (idx) => src.slice(0, idx).split("\n").length;

// Extract balanced ${...} expressions.
const out = [];
for (let i = 0; i < src.length - 1; i++) {
	if (src[i] !== "$" || src[i + 1] !== "{") continue;
	let depth = 0, j = i + 1;
	for (; j < src.length; j++) {
		if (src[j] === "{") depth++;
		else if (src[j] === "}") { depth--; if (depth === 0) break; }
	}
	const expr = src.slice(i + 2, j);
	const before = src.slice(Math.max(0, i - 2), i);
	const after = src[j + 1] ?? "";
	let ctx = null;
	if (before.endsWith('="') ) ctx = "attr";
	else if (before.endsWith(">") && (after === "<" || after === "$")) ctx = "text";
	if (ctx) out.push({ idx: i, line: lineOf(i), ctx, expr, around: src.slice(Math.max(0, i - 50), Math.min(src.length, j + 30)) });
	i = j;
}
const wrap = (e) => {
	const m = /^\s*([A-Za-z_$][\w$]*)\(/.exec(e);
	return m ? m[1] + "(" : /^[A-Za-z_$][\w$.?]*$/.test(e) ? "<bare identifier>" : "<other>";
};
const groups = {};
for (const o of out) {
	const k = `${o.ctx}:${wrap(o.expr)}`;
	(groups[k] ??= []).push(o);
}
const sorted = Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
for (const [k, list] of sorted) console.log(`${k}  x${list.length}`);
const mode = process.argv[2];
if (mode) {
	for (const [k, list] of sorted) {
		if (!k.includes(mode)) continue;
		console.log(`\n### ${k}`);
		for (const o of list) console.log(`L${o.line} ${o.expr.slice(0, 80)}  ::  ${o.around.replace(/\n/g, " ").slice(0, 170)}`);
	}
}
