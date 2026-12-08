import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
// Installed Next retains this name for its Proxy matcher test helper.
import { unstable_doesMiddlewareMatch as unstable_doesProxyMatch } from "next/experimental/testing/server";
import { getScriptNonceFromHeader } from "next/dist/server/app-render/get-script-nonce-from-header.js";
import { buildAppCsp, config, CSP_HEADER, proxy } from "../proxy.ts";

const origin = "http://localhost:3000";

function withNodeEnv<T>(env: string | undefined, run: () => T): T {
	const prev = process.env.NODE_ENV;
	const envRecord = process.env as Record<string, string | undefined>;
	if (env === undefined) delete envRecord.NODE_ENV;
	else envRecord.NODE_ENV = env;
	try {
		return run();
	} finally {
		if (prev === undefined) delete envRecord.NODE_ENV;
		else envRecord.NODE_ENV = prev;
	}
}

describe("CSP proxy matcher", () => {
	it("matches page routes and excludes /demos, static assets, prefetches, and the streamed document endpoint", () => {
		for (const path of ["/", "/chat/new", "/settings", "/apix", "/demosx"]) {
			assert.equal(unstable_doesProxyMatch({ config, nextConfig: {}, url: origin + path }), true, path);
		}
		for (const path of [
			"/demos",
			"/demos/chat_1/steer_1",
			"/_next/static/chunks/app.js",
			"/_next/image?url=%2Fx.png",
			"/favicon.ico",
			"/fonts/cmunbx.ttf",
			"/worklets/pcm-capture.js",
			"/siwc/chatgpt-logo-white.svg",
			"/plugin-authoring/learnharness-plugins.zip",
			"/plugin-loader.js",
			"/api/plugins/doc-1/documents/markdown",
			"/api/plugins/doc%2D1/documents/markdown/",
		]) {
			assert.equal(unstable_doesProxyMatch({ config, nextConfig: {}, url: origin + path }), false, path);
		}
		assert.equal(
			unstable_doesProxyMatch({ config, nextConfig: {}, url: `${origin}/chat/new`, headers: { "next-router-prefetch": "1" } }),
			false,
		);
		assert.equal(
			unstable_doesProxyMatch({ config, nextConfig: {}, url: `${origin}/chat/new`, headers: { purpose: "prefetch" } }),
			false,
		);
	});
});

describe("Enforcing nonce CSP policy", () => {
	it("builds production vs development directives with data: fonts, no style nonces, no report-uri, and no upgrade-insecure-requests", () => {
		const prod = buildAppCsp("abc123==", false);
		assert.match(prod, /(?:^|; )default-src 'self'(?:;|$)/);
		assert.match(prod, /script-src 'nonce-abc123==' 'strict-dynamic' 'self';/);
		assert.equal(prod.includes("'unsafe-eval'"), false);
		assert.match(prod, /style-src 'self' 'unsafe-inline';/);
		assert.equal(prod.includes("style-src 'self' 'nonce-"), false);
		assert.match(prod, /img-src 'self' data:;/);
		assert.match(prod, /font-src 'self' data:;/);
		assert.match(prod, /connect-src 'self' wss:\/\/api\.deepgram\.com;/);
		assert.equal(prod.includes(" ws:"), false);
		assert.match(prod, /worker-src 'self';/);
		assert.match(prod, /frame-src 'self';/);
		assert.match(prod, /object-src 'none';/);
		assert.match(prod, /base-uri 'none';/);
		assert.match(prod, /form-action 'self';/);
		assert.match(prod, /frame-ancestors 'none'(?:;|$)/);
		assert.equal(prod.includes("report-uri"), false);
		assert.equal(prod.includes("report-to"), false);
		assert.equal(prod.includes("upgrade-insecure-requests"), false);

		const dev = buildAppCsp("dev123==", true);
		assert.match(dev, /script-src 'nonce-dev123==' 'strict-dynamic' 'self' 'unsafe-eval';/);
		assert.match(dev, /connect-src 'self' wss:\/\/api\.deepgram\.com ws:;/);
	});

	it("emits enforcing CSP with unique per-request nonces and strips stale report-only headers", () => {
		withNodeEnv("production", () => {
			const res1 = proxy(new NextRequest(`${origin}/chat/new`, {
				headers: {
					"content-security-policy": "script-src 'nonce-forged'",
					"content-security-policy-report-only": "default-src *",
				},
			}));
			const res2 = proxy(new NextRequest(`${origin}/chat/new`));

			assert.equal(res1.status, 200);
			assert.equal(res1.headers.get("content-security-policy-report-only"), null);
			const csp1 = res1.headers.get(CSP_HEADER);
			const csp2 = res2.headers.get(CSP_HEADER);
			assert.ok(csp1 && csp2);

			const nonce1 = res1.headers.get("x-middleware-request-x-nonce");
			const nonce2 = res2.headers.get("x-middleware-request-x-nonce");
			assert.ok(nonce1 && nonce2);
			assert.notEqual(nonce1, nonce2);
			assert.notEqual(nonce1, "forged");

			assert.equal(res1.headers.get("x-middleware-request-content-security-policy-report-only"), null);
			assert.equal(res1.headers.get("x-middleware-request-content-security-policy"), csp1);
			assert.equal(getScriptNonceFromHeader(csp1), nonce1);
		});
	});

	it("leaves standalone /demos routes untouched so their own sandbox CSP header survives", () => {
		const res = proxy(new NextRequest(`${origin}/demos/chat_1/steer_1`));
		assert.equal(res.status, 200);
		assert.equal(res.headers.get(CSP_HEADER), null);
		assert.equal(res.headers.get("content-security-policy-report-only"), null);
		assert.equal(res.headers.get("x-middleware-request-x-nonce"), null);
	});

	it("never attaches CSP headers to API routes and preserves API access checks", () => {
		const res = proxy(new NextRequest(`${origin}/api/settings`, { method: "GET" }));
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-security-policy-report-only"), null);
		assert.equal(res.headers.get(CSP_HEADER), null);
	});
});
