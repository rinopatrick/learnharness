# ADR 0006: Performance Priorities and Targets

- **Status:** Accepted
- **Date:** 2026-12-08
- **Issue:** https://github.com/rinopatrick/learnharness/issues/9
- **Baseline Research:** https://github.com/rinopatrick/learnharness/issues/8 ([`research/perf-hot-paths`](https://github.com/rinopatrick/learnharness/blob/research/perf-hot-paths/docs/research/perf-hot-paths.md))

## Baseline (#8)

Measured on an isolated synthetic data profile (`300` chats / `29.85 MB`, `5k` nodes / `2.5k` chains, `2k` job files):

| Area / Operation | Measured Baseline | Notes |
| --- | --- | --- |
| `recoverStaleJobs()` | `465,854.00 ms` (~`465.9 s`) | `300` `listJobs()` calls => ~`600,000` job file reads per sweep |
| `jobStore.listJobs()` | `1,384.35 ms` median (`1,361.57 ms` cold) | Reads all `2,000` files for `7` hits |
| `<Chat>` `streamChunkUpdate200` | `70.65 ms` median (`71.81 ms` cold, `263.03 ms` p95, `min 65.38 ms`, `max 263.03 ms`) | `linkedom`, `200` raw / `100` view messages (initial mount: `1,852.64 ms`) |
| `chatStore.listChats()` / `GET /api/chats` | `333.43 ms` median (`415.65 ms` cold) / `328.29 ms` median | Re-reads all chat JSON files |
| `graphCosts()` | `763.11 ms` median | `1` `listChats()` + `300` `getChat()` = ~`2N` parses |
| `getGraph()` / `graphView()` | `28.29 ms` median / `363.64 ms` median | `4,168` derived edges |
| Per-turn store I/O (`turnPlain` vs `turnImages`) | `33.19 ms` (`24.8 KB`) vs `45.45 ms` (`465.4 KB` / ~`450 KB` snapshots) | Both perform `9 × getChat` + `2 × saveMessages` + `1 × appendTurnUsage` |

## Decision

Adopt **three ordered, migration-free in-memory waves** (zero on-disk storage format changes):

1. **P0 — `jobStore` single-scan + `(mtimeMs, size)` cache** ([#37](https://github.com/rinopatrick/learnharness/issues/37))
   - **Scope:** `src/core/ports.ts`, `src/store/jobs.ts`, `src/server/jobs.ts`, `src/server/observability.ts`.
   - **Design:** Rewrite multi-session job sweeps (`recoverStaleJobs`, `activityFeed`, recovery) to scan `data/jobs` once across sessions, and add an `(mtimeMs, size)`-validated in-memory cache in `src/store/jobs.ts` returning shallow copies with invalidation on writes and deletes. Preserve existing on-disk `data/jobs` format.
   - **Targets (#8 synthetic profile):** `recoverStaleJobs() < 2 s` cold / `< 5 ms` warm; `jobStore.listJobs() < 5 ms` warm.

2. **P1 — Memoize settled transcript rows in `components/chat.tsx`** ([#38](https://github.com/rinopatrick/learnharness/issues/38))
   - **Scope:** `components/chat.tsx`.
   - **Design:** Wrap settled transcript rows (`<SubagentSteerCard>`, `<PhaseDivider>`, marker cards, and settled message bubbles) in `React.memo` so streaming `message_update` frames do not re-render earlier rows, while preserving Find-in-chat, disclosure state, text selection, and streaming behavior.
   - **Target (#8 synthetic profile):** `streamChunkUpdate200 < 16 ms` median (within the 60 fps frame budget; initial mount virtualization deferred).
   - **Amended 2026-12-26:** upstream now draws the transcript through `renderTranscriptFlow`, which replaced the memoized row component. Settled rows are reused by `components/transcript-group-cache.ts` instead. Measured on the same benchmark: `57 ms` median without reuse, `9-11 ms` with it.

3. **P2 — Store `(mtimeMs, size)` caches + `getGraph()` memoization on `graphRevision()`** ([#39](https://github.com/rinopatrick/learnharness/issues/39))
   - **Scope:** `src/store/chats.ts`, `src/server/graph.ts`, `src/store/graph.ts`, `src/core/graph.ts`.
   - **Design:** Cache `ChatSummary` in `src/store/chats.ts` (`listChats`), extraction runs and negative hits in `src/server/graph.ts` (`graphCosts`), and parsed JSONL ledgers (`nodes`, `chains`, `sessions`, `coverage`), positions, and sources in `src/store/graph.ts` validated by `(mtimeMs, size)` (shallow copies + write invalidation); memoize `getGraph()` in `src/core/graph.ts` keyed on `graphRevision()`. Zero storage format changes.
   - **Targets (#8 synthetic profile):** `listChats()`, `graphCosts()`, `getGraph()`, and `graphView() < 5 ms` warm; eliminate the ~`2N` cold parses on `graphCosts()`.

### Explicitly Deferred

- **Externalizing `imageSnapshots` out of chat JSON into separate sha256 files:** Measured delta on `#8` was small (`33.19 ms` `turnPlain` vs `45.45 ms` `turnImages`), changes the storage format, and has no open upstream PR.
- **`next/dynamic` client bundle splitting** (`d3`, `dagre`, `KaTeX`, `Streamdown`, `Pele`): Deferred pending standalone bundle measurement or upstream PRs (`#877`, `#886`, `#888`, `#890`).
- **Transcript virtualization / progressive history (`#704`, `#1088`):** Deferred beyond P1's settled-row `React.memo`.

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| P1: Settled-row `React.memo` in `components/chat.tsx` ([#38](https://github.com/rinopatrick/learnharness/issues/38)) | **Direct upstream PR candidate** | Self-contained performance win with no competing open upstream PR. |
| P2 subset: `getGraph()` memoization on `graphRevision()` (`src/core/graph.ts`) | **Direct upstream PR candidate** | Self-contained memoization on top of `graphRevision()` without competing upstream overlap. |
| P0: `jobStore` single-scan + `(mtimeMs, size)` cache ([#37](https://github.com/rinopatrick/learnharness/issues/37)) | **Align with upstream; offer only if not superseded** | Open upstream PRs `#1085` and `#882` target these paths; implement merge-compatibly in fork without waiting on upstream merges. |
| P2 subset: Store `(mtimeMs, size)` / `graphCosts` caches (`chats.ts`, `graph.ts`) | **Align with upstream; offer only if not superseded** | Open upstream PRs `#869`, `#874`, and `#872` target these paths; implement merge-compatibly in fork without waiting on upstream merges. |
| `docs/adr/0006-performance-priorities.md` | **Fork-only** | Fork ADR documentation. |
