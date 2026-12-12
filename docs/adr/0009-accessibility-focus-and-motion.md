# ADR 0009: Accessibility — Visible Focus Rings, Shimmer Reduced Motion, and Tab Navigation

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** https://github.com/rinopatrick/learnharness/issues/15

## Context

Issue #15 evaluated whether the fork should restore native keyboard `Tab` / `Shift+Tab` navigation, restore visible focus indicators, and ensure animated indicators respect `prefers-reduced-motion`. Inspection of `main` and `amosblomqvist/learnharness` (main, open PRs, and open issues on `2026-12-11`) identified three independent dimensions:

1. **Unlayered focus outline suppression (`app/globals.css`) and unstyled Settings controls (`components/settings/controls.tsx`):**
   - `app/globals.css` enforced an unlayered `*:focus, *:focus-visible { outline: none; }` ("the no-ring law", upstream owner ruling `2026-10-01`) to stop clicked controls from showing a focus ring when subsequent keys (such as quiz arrow keys) were pressed. Because the rule sat outside `@layer`, it also overrode Tailwind `@layer utilities` focus classes across the app.
   - Meanwhile, `Button`, `Input`, `Textarea`, composers, and modal frames (`tabIndex={-1}`) already specify `outline-none` with custom `focus-visible:ring-*` or `focus-within` borders, whereas `ThinSelect` and `CommitInput` in `components/settings/controls.tsx` used `outline-none` with no replacement focus indicator.
2. **Unbounded animation in `Shimmer` (`components/ai-elements/shimmer.tsx`):**
   - Existing CSS animations (`.braille-frame`, `.settings-dialog-pop`, `.graph-chrome-fade-in`, `.lh-card-enter`) and `components/citation-source.ts` already honor `prefers-reduced-motion: reduce`, whereas `Shimmer` ran an infinite `motion/react` `backgroundPosition` loop unconditionally.
3. **Global `Tab` / `Shift+Tab` interception (`components/interaction-layers.tsx`, `components/keyboard-shortcuts.tsx`, `components/field-cycle.ts`, `docs/dialog-overlay-contract.md`):**
   - Native `Tab` / `Shift+Tab` traversal is disabled app-wide so plain `Tab` cycles active surface fields / question-dock rows and `Shift+Tab` cycles thinking levels, pinned by `docs/dialog-overlay-contract.md` and multiple keyboard test suites.

Related active upstream PRs (`amosblomqvist/learnharness#1151`, `#1279`, and `#1280` fixing `#1272`) address `aria-label` coverage, closed sidebar `inert`, and focus retention in `HostDialog` / `Toggle` switches; none overlap with these three items.

## Decision

Implement the accessibility improvements in one focused PR on the fork (`Closes #15`) while preserving upstream's keyboard `Tab` / `Shift+Tab` contract:

1. **Restore `:focus-visible` outline (`app/globals.css`, `components/settings/controls.tsx`):**
   - Replace unlayered `*:focus, *:focus-visible { outline: none; }` in `app/globals.css` with a `@layer base` rule:
     - `*:focus:not(:focus-visible) { outline: none; }`
     - `*:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }`
   - Keep dropdown menu rows (`[data-lh-menu-options] button` and `[role="menu"] [role="menuitem"]`) on their accent-fill focus indicator by adding `outline: none;` to their `:focus-visible` rule.
   - Leave custom controls that already combine `outline-none` with their own `focus-visible` / `focus-within` indicators untouched so `@layer utilities` overrides `@layer base` cleanly without double rings.
   - Add `focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50` to `ThinSelect` and `CommitInput` in `components/settings/controls.tsx`.
   - **Trade-off vs upstream's no-ring law:** Pointer clicks do not show a focus ring, and clicked elements are not blurred programmatically (preserving `components/enter-submits.ts` and assistive technology focus behavior). Under standard browser `:focus-visible` semantics, pressing a key while a pointer-clicked element still holds focus will show the `:focus-visible` ring on that element.

2. **Honor `prefers-reduced-motion: reduce` in `Shimmer` (`components/ai-elements/shimmer.tsx`):**
   - Implement an SSR-safe `useSyncExternalStore` hook (`usePrefersReducedMotion`) subscribing to `window.matchMedia("(prefers-reduced-motion: reduce)")` `"change"` events rather than `motion/react`'s `useReducedMotion()` (whose module-level singleton cache does not react to live OS preference toggles and emits dev warnings).
   - Call `usePrefersReducedMotion()` and `useMemo` unconditionally to preserve React hook ordering across live toggles.
   - When `prefers-reduced-motion: reduce` matches, render the target element with static `text-muted-foreground` and no `motion/react` animation loop or gradient transparency; otherwise render the animated `<MotionComponent>` unchanged.

3. **Keep upstream `Tab` / `Shift+Tab` contract unchanged:**
   - Do not modify `components/interaction-layers.tsx`, `components/keyboard-shortcuts.tsx`, `components/field-cycle.ts`, or `docs/dialog-overlay-contract.md`.

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| `Shimmer` reduced-motion support (`components/ai-elements/shimmer.tsx` + tests) | **Direct upstream PR candidate** | Bug fix matching existing `prefers-reduced-motion` handling in `app/globals.css`, `BrailleSpinner`, and `citation-source.ts`, with zero design conflict. |
| `:focus-visible` outline restoration & `ThinSelect`/`CommitInput` focus rings (`app/globals.css`, `components/settings/controls.tsx` + tests) | **Upstream Discussion first** (or **Fork-only**) | Reverses upstream owner's `2026-10-01` "no-ring law" in favor of keyboard focus visibility. |
| `Tab` / `Shift+Tab` navigation contract | **Aligned with upstream** | Left unchanged; respects upstream's `docs/dialog-overlay-contract.md` and `Shift+Tab` thinking-cycle bindings. |
| `docs/adr/0009-accessibility-focus-and-motion.md` | **Fork-only** | Fork ADR documentation. |
