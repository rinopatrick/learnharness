import { buildDemoCsp, buildDemoDocument } from "@/lib/demo-sandbox";
import { browserHostAllowed, resolveDemoHtml } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(
	req: Request,
	ctx: { params: Promise<{ chatId: string; messageId: string }> },
): Promise<Response> {
	let fallbackHost: string | null = null;
	try {
		fallbackHost = new URL(req.url).host;
	} catch {
		fallbackHost = null;
	}
	const host = req.headers.get("host") ?? fallbackHost;
	if (!browserHostAllowed(host)) {
		return new Response("Forbidden", {
			status: 403,
			headers: {
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	}

	const { chatId, messageId } = await ctx.params;
	const html = resolveDemoHtml(chatId, messageId);
	if (!html) {
		return new Response("Not found", {
			status: 404,
			headers: {
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			},
		});
	}

	return new Response(buildDemoDocument(html), {
		status: 200,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Content-Security-Policy": buildDemoCsp(),
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
			"Cache-Control": "private, no-store",
		},
	});
}
