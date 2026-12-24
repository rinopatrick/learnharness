# ADR 0007: Startup Failure Recovery and Error / Loading Screens

- **Status:** Accepted
- **Date:** 2026-12-08
- **Issue:** https://github.com/rinopatrick/learnharness/issues/6

## Context

Two user-facing resilience gaps existed across the LearnHarness desktop shell and Next.js App Router UI:

1. **Packaged Electron startup failures (`electron/main.cjs`):**
   - `startServer()` did not attach an `error` listener to the spawned child process, and `waitUntilUp()` polled for up to ~30 seconds even if the server exited or failed to spawn immediately.
   - `main()` was invoked bare (`main()`) with no `.catch(...)` handler, and there was no `process.on("unhandledRejection", ...)` logging handler.
   - Startup did not cancel cleanly on `before-quit`, and a startup failure left the user with no actionable recovery path (`Retry`, `Open log folder`, `Quit`) and without explicitly releasing the single-instance lock (`app.exit(1)`).
   - Meanwhile, the `LH_DEV_URL` development mode already has non-blocking startup behavior backed by `tests/desktop-dev-startup.test.ts` and must remain unaffected.

2. **Missing Next.js App Router fallback screens (`app/`):**
   - `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, and `app/loading.tsx` did not exist.
   - A route error inside `AppShell`, a root-layout crash, a missing `/chat/[id]` (`notFound()`), or a route transition fell back to generic Next.js system pages outside the LearnHarness typography, theme tokens, and navigation affordances.

## Decision

Implement an editorial-minimalist resilience surface matching LearnHarness's tokens (`#141414`, `#1c1c1c`, `#434343`, `#e6e6e6`, `#8d8d8d`, `--lh-error`), Next.js 16 conventions, and single-instance desktop recovery semantics:

1. **Packaged Electron startup recovery (`electron/startup-recovery.cjs`, `electron/main.cjs`):**
   - `waitForPackagedServer` stops immediately on child exit, spawn failure, or cancellation. As of 2026-12-16, allow 30 seconds for the first TCP connection and 120 seconds total for Home to respond with HTTP 200. Next.js can listen while its handlers are still initializing. A connected request stays in flight across the 30-second mark. Reconnecting does not reset the total deadline. Record connection and response times without page content. A non-200 response enters the existing recovery flow.
   - Format promise rejections cleanly without leaking secrets (`formatRejectionReason`) and attach `process.on("unhandledRejection", ...)` logging to `<userData>/logs/main.log`.
   - Wrap packaged startup inside `main()` with a `before-quit` `AbortController` and recovery loop using `promptStartupFailure(...)` (`Retry`, `Open log folder`, `Quit`):
     - **Retry:** cleanly stops any leftover child (`killServer()`), re-spawns, and re-waits.
     - **Open log folder:** ensures the logs directory exists, opens it via `shell.openPath`, and re-prompts until the user chooses `Retry` or `Quit`.
     - **Quit** (or dialog dismissal / fatal `main().catch` / non-interactive startup abort): cleans up (`killServer()`) and exits with `app.exit(1)` so the single-instance lock is released immediately.
   - Keep the `LH_DEV_URL` development path non-blocking (`waitForDevServer`).

2. **Shared in-app resilience primitives (`components/resilience-screens.tsx`):**
   - Provide `extractErrorDetails(error)` returning `{ reference, summary }` (`digest` + safe message) without dumping full stack traces directly into primary copy.
   - Render `RouteErrorView`, `NotFoundView`, and `RouteLoadingView` with `SidebarToggle` so `AppShell`'s sidebar navigation stays accessible on route errors, 404s, and route transitions.
   - Collapse `Technical details` (`<details>`) by default and provide one-click `Copy details` (`navigator.clipboard`) feedback.

3. **Next.js 16 App Router file conventions (`app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx`, `app/loading.tsx`):**
   - `app/error.tsx` (`"use client"`): logs via `console.error`, accepts Next.js 16 `retry` (falling back to `reset` or reload), and renders `RouteErrorView` with `Try again` and `Back to sessions` (`/`).
   - `app/global-error.tsx` (`"use client"`): renders a standalone `<html lang="en"><body>` fallback with **zero external CSS imports** (resilient when `globals.css` or `RootLayout` fails), self-contained inline `<style>` covering dark default and `@media (prefers-color-scheme: light)` (including `--lh-line-strong` for `<LhMark />`), collapsed `Technical details`, `Reload app`, and `<a href="/">Open home</a>`.
   - `app/not-found.tsx`: renders `NotFoundView` (`404 · Not found`, `Session or page not found`, `Back to sessions` `/` + `New session` `/chat/new`).
   - `app/loading.tsx`: renders `RouteLoadingView` centered with `BrailleSpinner` (`Loading…`).

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| `electron/startup-recovery.cjs` + `electron/main.cjs` packaged recovery | **Align with upstream; offer only if not superseded** | Upstream PR `amosblomqvist/learnharness#921` addresses packaged startup lockups by failing fast with `app.exit(1)`. Our recovery dialog adds interactive `Retry` / `Open log folder` / `Quit` without regressing fail-fast `app.exit(1)`. |
| `app/not-found.tsx` | **Align with upstream; offer only if not superseded** | Upstream PR `amosblomqvist/learnharness#212` proposes a themed 404 page keeping the sidebar visible; keep semantics compatible. |
| `app/error.tsx`, `app/global-error.tsx`, `app/loading.tsx`, `components/resilience-screens.tsx`, `components/global-error-view.tsx`, `lib/error-details.ts` | **Direct upstream PR candidate** | Self-contained Next.js 16 fallback screens using existing UI tokens (`BrailleSpinner`, `LhMark`, `SidebarToggle`, `Button`). |
| `docs/adr/0007-startup-failure-and-error-screens.md` | **Fork-only** | Fork ADR documentation. |
