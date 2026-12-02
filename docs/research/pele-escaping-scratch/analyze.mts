// Analyzer: parse an SVG string the way innerHTML would (HTML parser via linkedom)
// and report anything that could execute script or load a URL.
import { parseHTML } from "file:///c:/Users/patri/learnharness/node_modules/linkedom/esm/index.js";

const SVG_TAGS = new Set([
	"svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textpath",
	"defs", "marker", "lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "title", "desc",
	"symbol", "filter", "fegaussianblur", "feoffset", "feflood", "fecomposite", "femerge", "femergenode",
	"fedropshadow", "fecolormatrix", "feblend", "femorphology", "switch", "metadata",
]);
const MATHML_TAGS = new Set([
	"math", "mrow", "mi", "mo", "mn", "ms", "mtext", "mspace", "msup", "msub", "msubsup", "mfrac", "msqrt",
	"mroot", "mover", "munder", "munderover", "mtable", "mtr", "mtd", "mstyle", "mpadded", "mphantom",
	"menclose", "semantics", "annotation", "merror", "mlabeledtr", "mmultiscripts", "mprescripts", "none",
]);
// Reviewed but expected: foreignObject (math host), div (inside it).
const REVIEW_TAGS = new Set(["foreignobject", "div"]);
const URL_ATTRS = new Set(["href", "xlink:href", "src", "action", "formaction", "data", "values", "to", "from", "by", "srcdoc", "poster", "background"]);

export type Finding = { kind: string; detail: string };

export function analyze(svg: string, idPrefix?: string): { findings: Finding[]; tags: Set<string>; attrs: Set<string>; badIds: string[] } {
	const findings: Finding[] = [];
	const tags = new Set<string>();
	const attrs = new Set<string>();
	const badIds: string[] = [];
	const { document } = parseHTML(`<!doctype html><html><head></head><body><div id="lh-root">${svg}</div></body></html>`);
	const root = document.getElementById("lh-root");
	if (!root) return { findings: [{ kind: "parse", detail: "no root" }], tags, attrs, badIds };
	// Anything that escaped the root (e.g. </svg></div> breakout) shows up as a body sibling.
	for (const sib of Array.from(document.body.children) as any[]) {
		if (sib !== root) findings.push({ kind: "breakout", detail: `<${sib.tagName.toLowerCase()}> sibling of root` });
	}
	const head = document.head;
	if (head && head.children.length) findings.push({ kind: "breakout-head", detail: head.innerHTML.slice(0, 120) });
	const walk = (el: any, inForeign: boolean) => {
		const tag = String(el.localName ?? el.tagName).toLowerCase();
		tags.add(tag);
		if (tag.startsWith("xq")) findings.push({ kind: "canary-element", detail: `<${tag}>` });
		else if (!SVG_TAGS.has(tag) && !MATHML_TAGS.has(tag) && !REVIEW_TAGS.has(tag)) {
			findings.push({ kind: "unexpected-element", detail: `<${tag}>${inForeign ? " (inside foreignObject)" : ""}` });
		}
		if (tag === "div" && !inForeign) findings.push({ kind: "div-outside-foreignObject", detail: el.outerHTML.slice(0, 120) });
		if (inForeign && !MATHML_TAGS.has(tag) && tag !== "div") findings.push({ kind: "html-in-foreignObject", detail: `<${tag}>` });
		for (const a of Array.from(el.attributes ?? []) as any[]) {
			const name = String(a.name).toLowerCase();
			const value = String(a.value);
			attrs.add(name);
			if (name.startsWith("on")) findings.push({ kind: "event-handler-attr", detail: `<${tag} ${name}="${value}">` });
			if (name.startsWith("xq")) findings.push({ kind: "canary-attr", detail: `<${tag} ${name}="${value}">` });
			if (URL_ATTRS.has(name)) findings.push({ kind: /^\s*(javascript|data|vbscript):/i.test(value.replace(/[\x00-\x20]/g, "")) ? "dangerous-url" : "url-attr", detail: `<${tag} ${name}="${value}">` });
			if (name === "attributename") findings.push({ kind: "animation-attr", detail: `<${tag} attributeName="${value}">` });
			if (name === "style" && /url\s*\(|expression\s*\(|javascript:|@import|behavior|-moz-binding/i.test(value)) {
				findings.push({ kind: "dangerous-style", detail: `<${tag} style="${value}">` });
			}
			if (name === "id" && idPrefix && !value.startsWith(idPrefix)) badIds.push(value);
		}
		const childForeign = inForeign || tag === "foreignobject";
		for (const c of Array.from(el.children ?? []) as any[]) walk(c, childForeign);
	};
	for (const c of Array.from(root.children) as any[]) walk(c, false);
	// Raw-string tripwires (unescaped "<" followed by a dangerous tag name).
	for (const m of svg.matchAll(/<(script|img|iframe|object|embed|style|xq\d|a\b|image|use|animate|set)\b/gi)) {
		findings.push({ kind: "raw-tag", detail: svg.slice(Math.max(0, m.index! - 40), m.index! + 60) });
	}
	return { findings, tags, attrs, badIds };
}
