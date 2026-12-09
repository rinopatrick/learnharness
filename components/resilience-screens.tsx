"use client";

import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BrailleSpinner } from "@/components/braille-spinner";
import { SidebarToggle } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { extractErrorDetails } from "@/lib/error-details";

export { extractErrorDetails, sanitizeErrorText } from "@/lib/error-details";

function ResilienceShell({ children, testId }: { children: ReactNode; testId: string }) {
	return (
		<div
			data-testid={testId}
			className="relative flex h-full min-h-0 flex-1 flex-col bg-background text-foreground"
		>
			<header className="lh-drag lh-wco-gutter flex h-15 shrink-0 select-none items-center gap-3 px-3">
				<SidebarToggle />
			</header>
			<main className="flex flex-1 items-center justify-center px-6 pb-12">
				{children}
			</main>
		</div>
	);
}

/** In-app route boundary rendered inside AppShell so the sidebar remains live. */
export function RouteErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
	const { reference, summary, copyPayload } = extractErrorDetails(error);
	const [copied, setCopied] = useState(false);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		};
	}, []);

	async function handleCopy() {
		try {
			await navigator?.clipboard?.writeText?.(copyPayload);
			setCopied(true);
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
			copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
		} catch {
			/* clipboard unavailable */
		}
	}

	return (
		<ResilienceShell testId="route-error-view">
			<section className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
				<div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
					<span
						aria-hidden="true"
						className="size-1.5 rounded-full"
						style={{ backgroundColor: "var(--lh-error)" }}
					/>
					<span>Something went wrong</span>
				</div>
				<h1 className="mt-3 font-title text-3xl tracking-tight text-foreground">
					This screen ran into an error
				</h1>
				<p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
					Your sessions and notes on disk were not modified. Try reloading this view or returning to your sessions.
				</p>
				<details className="mt-5 rounded-lg border border-border bg-background/60">
					<summary className="cursor-pointer select-none px-3.5 py-2.5 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground">
						Technical details
					</summary>
					<div className="space-y-1.5 border-t border-border px-3.5 py-3 font-mono text-xs leading-relaxed text-muted-foreground">
						{reference && <p data-testid="error-reference">Reference: {reference}</p>}
						<p className="break-words">{summary}</p>
					</div>
				</details>
				<div className="mt-6 flex flex-wrap items-center gap-2.5">
					<Button type="button" onClick={onRetry}>
						Try again
					</Button>
					<Button variant="outline" asChild>
						<Link href="/">Back to sessions</Link>
					</Button>
					<Button type="button" variant="ghost" onClick={handleCopy}>
						{copied ? "Copied details" : "Copy details"}
					</Button>
				</div>
			</section>
		</ResilienceShell>
	);
}

/** Themed 404 screen inside AppShell for missing sessions or unknown routes. */
export function NotFoundView() {
	return (
		<ResilienceShell testId="not-found-view">
			<section className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
				<div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
					<span aria-hidden="true" className="size-1.5 rounded-full bg-muted-foreground/70" />
					<span>404 · Not found</span>
				</div>
				<h1 className="mt-3 font-title text-3xl tracking-tight text-foreground">
					Session or page not found
				</h1>
				<p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
					The link may be outdated, or that session may have been removed from disk.
				</p>
				<div className="mt-6 flex flex-wrap items-center gap-2.5">
					<Button asChild>
						<Link href="/">Back to sessions</Link>
					</Button>
					<Button variant="outline" asChild>
						<Link href="/chat/new">New session</Link>
					</Button>
				</div>
			</section>
		</ResilienceShell>
	);
}

/** Minimal route-level transition screen rendered inside AppShell. */
export function RouteLoadingView() {
	return (
		<ResilienceShell testId="route-loading-view">
			<div className="flex flex-col items-center gap-3 text-center">
				<BrailleSpinner className="size-6 text-foreground" label="Loading" />
				<p className="font-mono text-xs tracking-wide text-muted-foreground">Loading…</p>
			</div>
		</ResilienceShell>
	);
}
