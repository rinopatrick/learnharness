# Antigravity through the official `agy acp` agent

Research for [rinopatrick/learnharness#19](https://github.com/rinopatrick/learnharness/issues/19). Sources read 2026-12-06: T3 Code at commit `8623a6c9` (MIT, [pingdotgg/t3code](https://github.com/pingdotgg/t3code)), upstream LearnHarness PRs, the ACP spec, each agent's own docs or source, and Google's Antigravity terms. Throwaway branch, never merged.

## Question

Can the fork connect a Google Antigravity subscription by running Google's official `agy` CLI in ACP mode, the way T3 Code does, so LearnHarness's tutor and helper agents use the learner's plan without LearnHarness implementing Google sign-in? Can the same adapter serve other ACP agents?

## Short answer

**Yes, and Google's terms explicitly permit the T3 Code pattern.** The [Antigravity terms](https://antigravity.google/terms/) allow "running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol) … or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers …)". They forbid "(a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software … outside the official Antigravity runtime" and "(b) … repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend". Stated enforcement: "suspension of your Antigravity access with an appeal path … no impact on your broader Google account."

The catch is architectural. Clause (b) favours letting **agy's own agent loop** call LearnHarness's tools over MCP. LearnHarness's existing agent-CLI provider (Claude Code) instead keeps LearnHarness's own loop in charge and parks the CLI on each tool call, which for Antigravity sits near the "raw model proxy" line. And agy cannot remove its built-in coding tools; they can only be denied.

A generic ACP adapter would also serve Gemini CLI, OpenCode, Kiro, Codex (through an adapter) and Claude Code (through an adapter); Cline appears to ignore client MCP servers.

## 1. How T3 Code runs Antigravity

Paths are in pingdotgg/t3code.

- **Launch:** `agy acp --gemini-dir <profile> --app-data-dir antigravity-acp`, stdio being the default, with a clean environment: inherited Google, Gemini and `AGY_*` variables are removed, and `GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE=1` and `AGY_CLI_DISABLE_AUTO_UPDATE=true` are set (`apps/server/src/provider/antigravityAuthSupport.ts:55-82, 207-238, 575-600`).
- **Binary:** a configured path, else a T3-managed runtime downloaded from Google's own update channel, else `agy` on `PATH` (`apps/server/src/provider/AntigravityInstallation.ts:200-208, 641-676`; `antigravityCliRelease.ts:4,43`). A binary is accepted only if ACP `initialize` reports `agentInfo.name === "Antigravity ACP Server"` (`AntigravityInstallation.ts:788-790`). Minimum agy 1.5.1, 1.5.22 recommended ([docs](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-antigravity.md)). The driving dev's machine has 1.5.13.
- **Sign-in is agy's own.** T3 spawns `agy acp … --login`, shows the `https://accounts.google.com/` URL agy prints, and writes the code the learner pastes from Google's page into agy's stdin (`apps/server/src/provider/Drivers/AntigravityDriver.ts:585-633`). T3 never parses Google tokens; agy stores them in its profile (`antigravityUsageLimits.ts:132-169`). No Google OAuth client id appears in T3's source.
- **Multiple accounts:** one profile directory per provider instance (`antigravityAuthSupport.ts:185-194`).
- **Models and limits:** models and thinking levels come from `session/new` config options (`apps/server/src/provider/acp/AntigravityAcpSupport.ts:262-351`); allowances come from `agy usage --json`, agy 1.5.22+ (`antigravityUsageLimits.ts:32,171-215`).
- **Tools:** T3 passes its own HTTP MCP server, with an `Authorization` header, in `session/new` `mcpServers` (`packages/provider-acp/src/server/adapter.ts:1321-1334`). agy doesn't advertise HTTP MCP but accepts it (`AntigravityAcpSupport.ts:129-130`). T3 auto-approves only its own MCP calls, matched by title (`AntigravityAcpSupport.ts:189-244`). It does **not** disable agy's built-in edit and shell tools; a sandbox policy answers their permission requests (`clientPolicy.ts:257-303`). The system prompt can only be appended (`AntigravityAcpSupport.ts:95-113`).
- **Streaming and cancel:** standard ACP updates (`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `usage_update`, …) (`packages/provider-acp/src/server/runtimeModel.ts:1517-1863`); `session/cancel`, then a kill after 15 s (`AcpSessionRuntime.ts:2643-2696`).
- **Windows:** the one-file runtime unpacks on every launch (about a minute), so startup timeouts are 90 s; broken IPv6 stalls Google requests; process trees must be killed explicitly (`AntigravityAuth.ts:35-45`, `AntigravityInstallation.ts:209-215,778`).

## 2. Upstream LearnHarness PRs

All are open, none reviewed; the maintainer's only comment across them is "Will review later" on amosblomqvist/learnharness#374.

| PR | Approach | App holds Google credentials? | LearnHarness tools reach the agent by | Blocks agy's own tools | Size, tests | Fit |
|---|---|---|---|---|---|---|
| amosblomqvist/learnharness#1045 | `agy acp --stdio --include-default-customizations=false --sandbox` | No; learner signs in with `agy` in a terminal | new loopback MCP server; **agy's loop calls the tools** | denies other permission requests, but matches titles containing `mcp_learnharness_` with `allow_always`; empty client capabilities; `search_web` not blocked | +2,611/−31, 8 tests; based exactly on our base commit | best base |
| amosblomqvist/learnharness#761 | `agy acp` with per-profile dirs, optional managed download | spawns `--login`, reads the token file to check it exists | bridge that **keeps LearnHarness's loop in charge** (Claude Code pattern) | exact tool names, `fs`/`terminal` false, `disableBuiltInTools` | +22,182/−148, 13 test files; 125 commits behind | author called it a ToS gray area under clause (b) |
| amosblomqvist/learnharness#151 | wrong binary (`agy_acp_server` without `acp`), ACP `authenticate` | via ACP | own bridge | rejects all, including its own tools | +2,790 | broken |
| amosblomqvist/learnharness#914, amosblomqvist/learnharness#374, amosblomqvist/learnharness#804 | headless `agy` stream-json, no ACP | no | none (#914) or tool calls parsed from text | settings deny rules (#374) | small | not a real tool bridge; #804 passes the app's env, including saved keys, to agy |
| amosblomqvist/learnharness#259 | its own OAuth client to `cloudcode-pa.googleapis.com` with Antigravity's client id embedded | **yes** | n/a | n/a | +1,419 | **forbidden by clause (a)** |

Gaps in #1045 to fix before using it: exact-name `allow_once` matching; advertise `fs`/`terminal` false and `disableBuiltInTools`; block `search_web` and the learner's own agy allow rules; model discovery instead of a hard-coded list; a signed-in check before the turn; Windows `.cmd` detection and process-tree kill; fake-ACP end-to-end tests; long transcript replays (about 192 KB) get clipped, as measured on #761. #761 has working code for most of these.

## 3. One adapter for many agents

ACP's `session/new` takes `mcpServers`: stdio is mandatory for agents, HTTP and SSE only when advertised (`agentclientprotocol.com/protocol/v1/session-setup`; stable schema `schema/v1/schema.json:2393`). The spec says clients "MAY use this ability to provide tools directly to the underlying language model by including their own MCP server."

| Agent | ACP command | Accepts client MCP servers | Built-in tools removable |
|---|---|---|---|
| Antigravity | `agy acp` | HTTP (undeclared) | deny only |
| Gemini CLI | `gemini --acp` | stdio, HTTP, SSE | yes (`tools.core`, `tools.exclude`) |
| Kiro CLI | `kiro-cli acp` | yes (transports undocumented) | yes (custom agent `tools`) |
| OpenCode | `opencode acp` | stdio, HTTP | deny rules per action |
| Codex | `npx @agentclientprotocol/codex-acp` | stdio, HTTP | partly (`--disable shell_tool`, read-only sandbox) |
| Claude Code | `npx @agentclientprotocol/claude-agent-acp` | stdio, HTTP, SSE | yes (`disallowedTools`) |
| Cline | `cline --acp` | stores them, appears unused | no |

Sources: gemini-cli `packages/cli/src/acp/acpSessionManager.ts:410-451`; [Kiro ACP docs](https://kiro.dev/docs/cli/v3/acp-migration/); opencode `docs/content/cli/acp.mdx:96,231-237`; agentclientprotocol/codex-acp `src/CodexAcpServer.ts:974`; claude-agent-acp `src/mcp-servers.ts:92-125`; cline `apps/cli/src/acp/acpAgent.ts:133,209,276`. Installed on the driving dev's machine: gemini, opencode, kiro-cli, codex.

## 4. What LearnHarness can reuse

From `src/agent/claude-code/`:

- **Reusable:** the loopback MCP server with bearer token and constant-time check (`tool-bridge.ts:17-21,155-234`), the held-call queue and cancellation, `externalCliEnv` (`auth-env.ts:17-28`), the opt-in settings gate and `--version` probe (`installation.ts:10-38`), pi provider registration (`provider.ts:27-35`).
- **New:** an ACP JSON-RPC client (`initialize`, `session/new` with `mcpServers`, `session/prompt`, `session/cancel`, `session/request_permission`), mapping `session/update` to pi stream events, model discovery from config options, agy's paste-the-code sign-in, per-account profiles.
- **Claude-specific, not reusable:** CLI flags that remove all native tools (`stream.ts:90-122`), the `claudecode/toolUseId` admission check, the static model list.

## 5. Licensing

T3 Code's `LICENSE` is MIT ("Copyright (c) 2026 T3 Tools Inc."), the FSF's Expat license, "compatible with the GNU GPL" ([FSF list](https://www.gnu.org/licenses/license-list.html#Expat)); AGPLv3 is GPLv3 plus §13. MIT code can be adapted into this AGPL-3.0-only project if T3's copyright and permission notice travel with each copied or substantially adapted file. Not legal advice.

## Options

1. **Adapt amosblomqvist/learnharness#1045** and fix its gaps. agy owns the loop (the permitted pattern), no app-side Google credentials, applies cleanly to our base. Cost: moderate; tutor quality under agy's coding-agent prompt is unknown.
2. **Generic ACP provider**: an ACP client plus the existing MCP bridge, with Antigravity as its first agent, borrowing #1045 and T3 Code (with MIT notice). Unlocks Gemini, OpenCode, Kiro and Codex as well. Cost: highest, but one design for all.
3. **Adapt amosblomqvist/learnharness#761.** Most complete UI and safeguards, but LearnHarness's loop drives agy (gray under clause (b)), app-mediated sign-in, 22k lines and a 125-commit rebase.
4. **Wait for upstream.** No cost now; seven competing PRs and no review suggest a long wait, and a later upstream design could conflict with fork work.

## Recommendation

Option 2, built in steps: start from #1045's agy-owns-the-loop design with #761's permission safeguards, keep the ACP client agent-neutral, and ship Antigravity first. Avoid #259 and anything that handles Google tokens.

## Open questions

- Does a tutor work well when agy owns the loop with an appended prompt, given LearnHarness's strict tool protocol (probe, plan, quiz)? Needs a prototype.
- Which models agy offers to a non-IDE ACP client: Google's guide says third-party models are offered to JetBrains, Zed and Xcode, while T3 Code's comment says agy 1.5.1 offers every model to every ACP client.
- Can a custom `--agent` or `--sandbox` shrink agy's toolset, so native reads and web search can't run unasked?
- Background helper roles (research, extraction) run outside a conversation; does that count as "calling it as a tool or subagent from another harness" (permitted) or as an "inference backend" (forbidden)?
- Google records Interactions to improve its products unless the learner opts out in settings; learners should be told.
- Upstream has moved ahead (about 48 commits, v0.8.0) since our base; see the fork-sync ticket.
