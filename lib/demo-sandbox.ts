/**
 * Shared standalone demo sandbox contract: bridge script, curated CDN allowlist,
 * sandbox CSP, route path builder, and headless URL/resource filter.
 */

export const DEMO_CDN_ORIGINS = [
	"https://cdn.jsdelivr.net",
	"https://cdnjs.cloudflare.com",
	"https://unpkg.com",
	"https://esm.sh",
] as const;

const DEMO_CDN_SET: ReadonlySet<string> = new Set(DEMO_CDN_ORIGINS);

const BLOCKED_CONNECT_RESOURCE_TYPES = new Set([
	"fetch",
	"xhr",
	"websocket",
	"eventsource",
	"ping",
	"cspviolationreport",
]);

export const DEMO_BRIDGE_SCRIPT = `<script>(function(){
var send=function(m){try{parent.postMessage(m,"*")}catch(e){}};
var post=function(){
var b=document.body;
if(!b){send({type:"demo-resize",height:document.documentElement.scrollHeight});return}
var h=Math.max(b.scrollHeight,b.getBoundingClientRect().height);
var cs=getComputedStyle(b);
h+=(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
send({type:"demo-resize",height:Math.ceil(h)})
};
if(typeof ResizeObserver!=="undefined"){new ResizeObserver(post).observe(document.documentElement)}
window.addEventListener("resize",post);
window.addEventListener("load",post);
window.addEventListener("error",function(e){send({type:"demo-error",message:e.message||String(e)})});
setTimeout(post,50);
setTimeout(post,400);
})();</script>`;

/** Inject the bridge before </body> (or at the end of a body-less document). */
export function buildDemoDocument(html: string): string {
	if (/<\/body>/i.test(html)) {
		return html.replace(/<\/body>/i, () => `${DEMO_BRIDGE_SCRIPT}</body>`);
	}
	return `${html}${DEMO_BRIDGE_SCRIPT}`;
}

export function buildDemoRoutePath(chatId: string, messageId: string): string {
	return `/demos/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}`;
}

export function buildDemoCsp(): string {
	const cdnList = DEMO_CDN_ORIGINS.join(" ");
	return [
		"sandbox allow-scripts",
		"default-src 'none'",
		`script-src 'unsafe-inline' 'unsafe-eval' ${cdnList}`,
		`style-src 'unsafe-inline' ${cdnList}`,
		`img-src data: blob: ${cdnList}`,
		`font-src data: ${cdnList}`,
		"media-src data: blob:",
		"connect-src 'none'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'none'",
		"frame-ancestors 'self'",
	].join("; ");
}

/** Headless verification filter matching the standalone demo CSP.
 *  `extraAllowedOrigins` is an internal smoke-test seam and must never be
 *  exposed as a model-facing tool option. */
export function isDemoRequestAllowed(
	url: string,
	resourceType?: string,
	extraAllowedOrigins?: readonly string[],
): boolean {
	if (resourceType && BLOCKED_CONNECT_RESOURCE_TYPES.has(resourceType.toLowerCase())) {
		return false;
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol === "data:" || parsed.protocol === "blob:" || parsed.protocol === "about:") {
		return true;
	}
	if (parsed.username || parsed.password) {
		return false;
	}
	if (extraAllowedOrigins?.includes(parsed.origin)) {
		return true;
	}
	return parsed.protocol === "https:" && DEMO_CDN_SET.has(parsed.origin);
}
