"use client";

import { useEffect } from "react";
import { LhMark } from "@/components/lh-mark";
import { extractErrorDetails } from "@/lib/error-details";

export const GLOBAL_ERROR_CSS = `
:root {
	color-scheme: dark light;
	--lh-bg: #141414;
	--lh-card: #1c1c1c;
	--lh-border: #323232;
	--lh-fg: #e6e6e6;
	--lh-muted: #9a9a9a;
	--lh-accent: #e6e6e6;
	--lh-accent-fg: #141414;
	--lh-error: #ef4444;
	--lh-line-strong: #e6e6e6;
}
@media (prefers-color-scheme: light) {
	:root {
		--lh-bg: #f6f6f5;
		--lh-card: #ffffff;
		--lh-border: #d9d9d5;
		--lh-fg: #1a1a1a;
		--lh-muted: #666666;
		--lh-accent: #1a1a1a;
		--lh-accent-fg: #ffffff;
		--lh-error: #dc2626;
		--lh-line-strong: #1a1a1a;
	}
}
* { box-sizing: border-box; }
html, body {
	margin: 0;
	min-height: 100%;
	background: var(--lh-bg);
	color: var(--lh-fg);
	font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
	-webkit-font-smoothing: antialiased;
}
.lh-global-wrap {
	min-height: 100vh;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 24px;
	gap: 20px;
}
.lh-global-brand {
	display: inline-flex;
	align-items: center;
	gap: 10px;
	color: var(--lh-muted);
	font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	font-size: 12px;
	letter-spacing: 0.02em;
}
.lh-global-mark {
	width: 18px;
	height: 18px;
	flex-shrink: 0;
}
.lh-global-card {
	width: 100%;
	max-width: 512px;
	border: 1px solid var(--lh-border);
	border-radius: 12px;
	background: var(--lh-card);
	padding: 28px;
}
.lh-global-eyebrow {
	display: flex;
	align-items: center;
	gap: 8px;
	font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	font-size: 12px;
	text-transform: uppercase;
	letter-spacing: 0.06em;
	color: var(--lh-error);
}
.lh-global-dot {
	width: 6px;
	height: 6px;
	border-radius: 9999px;
	background: var(--lh-error);
}
.lh-global-title {
	margin: 12px 0 0;
	font-size: 28px;
	font-weight: 700;
	line-height: 1.2;
	letter-spacing: -0.02em;
}
.lh-global-copy {
	margin: 10px 0 0;
	font-size: 14px;
	line-height: 1.6;
	color: var(--lh-muted);
}
.lh-global-details {
	margin-top: 20px;
	border: 1px solid var(--lh-border);
	border-radius: 8px;
	background: var(--lh-bg);
}
.lh-global-summary {
	cursor: pointer;
	user-select: none;
	padding: 10px 14px;
	font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	font-size: 12px;
	color: var(--lh-muted);
}
.lh-global-detail-body {
	border-top: 1px solid var(--lh-border);
	padding: 12px 14px;
	font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	font-size: 12px;
	line-height: 1.5;
	color: var(--lh-muted);
	word-break: break-word;
}
.lh-global-detail-body p {
	margin: 0;
}
.lh-global-detail-body p + p {
	margin-top: 6px;
}
.lh-global-actions {
	margin-top: 24px;
	display: flex;
	flex-wrap: wrap;
	gap: 10px;
}
.lh-global-btn-primary,
.lh-global-btn-secondary {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	height: 36px;
	padding: 0 16px;
	border-radius: 8px;
	font-size: 14px;
	font-weight: 500;
	text-decoration: none;
	cursor: pointer;
}
.lh-global-btn-primary {
	border: 1px solid transparent;
	background: var(--lh-accent);
	color: var(--lh-accent-fg);
}
.lh-global-btn-secondary {
	border: 1px solid var(--lh-border);
	background: transparent;
	color: var(--lh-fg);
}
`;

/** Standalone document-free fallback view rendered by app/global-error.tsx when RootLayout fails. */
export function GlobalErrorView({
	error,
	retry,
	reset,
}: {
	error: unknown;
	retry?: () => void;
	reset?: () => void;
}) {
	useEffect(() => {
		console.error(error);
	}, [error]);

	const { reference, summary } = extractErrorDetails(error);

	const handleReload = () => {
		if (typeof retry === "function") {
			retry();
			return;
		}
		if (typeof reset === "function") {
			reset();
			return;
		}
		window.location.reload();
	};

	return (
		<div className="lh-global-wrap">
			<div className="lh-global-brand">
				<LhMark className="lh-global-mark" />
				<span>LearnHarness · recovery view</span>
			</div>
			<section className="lh-global-card">
				<div className="lh-global-eyebrow">
					<span aria-hidden="true" className="lh-global-dot" />
					<span>App layout error</span>
				</div>
				<h1 className="lh-global-title">LearnHarness couldn&apos;t load</h1>
				<p className="lh-global-copy">
					An unexpected error interrupted the main layout. Your data on disk has not been modified.
				</p>
				<details className="lh-global-details">
					<summary className="lh-global-summary">Technical details</summary>
					<div className="lh-global-detail-body">
						{reference && <p data-testid="global-error-reference">Reference: {reference}</p>}
						<p>{summary}</p>
					</div>
				</details>
				<div className="lh-global-actions">
					<button type="button" className="lh-global-btn-primary" onClick={handleReload}>
						Reload app
					</button>
					{/* eslint-disable-next-line @next/next/no-html-link-for-pages -- root layout failed; force full document reset to home */}
					<a href="/" className="lh-global-btn-secondary">
						Open home
					</a>
				</div>
			</section>
		</div>
	);
}
