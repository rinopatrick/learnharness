# Encrypting API keys and subscription tokens at rest (rinopatrick/learnharness#12)

**Question.** Can the fork encrypt provider keys and subscription tokens at rest on Windows, macOS and Linux, and at what cost?

## Short answer

On Windows and macOS, yes. On Linux, only when a Secret Service or KWallet backend is running; otherwise Electron uses a hardcoded password, which protects nothing. The cheapest fit is Electron `safeStorage` (async API) in the main process, which already owns the subscription tokens and leases them to the server child over IPC. API keys would move behind the same owner. Browser-only mode has no `safeStorage` and stays plaintext unless a native keyring module is added. The benefit is against copied files (backups, cloud sync, roaming profiles, other OS users), not against malware running as the same user.

## Current flow (verified in code)

- **API keys:** the server child reads and writes plaintext `auth.json` itself (`src/store/auth.ts:27-46`), located by `LH_AUTH_FILE` (`electron/main.cjs:235`, `config.ts:157`). It is re-read synchronously on every access, hand edits are supported, and `initAuthEnv` copies keys into the child's env (`src/server/keys.ts:93`).
- **Subscription tokens:** `chatgpt-credentials.json` (`electron/chatgpt.cjs:57-91`), `github-copilot-credentials.json` and `xai-credentials.json` (`electron/subscription-store.cjs:37-64`, `electron/subscriptions.cjs:53`), all plaintext JSON, mode 0600 in a 0700 directory.
- **Packaged desktop:** main owns the token stores (`main.cjs:702-712`) and spawns the server with `ELECTRON_RUN_AS_NODE=1` and an `ipc` stdio channel (`main.cjs:214-246`). The child sends `status`/`models`/`lease` messages via `process.send` (`src/agent/chatgpt-bridge.ts:21-80`); `attachChatGPTChild` and `attachSubscriptionChild` answer (`electron/chatgpt-ipc.cjs:5-23`, `electron/subscription-ipc.cjs:4-23`). A ChatGPT lease refreshes in main if needed and returns only the access token (`chatgpt.cjs:373-425`); refresh tokens never leave main, and there is no HTTP token endpoint.
- **Browser-only and `desktop:dev`:** the Next server owns the same three files, stored next to `AUTH_FILE` (`src/server/web-subscriptions.ts:56,100`; `docs/development.md:65-67`).
- **Windows:** file modes are a no-op apart from the read-only bit ([Node fs][node]), and `userData` defaults to Roaming `%APPDATA%`, which Electron warns may be backed up to cloud storage ([Electron app][app]).

## Why upstream dropped safeStorage

**No recorded reason found.** Git history shows this sequence:

- `0fc6d4ab` (2026-10-24 12:17) added ChatGPT sign-in with `encryptedStore`. That store wrapped records in a `safeStorage` envelope, refused `basic_text` or unavailable backends, and had no plaintext fallback. It shipped as tag `v0.3.5` (16:31). No GitHub release exists for that tag.
- `24d1dda0` (18:41), "fix(chatgpt): use private JSON credential storage without Keychain", has no commit body. It replaced the store with `fileStore` and changed the user notice to "unencrypted local file". It also added the guard test `tests/chatgpt-file-store.test.ts:120-125` and a test that leaves `chatgpt-credentials.enc.json` unread and unmigrated (lines 37-59).
- The `v0.3.6` release notes (20:43) state the fact without a reason: storage "does not use OS Keychain or Electron safeStorage".
- Upstream issue [#97] asks for OS-backed storage. Two PRs address it, and neither has a maintainer response:
  - draft [#141]: subscription tokens via `safeStorage` (+321/−99, 13 files);
  - [#641]: API keys via AES-GCM with a `@napi-rs/keyring` master key (+1325/−201, 36 files).

*Inference, unconfirmed:* the subject names Keychain, and Electron documents that macOS Keychain calls can block for user input and re-prompt across inconsistently signed builds. The fail-closed policy also made ChatGPT unavailable on Linux `basic_text` machines.

## Platform behavior ([Electron safeStorage][ss])

| Platform | Key protection | Same-user process | Other user or copied file | Notes |
|---|---|---|---|---|
| Windows | DPAPI | Can decrypt | Protected. Exception: a roaming-profile user can decrypt on another domain PC ([CryptProtectData][dpapi]) | No signing needed |
| macOS | Keychain item | Blocked "without user override" (a prompt) | Protected | Calls can block for user input. Without a consistent code signature, the Keychain re-prompts after updates. The `runAsNode` fuse is enabled, so the signed binary runs arbitrary JS ([fuses][fuses]). Whether that bypasses the Keychain ACL is untested. |
| Linux with GNOME or KDE | libsecret or KWallet | Can read: any same-user app can read an unlocked keyring ([GNOME FAQ][gk], [CVE-2018-19358][cve]) | Protected | Backend reports `unknown` before `ready` |
| Linux without a keyring (headless, WSL, minimal WM) | `basic_text`: hardcoded password | Readable | Readable | Chromium falls back to basic when the requested store is unavailable ([Chromium][cr]). `setUsePlainTextEncryption` only changes this case and is a no-op on Windows and macOS. |

API facts (installed Electron 44.9.3): `safeStorage` is main-process only; `isEncryptionAvailable` is false on Windows and Linux until `ready`; the sync API is deprecated in 45 and removed in 46, and the async API with `shouldReEncrypt` key rotation is already in 44 (`node_modules/electron/electron.d.ts:12485-12560`). An `ELECTRON_RUN_AS_NODE` child is plain Node ([env vars][env]) and cannot call it.

## Designs

### A. Main-process `safeStorage` plus IPC lease (extends #141)

Main encrypts the three token files, as #141 does, and adds an encrypted key file. The child receives a key snapshot at spawn and sends `set`/`delete` requests over the existing IPC. Main persists each change, then acknowledges. Reads in `authStore` stay synchronous against the child's in-memory map.

- **Cost:** moderate. #141 is a working base but must move to the async API. Keys need a new IPC protocol, async writes in `src/server/keys.ts` and the custom-provider pair, and a policy for Linux `basic_text`.
- **Migration:** import plaintext `auth.json` and `*-credentials.json` after the first successful encryption, fsync, then delete the plaintext. Older versions cannot read the new files.
- **Browser-only:** unchanged plaintext, so two formats need maintaining. Hand-editing `auth.json` stops working in packaged desktop.
- **Tests:** invert `chatgpt-file-store.test.ts:120-125` and add a synthetic `safeStorage` double (as #141 does) plus IPC tests. Most of the 65 test files that reference these credential paths run the server without Electron and stay plaintext.

### B. Native keyring in the server (#641 approach), extended to token files

A random master key lives in Credential Manager, Keychain or Secret Service. Files are encrypted with AES-256-GCM, and an env variable supplies the key on headless machines.

- **Cost:** highest. It adds a native dependency that must be traced into the standalone server for every OS and architecture. Linux machines without a keyring need the env key or fail closed. Desktop main and the server must share one key.
- **Browser-only:** encrypted too. On macOS, the Keychain item would trust the `node` binary. *Inference:* any Node script could then read it without a prompt.
- **Tests:** the keyring must be off under `NODE_ENV=test`. #641 changed 11 test files, including 2 new helpers.

### C. Status quo, documented and hardened

Keep plaintext; document file locations and that backups contain usable secrets. Optionally move desktop credentials to `%LOCALAPPDATA%` so they do not roam.

- **Cost:** low, with little test churn. Does not satisfy #97.

## Recommendation

Use design A for packaged desktop, in two steps. First, rebase #141's token store onto the async API. Second, move API keys behind the same main-process owner. Leave browser-only mode on plaintext and say so in the UI. On Linux `basic_text`, fall back to the plaintext file with a visible warning rather than failing closed: `basic_text` adds no protection, and failing closed blocks sign-in. Describe the benefit honestly in the UI: it protects copied files, backups and other accounts, not against same-user malware.

## Open questions

1. Must browser-only mode be encrypted? If so, design B's native-module cost applies.
2. On Linux `basic_text`, should the app fail closed (the v0.3.5 behavior) or keep plaintext with a warning?
3. Is hand-editing `auth.json` still supported in packaged desktop?
4. Should the fork wait for upstream to rule on #141 and #641 to avoid divergent storage formats?
5. Does the enabled `runAsNode` fuse let another process read the macOS Keychain item? This needs a signed-build test.
6. Is losing keys and sign-ins on downgrade acceptable?

[ss]: https://www.electronjs.org/docs/latest/api/safe-storage
[env]: https://www.electronjs.org/docs/latest/api/environment-variables
[fuses]: https://www.electronjs.org/docs/latest/tutorial/fuses
[app]: https://www.electronjs.org/docs/latest/api/app#appgetpathname
[dpapi]: https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata
[cr]: https://chromium.googlesource.com/chromium/src/+/main/docs/linux/password_storage.md
[gk]: https://wiki.gnome.org/Projects/GnomeKeyring/SecurityFAQ
[cve]: https://access.redhat.com/security/cve/cve-2018-19358
[node]: https://nodejs.org/api/fs.html#file-modes
[#97]: https://github.com/amosblomqvist/learnharness/issues/97
[#141]: https://github.com/amosblomqvist/learnharness/pull/141
[#641]: https://github.com/amosblomqvist/learnharness/pull/641
