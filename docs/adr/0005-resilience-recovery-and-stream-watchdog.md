# ADR 0005: Startup Job Recovery, Foreground Stream Stall Watchdog, and Unhandled Rejection Guard

- **Status:** Accepted
- **Date:** 2026-12-08
- **Issue:** https://github.com/rinopatrick/learnharness/issues/7

## Decision

1. **Automatic startup job & probe-handoff recovery (`instrumentation.ts`, `src/server/jobs.ts`)**
   - At server boot (`NEXT_RUNTIME === "nodejs"`, skipped when `NODE_ENV === "test"`), after `initializePlugins()` and loading `src/server/chat-handler.ts` (so `setPluginJobRecovery`, `setTurnRunner`, and `setJobRespawn` are all wired), run `recoverJobsAtStartup()` once per server process inside a `try/catch`.
   - `recoverJobsAtStartup()` restores orphaned probe handoffs (`restoreProbeHandoff`), restores pending job deliveries (`restorePendingDeliveries`), triggers recovery for orphaned `running` plugin jobs, and re-spawns orphaned `running` builtin sub-agent jobs (`recoverStaleJobs({ bypassThrottle: true })`) without waiting for a client `/api/jobs` poll.
   - Respects all existing safety gates (`automaticFollowUpAllowed` consent checks for subscription providers, dismissal pause, question-recovery pause, and liveness checks so live computations are never duplicated).
   - Keep the existing throttled `recoverStaleJobs()` call in `listJobs()` (`/api/jobs`) intact as a secondary safety net.

2. **Foreground stream inactivity stall watchdog (`src/server/pi/ui-stream.ts`, `src/server/chat-handler.ts`)**
   - Add a **120-second** (`DEFAULT_STREAM_STALL_TIMEOUT_MS = 120_000`) inactivity watchdog for foreground turns (`teacher`, `prober`, `practice`) only, configurable via `LH_STREAM_STALL_TIMEOUT_MS` (`0` disables).
   - The timer resets on every model/stream event and **pauses completely while any tool is executing** (`tool_execution_start` → `tool_execution_end`), so long-running tool calls (e.g., learner questions, sub-agent waits, PDF renders) never trip the model watchdog.
   - When the inactivity window elapses:
     - Abort the stalled provider request without marking it as a manual learner Stop (`sawAbort` stays `false`).
     - Persist and stream an assistant failure (`stopReason: "error"`) with a learner-facing timeout message (`"The model stopped responding (no output for 2 minutes). Click Retry to try again."`) so the existing Retry affordance (`#110`) appears immediately.
     - Include a `stallGraceMs` fallback (default `5_000ms`) to force clean settlement if a provider ignores `AbortSignal`.
   - Deliberate learner **Stop** (`handle.abort()`) clears all watchdog timers and preserves `stopReason: "aborted"` (never rewritten into a timeout error).
   - Background sub-agent loops (`src/agent/subagents/runner.ts`) do **not** get this foreground watchdog.

3. **Process-level `unhandledRejection` guard (`src/server/process-guards.ts`, `instrumentation.ts`)**
   - Install a single idempotent (`globalThis`-guarded) `process.on("unhandledRejection")` listener at server startup (skipped when `NODE_ENV === "test"` unless forced in tests).
   - Format rejections safely: log `Error` `name`, `message`, and `stack` (clamped to bounded length) or primitive string values, and emit only `[non-Error rejection: <type>]` for arbitrary objects so credentials/headers/OAuth payloads are never serialized to logs. Prevents Node 24 from crashing the whole server on fire-and-forget async errors (`void pump(...)`, `void jobRunner.runJob(...)`).

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Path | Rationale |
| --- | --- | --- |
| Startup job & probe-handoff recovery (`recoverJobsAtStartup` + `instrumentation.ts`) | **Upstream Discussion first** | Changes startup behavior / background lifecycle semantics (`CONTRIBUTING.md`). |
| Process-level `unhandledRejection` server guard (`src/server/process-guards.ts`) | **Upstream Discussion first** | Changes Node process failure semantics on unhandled async errors. |
| Foreground 120s stream stall watchdog (`ui-stream.ts`, `chat-handler.ts`) | **Fork-only** | Explicitly contradicts upstream's documented ruling (`src/server/jobs.ts:761`: *"a hung first model call stays honestly running until END kills it"*). |
| `docs/adr/0005-resilience-recovery-and-stream-watchdog.md` | **Fork-only** | Fork ADR documentation. |
