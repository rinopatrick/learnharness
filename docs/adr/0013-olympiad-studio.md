# ADR 0013: Olympiad Studio as a Separate Multi-Track Core Plugin

- **Status:** Accepted
- **Date:** 2026-12-22
- **Issue:** https://github.com/rinopatrick/learnharness/issues/53

## Context

Training for international STEM olympiads (**IMO**, **IPhO**, **IOI**, **IAIO**) requires long-horizon **search training** (multi-hour concealed-path exploration, multi-path proof/derivation critique, partial marking schemes, and track-specific verification) plus syllabus-level mastery tracking.

Both requirements deliberately conflict with core LearnHarness invariants:
- Core **Practice** ([src/agent/prompts/practice/10-doctrine.md](../../src/agent/prompts/practice/10-doctrine.md#L23)) explicitly rejects *"search training"* and targets dense, short retrieval problems (~85% success per retrieval event) against one pre-committed `modelSolution`.
- The core **Knowledge graph** ([GLOSSARY.md](../../GLOSSARY.md)) stores world-facing **Propositions** and **Chains**, never learner mastery ratings or attempt histories.
- Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md), fork-specific workflows must minimize core file modifications to keep `upstream/main` merges clean.

## Decision

Build **Olympiad Studio** (`olympiad-studio`) as one fork Core **Plugin** (`plugins/olympiad-studio/`, registered in `core-plugins.json`) rather than altering core **Teach**, **Practice**, **Knowledge graph**, or **Study routine**:

1. **One plugin, four data-driven Tracks (`IMO`, `IPhO`, `IOI`, `IAIO`):**
   - Share one core engine across **Tracks** with pluggable track profiles for syllabus trees, workspace media, and evaluation contracts.
   - Deliver in two phases over one unified 4-track schema: **Phase 1** covers Core Engine + **IMO** & **IPhO**; **Phase 2** adds **IOI** & **IAIO** execution runners and multi-task Mock Contest mode.
2. **Plugin-owned Managed Agent (`ctx.agents`) + explicit handoffs:**
   - Run a dedicated Search Training agent via `PluginAgentService` (`ctx.agents`) with its own prompts and tools, leaving core **Practice** untouched.
   - Read core **Knowledge graph** and **Sessions** strictly read-only (`ctx.learning`), and dispatch foundational gaps back to native **Teach** or **Practice** via `ctx.app.openDraft({ mode, text })`.
   - Phase 1 stays standalone in the sidebar with zero coupling to `src/core/study-schedule.ts`.
3. **Four-stage Attempt loop & Attempt lifecycle:**
   - Every **Task** runs through: **(1) Solo Attempt** (persisted Pause/Resume timer tracking `activeTime` vs `wallTime`, plus optional Strict Timed mode; AI silent unless invoked) → **(2) Staged Hints** (`H1`–`H4`, gated by learner logging at least one tried observation/dead-end) → **(3) Rubric Critique** (IMO `0–7`, IPhO per-subpart + Error Carried Forward, IOI per-test local timer + complexity audit, IAIO ML theory rubric + local eval metric) → **(4) Post-mortem & Dispatch** (error taxonomy + `openDraft` handoff).
   - Official reference solutions/marking schemes stay behind an explicit two-step **Spoiler Lock**; viewing the solution tags subsequent runs on that **Task** as `re-attempt (after solution)` separately from `blind solo` stats.
4. **Progression ladder (`Tier` `T1`–`T5`), Diagnostic Placement & split Task provenance:**
   - Every **Task** and syllabus node carries a **`Tier`** (`T1` Foundation/Warm-up, `T2` Bridge, `T3` National, `T4` International Entry, `T5` International Peak) with tier-appropriate solo time budgets (10–25 min at `T1` up to 2–4.5 hr at `T5`) and readiness signals deciding whether to drop to **Teach** / lower **Tier**, stay, or promote.
   - Each **Track** offers a **Diagnostic Placement** flow (3–5 short checks starting from `T1`) to place the learner's initial **Tier** per syllabus branch and route directly to **Teach** drafts for missing foundations or a first `T1`/`T2` **Task**.
   - **Split provenance rule:** `T1`–`T2` accept general brain-sharpening/textbook imports plus an optional **Generate Warm-up Task** action (verified via Python/SymPy when applicable and tagged `AI-generated`); `T3`–`T5` require curated external archives so international-grade rigor stays authentic.
5. **Anti-hallucination grounding & opt-in local verification:**
   - Imported **Tasks** (Markdown/PDF + optional diagram images + optional hidden reference solution/rubric + optional local IOI testdata / IAIO workspace path) are parsed via background worker with automatic spoiler lock.
   - **Tasks** imported without an official solution are allowed with a visible `Ungrounded (AI-derived)` badge and a mandatory agent pre-solve pass before hinting or scoring.
   - **AI Local Verifier** tools (`python`/SymPy/NumPy/PyTorch, `g++`) are **opt-in in Plugin Settings (default OFF)** with user-configured runtime paths, `confirm` vs `auto` execution mode, and strict timeout/output caps, matching the non-sandboxed local-code threat model in [ADR 0004](./0004-security-hardening.md) and `coding-questions`.
6. **Plugin-owned Syllabus Tree, Attempt Ledger & model routing:**
   - Persist an editable 4-track seed **Syllabus Tree**, **Attempt** history, and error taxonomy exclusively under `core-plugin-data/olympiad-studio/`, cross-referencing core **Propositions** read-only.
   - Default model routing follows the host's three **Slots** (`strong` for Coach/Critique, `cheap` for Parser/Metadata, `vision` for handwritten photos/PDF diagrams) with optional overrides in Plugin Settings.

## Considered Options

- **Extend core `Practice` via `registerProblemType`:** Rejected. Inherits `10-doctrine.md`'s anti-search-training rules, single-problem active gate, and single `modelSolution` reveal contract; cannot model multi-hour pause/resume solo attempts, staged hint gating, or multi-subpart ECF/0–7 rubrics without mutating core `Practice`.
- **Community plugin only:** Rejected. Matches the fork Core Plugin convention established by `interactive-learning` ([ADR 0012](./0012-interactive-learning.md)) — avoids requiring Restricted Mode opt-in while touching only one line in `core-plugins.json`.
- **Require official solution on every import:** Rejected. Blocks fresh/textbook **Tasks** that lack official marking schemes; explicit `Ungrounded` labeling + pre-solve verification preserves transparency without blocking search training.

## Consequences

- Core **Teach**, **Practice**, **Knowledge graph**, and **Study routine** remain untouched and conflict-free across `upstream/main` syncs.
- Because `ctx.documents.toMarkdown` has no OCR and app CSP restricts images to `img-src 'self' data:` ([ADR 0004](./0004-security-hardening.md)), diagram/handwriting ingestion uses `data:`/`'self'` image transport and passes vision inputs via agent tools or `ctx.inference` rather than relying on text-only `ctx.agents.send`.
- Local timing for **IOI** and local metric evaluation for **IAIO** are explicitly labeled as local estimates, never sandboxed Online Judge verdicts.

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md): **Fork-only** (`docs/adr/0013-olympiad-studio.md`, `core-plugins.json` entry, and `plugins/olympiad-studio/`).
