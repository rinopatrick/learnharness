// Model-level fuzz: parse each benign sample with pele, then for every string leaf in the
// parsed model, replace just that field with a canary payload and re-render with the app's
// options. Bypasses grammar limits, so it tests the renderer's escaping of every text field.
import { parse, render } from "file:///c:/Users/patri/learnharness/node_modules/pele/dist/pele.js";
import { PELE_RENDER_OPTIONS } from "file:///c:/Users/patri/learnharness/components/mermaid-render.ts";
import { analyze } from "./analyze.mts";
import { SAMPLES } from "./samples.mts";

const CANARY = `<xq1 onxq=1>"'&amp;</xq1><img src=x onerror=alert(1)>`;
const URLCANARY = `javascript:alert(1)`;
const measurer = { width: (t: string, s: number) => Array.from(t).length * s * 0.55 };
const opts = { ...PELE_RENDER_OPTIONS, measurer, idPrefix: "fz" };

type Path = (string | number | { mapKey: unknown })[];
function stringPaths(root: unknown): Path[] {
	const out: Path[] = [];
	const seen = new Set<unknown>();
	const walk = (v: unknown, p: Path) => {
		if (typeof v === "string") { out.push(p); return; }
		if (!v || typeof v !== "object" || seen.has(v)) return;
		seen.add(v);
		if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, i]));
		else if (v instanceof Map) for (const [k, x] of v) walk(x, [...p, { mapKey: k }]);
		else if (v instanceof Set) return;
		else for (const k of Object.keys(v)) walk((v as any)[k], [...p, k]);
	};
	walk(root, []);
	return out;
}
function setAt(root: any, p: Path, value: string) {
	let o = root;
	for (let i = 0; i < p.length - 1; i++) { const k = p[i]; o = typeof k === "object" ? o.get(k.mapKey) : o[k]; }
	const last = p[p.length - 1];
	if (typeof last === "object") o.set(last.mapKey, value); else o[last] = value;
}
const pstr = (p: Path) => p.map((k) => (typeof k === "object" ? `{${String(k.mapKey)}}` : k)).join(".");

let renders = 0, throws = 0, reflected = 0;
const findings: any[] = [];
const perType: Record<string, { fields: number; rendered: number; reflected: number }> = {};
for (const [name, src] of Object.entries(SAMPLES)) {
	const base = parse(src);
	const paths = stringPaths(base);
	perType[name] = { fields: paths.length, rendered: 0, reflected: 0 };
	for (const p of paths) {
		for (const payload of [CANARY, URLCANARY]) {
			const model = parse(src);
			try { setAt(model, p, payload); } catch { continue; }
			let svg: string;
			try { svg = render(model, opts).svg; } catch { throws++; continue; }
			renders++; perType[name].rendered++;
			if (payload === CANARY && (svg.includes("xq1") || svg.includes("onerror"))) { reflected++; perType[name].reflected++; }
			const a = analyze(svg, "fz");
			const real = a.findings.filter((f) => f.kind !== "url-attr" || /javascript/i.test(f.detail));
			const urls = a.findings.filter((f) => f.kind === "url-attr");
			if (real.length || urls.length) findings.push({ name, path: pstr(p), payload: payload.slice(0, 12), real, urls: urls.slice(0, 3) });
		}
	}
}
console.log(JSON.stringify({ renders, throws, reflectedFieldRenders: reflected, findings: findings.length }, null, 1));
for (const [k, v] of Object.entries(perType)) console.log(`${k}: stringFields=${v.fields} rendered=${v.rendered} canaryReflected(escaped)=${v.reflected}`);
for (const f of findings.slice(0, 40)) console.log(JSON.stringify(f).slice(0, 500));
