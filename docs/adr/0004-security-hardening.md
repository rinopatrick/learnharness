# ADR 0004: Security Hardening Posture and Staged Rollout

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** https://github.com/rinopatrick/learnharness/issues/13 (informed by [#10](https://github.com/rinopatrick/learnharness/issues/10), [#11](https://github.com/rinopatrick/learnharness/issues/11), [#12](https://github.com/rinopatrick/learnharness/issues/12))

## Decision

### Rollout order

1. **Wave 1 (immediate hardening, zero-regression scope):**
   - Automated Pele & Temml escaping regression test (`tests/pele-escaping.test.ts`).
   - Pure allowlist SVG sanitization for plugin icon HTML sinks (`lib/sanitize-plugin-svg.ts`, wired into `components/plugin-chrome.tsx` and `components/plugin-ui-host.tsx`).
   - Expanded `SENSITIVE_HOME_PATHS` denylist for learner file tools (`src/agent/tools/fs-shared.ts`).
   - Console-only `Content-Security-Policy-Report-Only` with per-request nonce in `proxy.ts`.
2. **Wave 2 (shipped via [#33](https://github.com/rinopatrick/learnharness/issues/33)):**
   - Moved the interactive demo iframe (`components/artifacts/demo-card.tsx`) off `srcDoc` to a standalone document route (`/demos/[chatId]/[messageId]`, outside `/api`) with `sandbox allow-scripts` CSP, curated 4-CDN allowlist, and `connect-src 'none'`; validated Electron 44 runtime behaviors (`AudioWorklet`, dynamic `/plugin-loader.js` imports, `rich-code-blocks` TeX worker WASM under `'strict-dynamic'`, and `drawing-pad` `data:` fonts requiring `font-src 'self' data:`); promoted `proxy.ts` to enforcing `Content-Security-Policy`; and added a second nonce-free Electron `onHeadersReceived` CSP layer (`electron/csp-headers.cjs`).
3. **Deferred (tracked follow-up ticket):**
   - Encrypting API keys (`auth.json`) and subscription tokens at rest, pending upstream direction on `#141` / `#641`.

### Decisions per candidate

1. **Pele diagram escaping (`#10`) — keep host-fixed options, no DOMPurify sanitizer**
   - `pele@1.13.0` escapes diagram text via `nt` (`& < > "`) and enforces property allowlists + value blocklists when called with host-pinned `PELE_RENDER_OPTIONS` (`images: false`, `links: false`, no `icons` resolver) and `TEMML_OPTIONS.trust: false` (`components/mermaid-render.ts`).
   - Do **not** wrap Pele output in a generic HTML sanitizer such as DOMPurify, which strips `<foreignObject>` and breaks `$$...$$` Temml math rendering.
   - Lock the invariant with `tests/pele-escaping.test.ts` and rerun it on every `pele` or `temml` dependency upgrade. (Raw figure SVGs in `components/session-overlay.tsx` already render inside `<SvgImage>` as `<img src="data:image/svg+xml...">`.)

2. **Plugin icon SVG sanitization — zero-dependency allowlist AST sanitizer**
   - Sanitize `action.icon` (`components/plugin-chrome.tsx`) and `props.icon` (`components/plugin-ui-host.tsx`) through `lib/sanitize-plugin-svg.ts` (`sanitizePluginSvg`) before `dangerouslySetInnerHTML`.
   - Enforce an `<svg>` root and an explicit element/attribute allowlist, dropping `<script>`, `<style>`, `<foreignObject>`, `<iframe>`, `<use>`, `<image>`, `<a>`, `<animate*>`, `on*` handlers, `style`, external `href`/`src`/`url(...)`, and malformed/non-SVG HTML, while preserving `currentColor`, local `url(#id)` paint/clip/mask references, `<title>`/`<desc>`, accessibility attributes, and safe `data-*` hooks.
   - `ActionIcon` falls back to `<PuzzleIcon />` when sanitized output is `null`; `validateButton` in `plugin-ui-host.tsx` rejects `iconOnly: true` buttons whose icon does not sanitize to a valid `<svg>`.

3. **File-tool denylist (`src/agent/tools/fs-shared.ts`) — expand `SENSITIVE_HOME_PATHS`**
   - Expand `SENSITIVE_HOME_PATHS` across POSIX, macOS, and Windows to also refuse and skip:
     - **CLI, DB, and package credentials:** `.config/gh`, `AppData/Roaming/GitHub CLI`, `.pgpass`, `AppData/Roaming/postgresql/pgpass.conf`, `.my.cnf`, `.cargo/credentials`, `.cargo/credentials.toml`, `.terraform.d`, `.m2/settings.xml`, `.gradle/gradle.properties`, `.yarnrc.yml`, `.gem/credentials`.
     - **Shell & REPL histories:** `.bash_history`, `.zsh_history`, `.local/share/fish/fish_history`, `.python_history`, `.node_repl_history`, `AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine`.
     - **Linux keyrings & Windows DPAPI/Credential vaults:** `.local/share/keyrings`, `.local/share/kwalletd`, `AppData/Roaming/Microsoft/Credentials`, `AppData/Local/Microsoft/Credentials`, `AppData/Roaming/Microsoft/Protect`, `AppData/Roaming/Microsoft/Vault`, `AppData/Local/Microsoft/Vault`.

4. **Default learner file access (`src/core/file-access.ts`) — stay unrestricted by default**
   - Preserve upstream UX (`Absence means OFF`): when `fileAccess` is unset in `settings.json`, read-only learner file tools (`ls`, `find`, `grep`, `read`) may browse home outside `SENSITIVE_HOME_PATHS`, `.env*`, and LearnHarness credential files.
   - Learners who want strict folder boundaries opt in via `Settings → Agent → Tools → File access`.

5. **Content-Security-Policy (`#11`, `#33`) — Wave 1 Report-Only -> Wave 2 enforcing + standalone `/demos` route**
   - In `proxy.ts`, cover non-`/api`, non-`/demos`, non-static, non-prefetch page routes and generate a fresh cryptographic base64 nonce per request, setting `x-nonce` and enforcing `Content-Security-Policy` (while stripping any client-supplied `content-security-policy-report-only` header).
   - App policy (`buildAppCsp`):
     `default-src 'self'; script-src 'nonce-{N}' 'strict-dynamic' 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' wss://api.deepgram.com; worker-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
     (adding `'unsafe-eval'` to `script-src` and `ws:` to `connect-src` only when `NODE_ENV === "development"`).
   - Keep `font-src 'self' data:` (empirical Electron 44.9.3 validation showed `drawing-pad` loads embedded `data:font/...` URLs via `new FontFace()`, whereas `AudioWorklet` `/worklets/pcm-capture.js`, `/plugin-loader.js` + `import()`, and `rich-code-blocks` TeX worker WASM all work cleanly under `'strict-dynamic'` without `'wasm-unsafe-eval'`).
   - Keep `style-src 'self' 'unsafe-inline'` with **no** style nonce (a nonce disables `'unsafe-inline'` and breaks theme variables, KaTeX, Temml, Pele, and `RemoveScroll` runtime styles).
   - Omit `upgrade-insecure-requests` (local loopback HTTP) and omit `report-uri`.
   - Keep `/api` desktop-capability and browser-only origin checks unchanged, keep `/api/plugins/<id>/documents/markdown` excluded from the proxy matcher so large multipart uploads are never body-cloned/truncated, and exclude `/demos` from the page CSP matcher so the demo route owns its sandbox policy.
   - Serve demos from `/demos/[chatId]/[messageId]` (`app/demos/[chatId]/[messageId]/route.ts`, shared contract in `lib/demo-sandbox.ts`) with `browserHostAllowed` Host checking, strict `kind === "demo"` lookup, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://esm.sh; style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://esm.sh; img-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://esm.sh; font-src data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://esm.sh; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`. Headless demo verification (`src/agent/subagents/headless.ts`) and `demo-builder` instructions enforce the exact same curated CDN allowlist and `connect-src 'none'`.
   - Layer an additional nonce-free Electron `session.webRequest.onHeadersReceived` policy (`electron/csp-headers.cjs`, `electron/main.cjs`) onto `mainFrame` app-origin responses outside `/api` and `/demos` (`object-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self' wss://api.deepgram.com` + `ws:` in dev) without overwriting Next's nonce header.

6. **Key & subscription token encryption at rest (`#12`) — deferred; honest local-file threat model**
   - Keep upstream's plaintext JSON storage (`auth.json` including `LH_CUSTOM_STT_AUTH`, `chatgpt-credentials.json`, `github-copilot-credentials.json`, `xai-credentials.json`) for now rather than adopting a fork-specific `safeStorage` + IPC lease protocol before upstream resolves `#141` / `#641`. This preserves storage compatibility and hand-editable `auth.json`.
   - **Local-file threat model (explicitly documented):**
     - On POSIX, credential files and `.bak`/`.corrupt-*` siblings use `0o600` in a `0o700` directory; on Windows, file modes are ineffective beyond read-only and `%APPDATA%` may sync to roaming/cloud backups.
     - Even OS-backed `safeStorage` (DPAPI on Windows, Keychain on macOS, `libsecret`/`kwallet` on Linux with `basic_text` hardcoded fallback on headless Linux) only protects against copied files, backups, and other OS users — **never** against same-user malware or unsandboxed community plugins (`PLUGIN_TRUST_WARNING`).

## Upstream Candidacy & `SECURITY.md` Compliance

Per upstream [SECURITY.md](../../SECURITY.md) (which prohibits public issues/PRs for security vulnerabilities) and [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Path | Notes |
| --- | --- | --- |
| Pele escaping regression test (`tests/pele-escaping.test.ts`) | Direct upstream PR candidate | Prepare on clean `upstream/<topic>` off `upstream/main`; optionally report the 3 latent unescaped enum `class` interpolations privately to the `pele` project. |
| Extended `SENSITIVE_HOME_PATHS` (`src/agent/tools/fs-shared.ts`) | Direct upstream PR candidate | Prepare on clean `upstream/<topic>` off `upstream/main`. |
| Report-Only nonce CSP (`proxy.ts`) & Wave 2 demo route migration | Upstream Discussion first | Behavioral/architecture change; discuss with upstream maintainers before PR. |
| Plugin icon SVG sanitizer (`lib/sanitize-plugin-svg.ts`, `plugin-chrome.tsx`, `plugin-ui-host.tsx`) | Private `SECURITY.md` coordination first | Human coordinates privately via upstream GitHub Private Security Advisory before any public upstream PR. |
| `docs/adr/0004-security-hardening.md` | Fork-only | Never cherry-pick onto `upstream/<topic>` branches. |
