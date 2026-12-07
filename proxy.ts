import { NextResponse, type NextRequest } from "next/server";
import { apiRequestRefusal } from "./src/server/desktop-access.ts";

export const CSP_REPORT_ONLY_HEADER = "Content-Security-Policy-Report-Only";

export function buildReportOnlyCsp(nonce: string, isDev: boolean): string {
	const scriptSrc = `'nonce-${nonce}' 'strict-dynamic' 'self'${isDev ? " 'unsafe-eval'" : ""}`;
	const connectSrc = `'self' wss://api.deepgram.com${isDev ? " ws:" : ""}`;
	return [
		"default-src 'self'",
		`script-src ${scriptSrc}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self'",
		`connect-src ${connectSrc}`,
		"worker-src 'self'",
		"frame-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join("; ");
}

/** Protects API methods, including SSE and spending/settings routes, and sets a
 * per-request Report-Only CSP nonce on page routes. The one streamed document
 * route enforces the identical all-method API request policy inside its handler,
 * avoiding Next's silently truncated Proxy body clone. */
export function proxy(request: NextRequest) {
	const pathname = request.nextUrl.pathname;
	if (pathname === "/api" || pathname.startsWith("/api/")) {
		const refusal = apiRequestRefusal(request);
		if (refusal) {
			return NextResponse.json(
				{ error: refusal },
				{ status: 403, headers: { "Cache-Control": "no-store" } },
			);
		}
		return NextResponse.next();
	}

	const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
	const csp = buildReportOnlyCsp(nonce, process.env.NODE_ENV === "development");
	const requestHeaders = new Headers(request.headers);
	requestHeaders.delete("content-security-policy");
	requestHeaders.set("x-nonce", nonce);
	requestHeaders.set("content-security-policy-report-only", csp);

	const response = NextResponse.next({
		request: { headers: requestHeaders },
	});
	response.headers.set(CSP_REPORT_ONLY_HEADER, csp);
	return response;
}

export const config = {
	// Keep /api covered (exempting only the streamed plugin document upload so
	// Next never clones/truncates >26 MiB bodies), and cover page routes for
	// per-request Report-Only CSP nonces while skipping static assets/prefetches.
	matcher: [
		"/api",
		"/api/((?!plugins/[^/]+/documents/markdown/?$).*)",
		{
			source: "/((?!api(?:/|$)|_next/static|_next/image|favicon\\.ico|fonts/|worklets/|siwc/|plugin-authoring/|plugin-loader\\.js$).*)",
			missing: [
				{ type: "header", key: "next-router-prefetch" },
				{ type: "header", key: "purpose", value: "prefetch" },
			],
		},
	],
};
