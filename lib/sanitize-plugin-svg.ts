const MAX_SVG_INPUT_CHARS = 64 * 1024;
const MAX_SVG_DEPTH = 32;
const MAX_SVG_NODES = 1024;

const ALLOWED_ELEMENTS: Readonly<Record<string, string>> = {
	svg: "svg",
	g: "g",
	path: "path",
	circle: "circle",
	ellipse: "ellipse",
	rect: "rect",
	line: "line",
	polyline: "polyline",
	polygon: "polygon",
	defs: "defs",
	clippath: "clipPath",
	mask: "mask",
	lineargradient: "linearGradient",
	radialgradient: "radialGradient",
	stop: "stop",
	title: "title",
	desc: "desc",
};

const DROP_SUBTREE_ELEMENTS = new Set([
	"script",
	"style",
	"foreignobject",
	"iframe",
	"object",
	"embed",
	"audio",
	"video",
	"noscript",
	"template",
]);

const RAW_TEXT_DROP_ELEMENTS = new Set(["script", "style"]);
const TEXT_ALLOWED_ELEMENTS = new Set(["title", "desc"]);
const LOCAL_FRAGMENT_URL_ATTRS = new Set(["fill", "stroke", "clip-path", "mask"]);
const SAFE_DATA_ATTR = /^data-[a-z0-9_-]+$/i;
const SAFE_LOCAL_URL = /^url\(\s*#[A-Za-z_][A-Za-z0-9_:-]*\s*\)$/;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const ALLOWED_ATTRS: Readonly<Record<string, string>> = {
	xmlns: "xmlns",
	viewbox: "viewBox",
	width: "width",
	height: "height",
	x: "x",
	y: "y",
	x1: "x1",
	y1: "y1",
	x2: "x2",
	y2: "y2",
	cx: "cx",
	cy: "cy",
	r: "r",
	rx: "rx",
	ry: "ry",
	d: "d",
	points: "points",
	dx: "dx",
	dy: "dy",
	fx: "fx",
	fy: "fy",
	offset: "offset",
	pathlength: "pathLength",
	preserveaspectratio: "preserveAspectRatio",
	gradientunits: "gradientUnits",
	gradienttransform: "gradientTransform",
	maskunits: "maskUnits",
	maskcontentunits: "maskContentUnits",
	clippathunits: "clipPathUnits",
	transform: "transform",
	fill: "fill",
	"fill-opacity": "fill-opacity",
	fillopacity: "fill-opacity",
	"fill-rule": "fill-rule",
	fillrule: "fill-rule",
	stroke: "stroke",
	"stroke-width": "stroke-width",
	strokewidth: "stroke-width",
	"stroke-linecap": "stroke-linecap",
	strokelinecap: "stroke-linecap",
	"stroke-linejoin": "stroke-linejoin",
	strokelinejoin: "stroke-linejoin",
	"stroke-miterlimit": "stroke-miterlimit",
	strokemiterlimit: "stroke-miterlimit",
	"stroke-dasharray": "stroke-dasharray",
	strokedasharray: "stroke-dasharray",
	"stroke-dashoffset": "stroke-dashoffset",
	strokedashoffset: "stroke-dashoffset",
	"stroke-opacity": "stroke-opacity",
	strokeopacity: "stroke-opacity",
	opacity: "opacity",
	color: "color",
	"stop-color": "stop-color",
	stopcolor: "stop-color",
	"stop-opacity": "stop-opacity",
	stopopacity: "stop-opacity",
	"vector-effect": "vector-effect",
	vectoreffect: "vector-effect",
	"clip-path": "clip-path",
	clippath: "clip-path",
	"clip-rule": "clip-rule",
	cliprule: "clip-rule",
	mask: "mask",
	class: "class",
	id: "id",
	role: "role",
	"aria-hidden": "aria-hidden",
	"aria-label": "aria-label",
	focusable: "focusable",
};

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: "\u00A0",
	colon: ":",
	lpar: "(",
	rpar: ")",
	num: "#",
	newline: "\n",
	tab: "\t",
};

interface RawAttr {
	name: string;
	value: string;
}

type Token =
	| { kind: "open"; name: string; attrs: RawAttr[]; selfClosing: boolean }
	| { kind: "close"; name: string }
	| { kind: "text"; value: string };

interface SvgElementNode {
	kind: "element";
	tag: string;
	attrs: Array<[string, string]>;
	children: SvgChildNode[];
}

interface SvgTextNode {
	kind: "text";
	value: string;
}

type SvgChildNode = SvgElementNode | SvgTextNode;

function decodeEntitiesOnce(input: string): string | null {
	let invalid = false;
	const decoded = input.replace(
		/&(?:#x([0-9a-fA-F]{1,8});?|#([0-9]{1,8});?|([a-zA-Z][a-zA-Z0-9]*);)/g,
		(match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
			if (hex !== undefined || dec !== undefined) {
				const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec!, 10);
				if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
					invalid = true;
					return "";
				}
				return String.fromCodePoint(code);
			}
			const mapped = named ? NAMED_ENTITIES[named.toLowerCase()] : undefined;
			return mapped ?? match;
		},
	);
	return invalid ? null : decoded;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function isWhitespace(ch: string | undefined): boolean {
	return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isTagNameStart(ch: string | undefined): boolean {
	return Boolean(ch && /[A-Za-z]/.test(ch));
}

function isTagNameChar(ch: string | undefined): boolean {
	return Boolean(ch && /[A-Za-z0-9:_-]/.test(ch));
}

function findRawEndTag(raw: string, start: number, tagLower: string): number {
	const needle = `</${tagLower}`;
	const lower = raw.toLowerCase();
	let pos = start;
	while (pos < raw.length) {
		const idx = lower.indexOf(needle, pos);
		if (idx === -1) return -1;
		const after = raw[idx + needle.length];
		if (after === ">" || isWhitespace(after) || after === "/") {
			const closeIdx = raw.indexOf(">", idx + needle.length);
			return closeIdx === -1 ? raw.length : closeIdx + 1;
		}
		pos = idx + needle.length;
	}
	return -1;
}

function tokenizeSvg(raw: string): Token[] | null {
	const tokens: Token[] = [];
	let i = 0;
	const len = raw.length;

	while (i < len) {
		if (raw[i] !== "<") {
			const next = raw.indexOf("<", i);
			const end = next === -1 ? len : next;
			tokens.push({ kind: "text", value: raw.slice(i, end) });
			i = end;
			continue;
		}

		// Comments
		if (raw.startsWith("<!--", i)) {
			const end = raw.indexOf("-->", i + 4);
			if (end === -1) return null;
			i = end + 3;
			continue;
		}

		// CDATA
		if (raw.slice(i, i + 9).toUpperCase() === "<![CDATA[") {
			const end = raw.indexOf("]]>", i + 9);
			if (end === -1) return null;
			i = end + 3;
			continue;
		}

		// DOCTYPE or other <! declarations
		if (raw[i + 1] === "!") {
			let j = i + 2;
			let bracketDepth = 0;
			let quote: string | null = null;
			while (j < len) {
				const ch = raw[j]!;
				if (quote) {
					if (ch === quote) quote = null;
				} else if (ch === '"' || ch === "'") {
					quote = ch;
				} else if (ch === "[") {
					bracketDepth++;
				} else if (ch === "]" && bracketDepth > 0) {
					bracketDepth--;
				} else if (ch === ">" && bracketDepth === 0) {
					break;
				}
				j++;
			}
			if (j >= len) return null;
			i = j + 1;
			continue;
		}

		// Processing instructions (<?xml ... ?>)
		if (raw[i + 1] === "?") {
			const end = raw.indexOf("?>", i + 2);
			if (end === -1) return null;
			i = end + 2;
			continue;
		}

		// Closing tag
		if (raw[i + 1] === "/") {
			let j = i + 2;
			if (!isTagNameStart(raw[j])) {
				const gt = raw.indexOf(">", j);
				if (gt === -1) return null;
				i = gt + 1;
				continue;
			}
			const nameStart = j;
			while (j < len && isTagNameChar(raw[j])) j++;
			const name = raw.slice(nameStart, j);
			while (j < len && raw[j] !== ">") j++;
			if (j >= len) return null;
			tokens.push({ kind: "close", name });
			i = j + 1;
			continue;
		}

		// Opening tag
		if (!isTagNameStart(raw[i + 1])) {
			i++;
			continue;
		}
		let j = i + 1;
		const nameStart = j;
		while (j < len && isTagNameChar(raw[j])) j++;
		const name = raw.slice(nameStart, j);
		const attrs: RawAttr[] = [];
		let selfClosing = false;

		while (j < len) {
			while (j < len && isWhitespace(raw[j])) j++;
			if (j >= len) return null;
			if (raw[j] === "/" && raw[j + 1] === ">") {
				selfClosing = true;
				j += 2;
				break;
			}
			if (raw[j] === ">") {
				j++;
				break;
			}
			if (raw[j] === "/") {
				j++;
				continue;
			}

			const attrStart = j;
			while (
				j < len &&
				!isWhitespace(raw[j]) &&
				raw[j] !== "=" &&
				raw[j] !== ">" &&
				raw[j] !== "/" &&
				raw[j] !== '"' &&
				raw[j] !== "'" &&
				raw[j] !== "<"
			) {
				j++;
			}
			const attrName = raw.slice(attrStart, j);
			if (!attrName) {
				j++;
				continue;
			}
			while (j < len && isWhitespace(raw[j])) j++;
			let attrValue = "";
			if (raw[j] === "=") {
				j++;
				while (j < len && isWhitespace(raw[j])) j++;
				if (j >= len) return null;
				const quote = raw[j];
				if (quote === '"' || quote === "'") {
					j++;
					const valStart = j;
					const closeQuote = raw.indexOf(quote, j);
					if (closeQuote === -1) return null;
					attrValue = raw.slice(valStart, closeQuote);
					j = closeQuote + 1;
				} else {
					const valStart = j;
					while (j < len && !isWhitespace(raw[j]) && raw[j] !== ">") {
						if (raw[j] === "/" && raw[j + 1] === ">") break;
						j++;
					}
					attrValue = raw.slice(valStart, j);
				}
			}
			attrs.push({ name: attrName, value: attrValue });
		}

		tokens.push({ kind: "open", name, attrs, selfClosing });
		i = j;

		// HTML raw-text elements (<script>, <style>) swallow content until matching close tag.
		const lowerName = name.toLowerCase();
		if (!selfClosing && RAW_TEXT_DROP_ELEMENTS.has(lowerName)) {
			const afterEnd = findRawEndTag(raw, i, lowerName);
			if (afterEnd === -1) return null;
			tokens.push({ kind: "close", name });
			i = afterEnd;
		}
	}

	return tokens;
}

function sanitizeAttribute(tag: string, rawName: string, rawValue: string): [string, string] | null {
	const lower = rawName.toLowerCase();
	if (
		lower.startsWith("on") ||
		lower === "style" ||
		lower === "href" ||
		lower === "xlink:href" ||
		lower === "src" ||
		lower === "formaction" ||
		lower === "action"
	) {
		return null;
	}

	let canonical: string | undefined = ALLOWED_ATTRS[lower];
	if (!canonical && SAFE_DATA_ATTR.test(lower)) canonical = lower;
	if (!canonical) return null;

	const decoded = decodeEntitiesOnce(rawValue);
	if (decoded === null) return null;
	if (CONTROL_CHARS.test(decoded) || decoded.includes("<") || decoded.includes(">")) return null;

	if (canonical === "xmlns") {
		if (tag !== "svg" || decoded.trim() !== "http://www.w3.org/2000/svg") return null;
		return ["xmlns", "http://www.w3.org/2000/svg"];
	}

	const compact = decoded.replace(/[\s\u0000-\u001F\u007F]+/g, "").toLowerCase();
	if (
		compact.includes("javascript:") ||
		compact.includes("vbscript:") ||
		compact.includes("data:") ||
		compact.includes("expression(")
	) {
		return null;
	}

	if (compact.includes("url(") || /url\s*\(/i.test(decoded)) {
		if (!LOCAL_FRAGMENT_URL_ATTRS.has(canonical) || !SAFE_LOCAL_URL.test(decoded.trim())) {
			return null;
		}
	}

	return [canonical, decoded];
}

function serializeSvg(node: SvgElementNode): string {
	const attrText = node.attrs.map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join("");
	const childrenText = node.children
		.map((child) => (child.kind === "text" ? escapeXml(child.value) : serializeSvg(child)))
		.join("");
	return `<${node.tag}${attrText}>${childrenText}</${node.tag}>`;
}

/**
 * Strictly sanitize plugin-supplied SVG icon strings using an explicit AST
 * allowlist (no DOM/external parser dependencies). Returns a clean `<svg>...</svg>`
 * string, or `null` if no valid `<svg>` root can be produced.
 */
export function sanitizePluginSvg(raw: string): string | null {
	if (typeof raw !== "string" || raw.length > MAX_SVG_INPUT_CHARS) return null;
	if (!raw.trim()) return null;

	const tokens = tokenizeSvg(raw);
	if (!tokens) return null;

	let root: SvgElementNode | null = null;
	const stack: Array<{ node: SvgElementNode | null; rawTag: string }> = [];
	const dropSubtreeStack: string[] = [];
	let nodeCount = 0;

	for (const token of tokens) {
		if (token.kind === "text") {
			if (dropSubtreeStack.length > 0 || !root || stack.length === 0) continue;
			const current = stack[stack.length - 1]!;
			if (current.node && TEXT_ALLOWED_ELEMENTS.has(current.node.tag)) {
				const decoded = decodeEntitiesOnce(token.value);
				if (decoded !== null) {
					const cleaned = decoded.replace(CONTROL_CHARS, "");
					if (cleaned) current.node.children.push({ kind: "text", value: cleaned });
				}
			}
			continue;
		}

		const lower = token.name.toLowerCase();

		if (token.kind === "close") {
			if (dropSubtreeStack.length > 0) {
				const idx = dropSubtreeStack.lastIndexOf(lower);
				if (idx !== -1) dropSubtreeStack.length = idx;
				continue;
			}
			if (stack.length === 0) continue;
			// Close matching open tag on the stack (handles omitted closing tags inside <svg>).
			for (let idx = stack.length - 1; idx >= 0; idx--) {
				if (stack[idx]!.rawTag === lower) {
					stack.length = idx;
					break;
				}
			}
			if (root && stack.length === 0) break;
			continue;
		}

		// Opening tag
		if (dropSubtreeStack.length > 0) {
			if (!token.selfClosing && DROP_SUBTREE_ELEMENTS.has(lower)) {
				dropSubtreeStack.push(lower);
			}
			continue;
		}

		if (DROP_SUBTREE_ELEMENTS.has(lower)) {
			if (!token.selfClosing) dropSubtreeStack.push(lower);
			continue;
		}

		const canonicalTag = ALLOWED_ELEMENTS[lower];
		if (!root) {
			if (canonicalTag !== "svg") continue;
		}

		if (!canonicalTag) {
			if (!token.selfClosing) {
				if (stack.length >= MAX_SVG_DEPTH) return null;
				stack.push({ node: null, rawTag: lower });
			}
			continue;
		}

		// Nested <svg> inside <svg> is excluded by skipping non-root <svg> elements unless needed;
		// drop nested <svg> tags without breaking the outer SVG.
		if (root && canonicalTag === "svg") {
			if (!token.selfClosing) {
				if (stack.length >= MAX_SVG_DEPTH) return null;
				stack.push({ node: null, rawTag: lower });
			}
			continue;
		}

		nodeCount++;
		if (nodeCount > MAX_SVG_NODES || stack.length >= MAX_SVG_DEPTH) return null;

		const seenAttrs = new Set<string>();
		const safeAttrs: Array<[string, string]> = [];
		for (const attr of token.attrs) {
			const clean = sanitizeAttribute(canonicalTag, attr.name, attr.value);
			if (!clean || seenAttrs.has(clean[0])) continue;
			seenAttrs.add(clean[0]);
			safeAttrs.push(clean);
		}

		const element: SvgElementNode = { kind: "element", tag: canonicalTag, attrs: safeAttrs, children: [] };

		if (!root) {
			root = element;
			if (token.selfClosing) break;
			stack.push({ node: element, rawTag: lower });
			continue;
		}

		// Attach to nearest allowed ancestor on the stack.
		for (let idx = stack.length - 1; idx >= 0; idx--) {
			const parent = stack[idx]!.node;
			if (parent) {
				parent.children.push(element);
				break;
			}
		}

		if (!token.selfClosing) {
			stack.push({ node: element, rawTag: lower });
		}
	}

	if (!root || stack.length > 0 || dropSubtreeStack.length > 0) return null;
	return serializeSvg(root);
}
