"use strict";

/** Nonce-free defense-in-depth CSP layered by Electron on top of Next's
 *  per-request nonce policy (CSP3 intersects multiple policies). Never sets
 *  frame-ancestors on standalone /demos/* frames, which must embed in the app. */
function buildElectronFallbackCsp(isDev = false) {
	return [
		"object-src 'none'",
		"base-uri 'none'",
		"frame-ancestors 'none'",
		`connect-src 'self' wss://api.deepgram.com${isDev ? " ws:" : ""}`,
	].join("; ");
}

function electronCspHeaders(details, origin, options = {}) {
	const responseHeaders = details?.responseHeaders ?? {};
	if (!origin || details?.resourceType !== "mainFrame") return responseHeaders;
	let parsed;
	try {
		parsed = new URL(details.url);
	} catch {
		return responseHeaders;
	}
	if (parsed.origin !== origin) return responseHeaders;
	if (
		parsed.pathname === "/api" ||
		parsed.pathname.startsWith("/api/") ||
		parsed.pathname === "/demos" ||
		parsed.pathname.startsWith("/demos/")
	) {
		return responseHeaders;
	}
	const fallback = buildElectronFallbackCsp(Boolean(options.isDev));
	const nextHeaders = { ...responseHeaders };
	const existingKey = Object.keys(nextHeaders).find((key) => key.toLowerCase() === "content-security-policy");
	const headerName = existingKey ?? "Content-Security-Policy";
	const current = nextHeaders[headerName];
	const values = Array.isArray(current) ? [...current] : current === undefined ? [] : [String(current)];
	if (!values.includes(fallback)) values.push(fallback);
	nextHeaders[headerName] = values;
	return nextHeaders;
}

module.exports = { buildElectronFallbackCsp, electronCspHeaders };
