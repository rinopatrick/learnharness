# ADR 0008: Disposition of `v0.7.0...HEAD` Review Findings

- **Status:** Accepted
- **Date:** 2026-12-09
- **Issue:** https://github.com/rinopatrick/learnharness/issues/14

## Context

The evidence baseline ([Issue #1 comment](https://github.com/rinopatrick/learnharness/issues/1#issuecomment-7339421516)) flagged six code-review findings across `v0.7.0...HEAD` (`95bb9171`). Re-checking fork `main` and `amosblomqvist/learnharness` (`main`, open PRs, and open issues on 2026-12-09) showed all six findings still present with no open upstream PR or issue resolving them (upstream PR `amosblomqvist/learnharness#1238` only adjusts HTTP `403` sign-in error copy in `electron/chatgpt.cjs`).

## Decision

Fix the **four user-facing, test, and Windows UX findings** in one focused PR on the fork, and intentionally **leave the remaining two findings untouched**:

1. **Fix `amosblomqvist/learnharness#199` — ChatGPT discovery retry & timeout (`electron/chatgpt.cjs`):**
   - Never mark a `5xx` HTTP error whose OAuth body reports `invalid_grant` as `retryable`.
   - Separate the internal 15 s request timeout (`AbortSignal.timeout(requestTimeoutMs)`) from the caller's abort signal so discovery timeouts (where `callerSignal` was not aborted) retry once as transient network failures instead of being suppressed as caller aborts.
   - Keep `oauthCode` / HTTP status error metadata clean and merge-compatible with upstream PR `#1238`.

2. **Fix `amosblomqvist/learnharness#945` — Streamed chart `useChartFont` measurement (`components/session-overlay.tsx`, `components/md-blocks.tsx`):**
   - Extend `useChartFont(targetRef, watch?)` to re-check `resolvedChartFont(targetRef?.current)` when `watch` changes (updating state only if `fontFamily` changed).
   - Attach `ref={holderRef}` to the streaming skeleton container in `MermaidInline` as well as the rendered SVG container, and pass readiness (`incomplete`) as `watch`, so streamed diagrams measure their own `.lh-prose` container instead of latching onto the first `.lh-prose` element on the page.

3. **Fix `amosblomqvist/learnharness#945` — Stale `ui-showcase` Mermaid selector (`plugins/ui-showcase/tests/native.mjs`):**
   - Update both `waitForFunction` checks (lines `119` and `562`) from retired `svg[id^="lh-mermaid"], [data-testid="mermaid-render"] svg, .mermaid svg` selectors to Pele's current `[data-testid="md-mermaid"] svg, [data-streamdown="mermaid"] svg`.

4. **Fix `amosblomqvist/learnharness#801` — Composer `Ctrl+Y` / `Cmd+Y` Redo priority (`components/path-input.tsx`, `components/keyboard-shortcuts.tsx`):**
   - Stop intercepting `Mod+Y` inside focused `PathInput` editors (`components/path-input.tsx`) for `toggle-why`; focused composers always execute editor redo (`travel("redo")`).
   - Guard `case "toggle-why"` in `components/keyboard-shortcuts.tsx` with `if (isTypingSurface(e)) break;` so plain inputs/textareas also keep native `Ctrl+Y` redo, while `Mod+Y` outside typing surfaces still toggles "Why" disclosures (`src/core/keyboard.ts` default `mod+y` unchanged).

5. **Leave `amosblomqvist/learnharness#1027` untouched (`components/settings/keys-section.tsx:150-153`):**
   - Hard-coded legacy Qwen labels are a minor DRY smell with no user-facing bug; keep unchanged to avoid unnecessary diff against upstream.

6. **Leave `amosblomqvist/learnharness#1005` untouched (`.github/workflows/discord-progress.yml`):**
   - Inline Python runs strictly on `github.repository == 'amosblomqvist/learnharness' && fork == false` and is inactive on forks; keep workflow files aligned per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md).

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| `#199` ChatGPT discovery retry & 15 s timeout (`electron/chatgpt.cjs`) | **Direct upstream PR candidate** | Bug fix aligning runtime behavior with code comments (`invalid_grant` not retried; transient timeout retried); check merge compatibility with `#1238`. |
| `#945` `useChartFont` streamed diagram fix (`components/session-overlay.tsx`, `components/md-blocks.tsx`) | **Direct upstream PR candidate** | Bug fix matching the file's own rule against falling back to the first `.lh-prose`. |
| `#945` `ui-showcase` Mermaid selector update (`plugins/ui-showcase/tests/native.mjs`) | **Direct upstream PR candidate** | Stale test selector fix after Pele migration. |
| `#801` Composer `Ctrl+Y` / `Cmd+Y` Redo priority (`components/path-input.tsx`, `components/keyboard-shortcuts.tsx`) | **Upstream Discussion first** (or **Fork-only**) | Changes intentional upstream shortcut claim inside focused composer (`tests/path-input.test.tsx`). |
| `#1027` & `#1005` (legacy Qwen labels, Discord workflow tests) | **Left untouched** | Minor smell / upstream-only workflow; report upstream only if desired. |
| `docs/adr/0008-v070-review-findings.md` | **Fork-only** | Fork ADR documentation. |
