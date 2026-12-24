# Interactive Learning implementation plan

**Approved for implementation · 2026-12-15**
[ADR 0012](adr/0012-interactive-learning.md) records the approved product scope. These steps form one complete first phase.

## What the learner can do

Open **Modules** in the Electron app, try the built-in double-slit experiment, or search for a question. The same field finds existing work and starts a new request. An eligible request produces an inspectable 3D draft. A question without enough support can continue in Teach. Only the learner can send a message. Ordinary startup still opens Home.

All six acceptance scenarios in [ADR 0012](adr/0012-interactive-learning.md#phase-one) must pass, including external links on an installed desktop build.

## 1. Package one Core plugin, disabled by default

- Create `plugins/interactive-learning/` following the [Drawing Pad project](../plugins/drawing-pad/package.json) and its [build script](../plugins/drawing-pad/scripts/build.mjs). Include a manifest, local lockfile, generated SDK types, frontend, backend, scoped styles, licenses and tests. Use TypeScript and esbuild. Bundle the proposed Three.js renderer inside the plugin so it works offline. Keep the host dependency list unchanged.
- Add `interactive-learning` to [core-plugins.json](../core-plugins.json). [Setup](../scripts/setup-plugins.mjs) discovers source projects and [the Core build](../scripts/build-core-plugins.mjs) stages their distributions. Never edit generated `core-plugins/` by hand. Update the exact package assertion in [desktop-payload.test.ts](../tests/desktop-payload.test.ts) and the [architecture guide](plugin-architecture.md). The offline authoring examples have a separate list.
- Keep plugin code, physics, recommendation logic and writable records out of the host. Use `ctx.call` and `ctx.handle` over the [existing JSON transport](../app/api/plugins/%5Bid%5D/call/route.ts). No new database, graph writes, agent tools, or package installation for generated modules.

## 2. Connect the launcher and experiment view

| Surface | Host responsibility | Plugin responsibility |
| --- | --- | --- |
| Sidebar and `/modules` | Add a host link beside the existing learning actions in [sidebar.tsx](../components/sidebar.tsx) and a new App Router page. Check the Electron preload bridge after hydration. | When enabled, show the shelf, search, recommendations and collection using LearnHarness theme and typography. |
| Plugin unavailable | Distinguish loading, disabled, and failed states. Disabled opens **Settings → Core plugins** on request. Never enable automatically. | Do no work while disabled. |
| `/plugins/interactive-learning/explore?moduleId=…` | Keep the existing plugin frame, settings, surfaces and navigation. Check the desktop boundary on direct visits too. | Resolve one module, restore its own progress and mount its scene. Offer a way back to Modules for unknown IDs. |

Add `app/modules/page.tsx` with a client shell that reads the current plugin snapshot. Check Core origin, enabled state and view registration before mounting. Use [PluginMountPoint](../components/plugins.tsx) for the enabled launcher and the same registered `explore` view for all module IDs. Its mount can distinguish the host launcher by `ctx.app.pathname()`. In a standalone browser hide the entry and withhold both mounts, even on a direct URL. Packaging is shared with web builds, so a hidden link alone is insufficient.

[PluginFrontendManager](../components/plugin-manager.ts) currently treats the view ID as a single path segment. Propose an optional query argument to `ctx.app.openView` for navigation within the calling plugin. Encode the ID with `pluginViewPath` and query values with `URLSearchParams`. Preserve existing one-argument behavior. For this route, await the [page's](../app/plugins/%5BpluginId%5D/%5BviewId%5D/page.tsx) asynchronous `searchParams`. Reject missing, repeated or invalid IDs. Include module identity in the [mount key](../components/plugin-view.tsx) so a query-only change disposes the old experiment. Keep pathname comparisons independent of the query. Test Back, Forward and reload with two different drafts.

## 3. Open a module from another application

The [packaged server](../electron/main.cjs#L775) selects a loopback port at launch. Use the [approved external link format](adr/0012-interactive-learning.md#external-module-link-test) for bookmarks so the link survives restarts.

**Salin tautan** copies `learnharness://modules/<moduleId>`. For example, clicking `learnharness://modules/double-slit` starts or focuses Electron and routes to `/plugins/interactive-learning/explore?moduleId=double-slit` on the current app origin. The link carries only the module ID. Resolve the definition and progress in the active local profile. If the ID is unknown, report that the module was not found and offer a return to Modules. Draft contents and Sources stay local.

1. Declare the scheme in [electron-builder.yml](../electron-builder.yml). Verify installed registration on Windows NSIS, macOS and Linux. Include Windows protocol registration and uninstall cleanup. Check Linux desktop entry integration separately for deb and AppImage. A portable AppImage with no registered desktop entry cannot be assumed to receive a click. Use [Electron's deep link lifecycle](https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app).
2. Extend the [existing single-instance flow](../electron/main.cjs#L144). Handle the initial argument and `second-instance` on Windows and Linux. Register macOS `open-url` before app readiness. Leave the browser-service helper branch alone. Accept only the agreed module link structure and pass only the validated ID to the app.
3. Hold the request until the app, renderer and plugin discovery are ready. Use a narrow [preload](../electron/preload.cjs) handoff to the host router. Rebuild the internal view URL on the current origin. Reuse or restore the existing app window without reloading its entire page. Do not auto-enable a plugin, create a Session, fetch remote content or start generation from a link.
4. Test normal startup, an external click while closed, an already running or minimized app, a closed window with a running process, disabled plugin, absent ID, malformed link and re-entry after a port change. Open a saved draft link in a second profile without that draft and verify the missing-module message, zero model calls and no new records. Verify with a real installed app as well as simulated launch events.

## 4. Find and generate modules

[Learning data](../src/server/plugin-learning.ts) is read-only. The backend owns matching, evidence checks and model requests. The launcher gets display data and explicit actions.

1. **Open or type.** Build a local index of built-ins, collection titles, saved questions, drafts and relevant graph terms. Rank exact matches first, then title and topic matches. Search uncollected drafts only for a nonempty matching query. Opening, typing, clearing, restoring and following a link make zero model calls.
2. **Recommend locally.** Relate recent activity and extracted topics to available modules or new questions. Show the reason. Exclude uncollected drafts from recommendations. Reuse the same eligibility check for search and suggestions. Keep matching modules openable even when a new draft is ineligible.
3. **Check evidence.** Use `ctx.learning.graph().propositions`, `.chains` and `readGraphFile("sources.json")`. Resolve the premises and conclusion of each relevant Chain. Check the assertion's own [provenance](../src/core/contracts/graph.ts) against current Source IDs. Avoid derived canvas junctions, a filename match, or a Session title as evidence. Use a local file basename for display when only a path is available.
4. **Check capabilities.** Match the requested relationship to a calculation the plugin can run and a control that changes something observable. Treat the local match as provisional. Require the generated explanation to identify supporting evidence and the interaction to use supported calculations. If evidence or components are inadequate, explain the limitation and offer **Lanjut ke Teach** with the original question.
5. **Validate and commit.** Re-read cited assertions and Sources after inference. These reads are separate and an imported path can retain its ID after re-import. Require current evidence, valid references, a supported scene and a complete response before creating a draft. An ID match establishes provenance but cannot by itself prove a scientific claim. Test examples with plausible but irrelevant evidence. Show **Hasil ekstraksi** with the Source name and supporting statements. No original file access is needed.

### Proposed frontend and backend exchanges

| Trigger | Input to the plugin backend | Response and side effects |
| --- | --- | --- |
| Open or search | Search text and current request sequence | Local matches, reasons, eligibility and available actions. Discard stale results when typing. |
| Review titles | Requested action | Up to five current titles. No model call. |
| Submit suggestions or generation | Action, request ID, reviewed selection and question when generating | Resolve evidence on the backend. Return suggestions or a saved module ID. Discard invalid output before saving. |
| Open or resume | Module ID | Validated definition, saved progress, membership and current reference status. No generation. |
| Add to collection | Module ID | Update membership once, preserving progress and bookmarks. |
| Save progress | Module ID, prior revision and experiment snapshot | New revision or an explicit conflict. On a conflict preserve the latest valid record. |

### Two explicit model actions

| Action | Learning context and title review | Result |
| --- | --- | --- |
| Additional suggestions | Relevant Propositions and Chains, related Source names, available module titles and up to five recent Session titles, initially checked. | Suggestions with reasons. Require a separate action to generate. |
| **Buat modul** | Question, relevant extracted evidence with Source names, supported component descriptions and up to five recent Session titles, always initially unchecked. | A new validated definition and independent progress, even for an identical question. |

Use `listSessions()` ordered by latest activity. Send exactly the titles reviewed and still selected at submission. Never silently replace a reviewed title with a newer one. A title can contain an entire short opening prompt. Keep complete Session records, original files, paths, settings and credentials out of model context. Use request-local evidence labels that the backend maps back to real records.

Propose [raw plugin inference](../src/server/plugin-inference.ts) with the configured strong Slot. Read `defaults` from the resolved catalog, pass the provider and ID from `defaults.model` and the optional thinking level to `complete` with `purpose: "user"`. Check terminal status and validate structured output. Missing configuration, unavailable providers (including raw Antigravity ACP), cancellation and malformed replies must leave existing work intact. Show a recoverable error. Never silently switch models or retry a paid action. Keep local exploration available.

A mount ending does not cancel a [backend call](../src/server/plugin-host.ts). Give each intentional submission a request ID, reuse it for duplicate delivery, and allocate a new one for a second deliberate creation. Suppress duplicate clicks. Cancel pending work explicitly on departure, pass cancellation to inference and recheck activation before saving. A completed save remains searchable if its reply is lost. Never regenerate on startup.

## 5. Render and restore an experiment

Keep calculation, rendering and persistence separate. Model output may select plugin-owned components, parameter bindings, explanatory text, reference labels and tour steps. Validate field types, finite ranges, supported units, references and scene limits. Reject unknown operations, executable content and arbitrary resource URLs. Use local assets and calculations. A model response cannot supply script, shaders, physics formulas or plugin code.

| Acceptance case | Proposed behavior and checks |
| --- | --- |
| Built-in double slit | Use a seeded sampler over a normalized detector distribution. Compare coherent interference with distinguishable paths using an idealized model. Test distribution and energy calculations independently of rendered frames. Switching particles preserves wavelength, slit separation and which-path. Display the corresponding photon energy or electron kinetic energy. Check the measurement behavior against [Quantum Behavior, sections 1–5 to 1–7](https://www.feynmanlectures.caltech.edu/III_01.html). |
| Comparing runs | Freeze the preceding pattern once per committed control change. Label both with their own settings. Reset only the active run. Reconstruct both from settings, sampler version, seed and count. Verify the 500/120 scenario in the ADR with deterministic ticks. |
| Generated eclipse | Compose light, orbit, bodies, shadow and observation controls from reusable components. Test a shadow hit and a miss as orbital inclination changes. Compare the geometry with [NASA's explanation](https://science.nasa.gov/eclipses/geometry/). Use a synthetic imported Source in tests. The reference here supplies engineering validation only. The learner still needs local evidence. |
| Generalization | Start with no eclipse definition in the catalog. Vary the wording and input records. Verify that a valid composition works without a topic-name switch and that unsupported interactions offer Teach. |

Start in free exploration. Tour controls pause, resume, skip or finish independently. Keep the full desktop animation while following [ADR 0009](adr/0009-accessibility-focus-and-motion.md) for focus and motion preferences. Provide keyboard-operable controls and textual readouts. Release render loops, observers and GPU resources on replacement or disable. If rendering fails, preserve the saved state and explain the failure.

## 6. Store module data locally

Use [the plugin's writable directory](plugin-architecture.md#package-discovery-installation-and-lifecycle), `ctx.dataDirectory`. Keep separate versioned records so saving detector progress does not rewrite the catalog. Reuse the atomic-write pattern from [Flashcards](../plugins/flashcards/src/store.cjs) within the new package. Validate before replacement, serialize writes per module, retain a last valid copy and surface recovery failures. [Host backups](adr/0001-data-safety-and-storage-recovery.md) do not automatically cover plugin records.

| Record | Proposed contents | Invariant |
| --- | --- | --- |
| Definition | Stable ID, schema version, question, title, scene, controls, tour, evidence links and supported explanation | Built-ins ship with the plugin. A successful generation always allocates a fresh ID. |
| Collection membership | IDs explicitly added by the learner | Saving a draft never adds it to the collection. Search and direct links still work. |
| Progress | Module ID, revision, tour step and status, experiment-specific values and any frozen comparison | Restore only against a compatible definition. Never persist transcripts or reasoning. |

Validate IDs against the built-in catalog or saved definitions before lookup. Save at committed interactions, tour changes, regular bounded checkpoints during accumulation and on orderly departure. Reject stale writes from older mounts. Restore the latest valid checkpoint after interruption. For removed Sources, show a warning and preserve access to drafts and collection items. Require fresh supporting evidence for another generation.

## 7. Hand off to Teach or Practice

Extend the [public frontend contract](../src/core/plugins.ts) and [manager](../components/plugin-manager.ts) with the proposed `ctx.app.openDraft({ mode, text })`. Verify the activation is current. A module supplies its topic and last observation. A generation fallback supplies the original question. Transfer the text once in window memory with an opaque, mode-bound identifier. Keep draft text out of the URL.

Route to [the normal new Session page](../app/chat/new/page.tsx) with the appropriate mode. Apply the text through [NewSession](../components/new-session.tsx) so the visible editor and send buffer stay synchronized. Preserve existing unsent input and Practice picks if a collision occurs. Offer explicit insertion instead of replacing them. Expire the transfer after consumption. Back, refresh and repeated mounts cannot submit or replay it.

Keep the existing setup checks and [Session start path](../components/start-session.ts) on manual submission. Test editing and abandoning a draft, changing mode, cancelled setup, and submitting once. Check for zero Session creation, graph writes and model calls from the handoff itself. Document both navigation changes in the [authoring guide](plugin-authoring.md) and regenerate the [API reference](plugin-api/README.md) from the portable SDK.

## 8. Implementation sequence and proof

Each step below belongs to phase one. Use an isolated data profile, synthetic graph records and a fake model transport for repeatable tests.

| Order | Deliverable | Evidence before moving on |
| --- | --- | --- |
| 1 | Package, host entry and desktop routing | Plugin starts disabled. Ordinary Home and browser UI are unchanged. Enable, disable, direct entry, bad IDs, query-only changes and restart are covered. |
| 2 | Definition validation, renderer, save and restore | Double-slit controls, frozen comparison, Reset, tour and independent progress pass. An interrupted write preserves valid records. |
| 3 | Local search, evidence and recommendations | Exact matches, hidden drafts, missing Sources, unsupported components and zero automatic model calls pass. |
| 4 | Explicit inference and generated drafts | Verify outgoing fields and checkbox defaults. Exercise valid eclipse generation, unrelated evidence, cancellation, invalid output, same-question repeats and removal of the last Source. |
| 5 | Editable handoff and installed-app checks | Test both Session kinds, no automatic submission, ordinary launch, cold and warm external links, and both saved bookmarks after restart. |

After dependency setup with Node 24 and `npm run plugins:setup`, run plugin-specific typecheck and tests explicitly. [The root test runner](../scripts/run-tests.mjs) discovers only top-level host tests. Include the new plugin checks in the [quality workflow](../.github/workflows/ci.yml).

| Check | Commands or existing suites to extend |
| --- | --- |
| Plugin | `npm --prefix plugins/interactive-learning run typecheck`, `npm --prefix plugins/interactive-learning test`, `npm run plugins:build-core` |
| Host | [Plugin frontend](../tests/plugin-frontend.test.tsx), [view shell](../tests/plugin-view-shell.test.tsx), [learning](../tests/plugin-learning.test.ts), [inference](../tests/plugin-inference.test.ts), [new Session](../tests/render-new-session.test.tsx), [API reference](../tests/plugin-api-reference.test.ts), [Core package](../tests/core-plugin-build.test.ts) |
| Regression | `npm run typecheck`, `npm test`, `npm run lint`, `npm run build` |
| Delivery | Extend [packaged startup](../tests/desktop-packaged-startup.test.ts) and [payload](../tests/desktop-payload.test.ts). Exercise the [standalone smoke sequence](../.github/workflows/ci.yml) and verify real link registration on installed builds. Record platform results separately. |

Report automated results, installed desktop observations and unverified cases separately. A mocked response can prove that the data flow works. It cannot establish the scientific quality of every future model response.

## Approved implementation details

The approved plan uses a plugin-local Three.js bundle, one shared view, a query extension to `openView`, a one-use `openDraft` handoff, the configured strong Slot and separate versioned local records.

The launcher, language and initial double-slit settings are recorded in [ADR 0012](adr/0012-interactive-learning.md). Search ranks an exact title or question above a partial title, then uses topic terms and Indonesian or English aliases. Up to five recent topics appear as recommendations.

Generated lessons use one scene with multiple views. Each lesson has up to eight components, one to four controls, one to six tour steps and one to five references. Titles have at most 100 characters, explanations 1,200 and each step 300. The [approved prompts](../plugins/interactive-learning/src/inference.ts) and [validation rules](../plugins/interactive-learning/src/definition.ts) keep calculation and rendering in the plugin. Invalid output leaves the collection unchanged and offers Teach.

The double-slit scene pairs a wave simulation with a screen. The [four tour steps](../plugins/interactive-learning/src/double-slit.ts) can focus the Overview, Slits or Detector view. Use a 30 mm detector, 20 hits per second, 1 nm wavelength increments and 0.01 mm separation increments. The orbital scene combines light, body and orbit with an optional shadow. Start at 5° inclination and 0° orbital position, with ranges of 0–10° and 0–360° and views named Overview, Orbit and Observer. Geometry is illustrative. Controls sit beside the scene and comparisons below it. The camera can change during the tour without changing experimental parameters. Checkpoint accumulating patterns every five seconds and save committed interactions.

For Windows verification use a separate build and disposable profile. Leave the user's installed app and protocol registration untouched. Record OS-level external clicks separately from simulated launch events and the real Electron renderer checks.
