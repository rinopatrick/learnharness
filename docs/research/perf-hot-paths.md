# Hot-Path Performance Measurements on a Large Synthetic Profile

Research note for [Issue #8](https://github.com/rinopatrick/learnharness/issues/8), unblocking performance prioritization in [Issue #9](https://github.com/rinopatrick/learnharness/issues/9).

**Reproducibility script:** [scripts/bench-hot-paths.tsx](../../scripts/bench-hot-paths.tsx)

## Isolation Guarantee

The benchmark overrides `LH_DATA_DIR`, `LH_AUTH_FILE`, `HOME`, and `USERPROFILE` to a fresh directory under `os.tmpdir()` (`lh-perf-bench-*`) **before** dynamically importing `src/server/*` and `src/store/*`. Real user data is never read or modified, no network requests or real LLM providers are invoked (`@earendil-works/pi-ai` faux engine + local `fetch` mocks), and the temporary directory is deleted in `finally` on exit.

## Machine & Synthetic Profile

Measured on a clean end-to-end run (`NODE_ENV=test npx tsx scripts/bench-hot-paths.tsx`, exit code `0`):

- **OS:** `win32 10.0.26300 (x64)`
- **CPU:** `AMD RYZEN AI MAX+ 395 w/ Radeon 8060S` (32 logical cores)
- **RAM:** `55.6 GB`
- **Node:** `v26.12.1`
- **Fixture populate time:** `1,548.48 ms`

### Synthetic dataset breakdown

| Store | Files | Disk Size | Contents |
| --- | ---: | ---: | --- |
| `data/chats` | 300 | `29.85 MB` (`31,298,783` bytes) | 60 sessions with 2–3 inline `imageSnapshots` (~150 KB base64 each; session 1 has 3 snapshots totaling ~450 KB raw base64 overhead in a `465.4 KB` JSON file), 100 sessions with 2–4 `extractions` runs, sessions `2..298` with 20–80 messages, and session `299` with 200 rich messages (prose, `$...$` / `$$...$$` LaTeX, fenced TS code, thinking blocks, quiz tool calls & answered `toolResult`s) |
| `data/graph` | 5 | `2.57 MB` (`2,691,940` bytes) | `format.json`, `nodes.jsonl` (5,000 nodes + 1,500 merge/link lines = 6,500 lines), `chains.jsonl` (2,500 chains; `graphView` yields `4,168` derived edges), `sessions.jsonl` (300 checkpoints), `coverage.jsonl` (2,000 entries) |
| `data/jobs` | 2,000 | `0.70 MB` (`736,280` bytes) | 2,000 completed job JSON files distributed round-robin across the 300 chats (~6–7 per chat) |

## Measured Results

### Benchmarks 1–4 and 6

| Benchmark | Cold | Median | P95 | Min / Max | Observed I/O & Structural Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| **1a. `chatStore.listChats` (300 chats)** | `415.65 ms` | `333.43 ms` | `358.20 ms` | `323.09 ms` / `358.20 ms` | Synchronously reads & parses all `300` chat JSON files (`29.85 MB`) to compute summaries |
| **1b. `GET /api/chats` (300 chats)** | `339.85 ms` | `328.29 ms` | `388.44 ms` | `324.84 ms` / `388.44 ms` | `listChats` + in-memory turn/compaction liveness overlay |
| **2. `graphCosts` (300 chats, 100 w/ extractions)** | `790.52 ms` | `763.11 ms` | `890.94 ms` | `745.29 ms` / `890.94 ms` | `1` `listChats()` + `300` `getChat()` calls per invocation (~`2N` = `600` full JSON parses) |
| **3a. `getGraph` (5k nodes, 2.5k chains)** | `36.95 ms` | `28.29 ms` | `30.75 ms` | `22.58 ms` / `30.75 ms` | Reads & merges `nodes.jsonl` + `chains.jsonl` per call |
| **3b. `graphView` (5k nodes + sessions)** | `374.73 ms` | `363.64 ms` | `365.56 ms` | `349.48 ms` / `365.56 ms` | `getGraph` + resolves chat titles via `getChat` per unique provenance `sourceId` (`4,168` edges) |
| **4a. `jobStore.listJobs` (1 chat, 2k dir)** | `1,361.57 ms` | `1,384.35 ms` | `1,442.68 ms` | `1,310.99 ms` / `1,442.68 ms` | Scans and parses all `2,000` files in `data/jobs/` to return `7` matching jobs |
| **4b. `recoverStaleJobs({ bypassThrottle: true })`** *(1 run)* | `465,854.00 ms` | `465,854.00 ms` | `465,854.00 ms` | `465,854.00 ms` / `465,854.00 ms` | **7m 45.9s synchronous sweep:** calls `listJobs` `300` times (~`600,000` synchronous job JSON reads per sweep) |
| **6a. `projectView` (200 raw msgs -> 100 view msgs)** | `2.24 ms` | `0.59 ms` | `0.74 ms` | `0.45 ms` / `0.74 ms` | Pure core projection (`11` iterations) |
| **6b. SSR `renderToString(<Chat />)` (200 msgs)** | `1,061.31 ms` | `621.28 ms` | `739.65 ms` | `563.40 ms` / `739.65 ms` | Produces `1,259.9 KB` (`1,290,105` bytes) HTML |
| **6c. `linkedom` mount `<Chat />` (200 msgs)** | `1,852.64 ms` | `1,852.64 ms` | `1,852.64 ms` | `1,852.64 ms` / `1,852.64 ms` | `19,288` DOM nodes mounted on initial render |
| **6d. Stream chunk update (200 settled msgs)** | `71.81 ms` | `70.65 ms` | `263.03 ms` | `65.38 ms` / `263.03 ms` | `10` `message_update` frames on message `#201` while 200 prior messages stay mounted |

### Benchmark 5: One Foreground Turn Store Reads & Writes (`handleChatRequest`, faux engine)

| Scenario | Chat JSON Size | Total Turn Time | Total Store I/O | `getChat` Calls (Time) | `saveMessages` Calls (Time) | `appendTurnUsage` Calls (Time) |
| --- | ---: | ---: | ---: | --- | --- | --- |
| **5a. `turnPlain` (40 msgs, no `imageSnapshots`)** | `24.8 KB` | `1,779.27 ms` | `33.19 ms` | `9` (`11.21 ms`) | `2` (`14.51 ms`) | `1` (`7.47 ms`) |
| **5b. `turnImages` (40 msgs + ~450 KB `imageSnapshots`)** | `465.4 KB` | `1,673.76 ms` | `45.45 ms` | `9` (`15.44 ms`) | `2` (`20.85 ms`) | `1` (`9.15 ms`) |

## Ranked Findings for Issue #9

1. **`recoverStaleJobs` is an O(sessions × jobs) event-loop catastrophe (~465.9 seconds / 7m 46s):**
   Because `recoverStaleJobs` iterates every chat (`300`) and calls `jobStore.listJobs(chatId)`, and `listJobs` reads every file in `data/jobs/` (`2,000`), a single sweep performs ~**600,000 synchronous file opens/reads/parses** on Windows NTFS. While it runs (on startup and periodically during `/api/jobs` polls once the 30s throttle expires), the entire Node server event loop is frozen. Replacing per-chat calls with a single directory scan (`O(jobs)`) or a lightweight index drops ~600,000 reads to `2,000` (matching Benchmark 4a's ~1.36 s — a ~340× reduction even before indexing).
2. **`jobStore.listJobs` full-directory scan (~1.38 seconds per call):**
   Fetching jobs for a single active chat reads every unrelated job file (`2,000` reads -> `7` results). On Windows NTFS, `~1.38 s` per uncached call stalls job polling routes when directories accumulate history. A lightweight index, per-chat subdirectory, or mtime/in-memory cache eliminates O(total jobs) work per poll.
3. **Long transcript rendering & streaming jank in `<Chat>` (~1.85 s mount, ~70.7 ms median / 263 ms p95 per streamed token frame):**
   While pure `projectView` takes only `0.59 ms`, mounting the 200-message transcript builds `19,288` DOM nodes in `1,852.64 ms`, SSR takes `621.28 ms` median (`1,061.31 ms` cold, `1.26 MB` HTML), and updating active streaming message `#201` takes **`70.65 ms` median** (worst sample `263.03 ms`, even with `65.38 ms` minimum) because `components/chat.tsx` maps/re-evaluates the entire message list without `React.memo` isolation or virtualization. At `70+ ms` per frame, streaming above ~14 Hz exceeds the `16.6 ms` (60 fps) frame budget by >4×.
4. **`graphCosts` (`~763 ms`), `graphView` (`~364 ms`), and `listChats` / `GET /api/chats` (`~330 ms`) re-parse full session JSONs synchronously:**
   - `graphCosts` performs ~`2N` full chat parses (`300` via `listChats` + `300` via `getChat`) to aggregate `extractions` metadata (`763.11 ms` median).
   - `graphView` spends only `~28 ms` reading & merging all `5,000` nodes and `2,500` chains (`getGraph`), then spends ~`335 ms` resolving session titles/views via `getChat` across provenance sources (`363.64 ms` median).
   - `listChats` parses all `29.85 MB` of `data/chats/*.json` synchronously (`333.43 ms` median) despite only needing lightweight metadata/summaries (excluding `messages` prose and `imageSnapshots` blobs). Notice that splitting metadata from heavy message/image payloads or keeping a cached summary index collapses 1a, 1b, 2, and 3b together.
5. **Per-turn `chatStore` amplification (`9 × getChat` + `2 × saveMessages` + `1 × appendTurnUsage`):**
   Measured store I/O for a 40-message turn stays modest on fast local NVMe (`33.19 ms` plain at `24.8 KB`, `45.45 ms` with ~450 KB `imageSnapshots` at `465.4 KB`), and wait times inside `handleChatRequest` (~1.67–1.78 s total turn) are dominated outside those three store methods at 40 messages. However, `9` separate `getChat` parses and `3` full-record atomic write+backup cycles per turn mean storage I/O scales linearly with session size (`imageSnapshots` base64 blobs are re-serialized 3 times per turn). Deduplicating per-turn reads or externalizing `imageSnapshots` prevents degradation on multi-megabyte image-heavy sessions.

## Reproduction

```bash
NODE_ENV=test npx tsx scripts/bench-hot-paths.tsx
```

All synthetic fixtures are created inside an isolated `os.tmpdir()` directory (`lh-perf-bench-*`) and removed on completion.
