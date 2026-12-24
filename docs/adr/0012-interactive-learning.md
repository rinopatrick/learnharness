# ADR 0012 — One Interactive Learning plugin for many learning modules

**Accepted** · 2026-12-15

[Approved technical implementation plan](../interactive-learning-implementation-plan.md)

LearnHarness [runs plugins as trusted local code](../plugin-architecture.md#boundaries-and-ownership). A learner should be able to request a new [Learning module](../../GLOSSARY.md#interactive-learning) and open it immediately without installing or executing generated code. One official **Interactive Learning** plugin will read both built-in and on-demand module definitions as data.

## Phase one

Phase one includes the Modules launcher, recommendations based on LearnHarness data, and on-demand generation of interactive 3D modules with inspectable references and a Teach fallback. It also includes the built-in double-slit experiment, side-by-side pattern comparison, an optional guided tour, local progress recovery, and editable drafts for Teach and Practice.

### Double-slit comparison test

Start with photons, collect 500 detections, then switch to electrons. Verify that the photon pattern freezes at 500, the electron pattern starts at zero, and the energy readout changes while wavelength, slit separation, and the which-path setting stay fixed.

Pause the guided tour and save the experiment with 120 electron detections. Reopen the module and verify that the photon pattern is unchanged, the electron pattern resumes from 120, and the tour can resume at the saved step. Choose **Reset** and verify that only the active pattern starts over.

### Cross-topic generation test

Start with no existing eclipse module and at least one imported Source supporting the explanation of how the Moon's orbital inclination affects whether its shadow reaches Earth. When a learner asks “Why doesn't a solar eclipse happen every month?”, the generator must assemble an interactive 3D draft from available components. The learner can change the inclination of the Moon's orbit and observe when its shadow reaches Earth. Solar eclipses are one test case. Generation remains open to other topics supported by the available evidence and components.

Open the draft's reference and verify that it names the imported Source and shows the supporting explanation under **Hasil ekstraksi**. Check that the displayed evidence links back to that Source and explains the role of orbital inclination.

Repeat the request with relevant Propositions and Chains but no imported Source supporting the explanation. A Source with a matching filename alone must also fail this test. In either case, the launcher must offer Teach with the original request and create no module.

With a recent Session about eclipses and no supporting imported Source, check the recommendation for that topic. It must explain why generation is unavailable and offer **Lanjut ke Teach**. Choosing it opens an editable draft without sending a message or creating a Session. An existing module remains accessible.

### Search and topic request test

Save a draft for “Kenapa gerhana tidak terjadi setiap bulan?” without adding it to the collection. Type “gerhana” into the Modules search field and verify that matching modules and the saved draft appear without a model call. Clear the field and verify that the uncollected draft leaves the primary shelves and appears only inside the collapsed **Saved drafts** disclosure (and remains absent from Recommendations).

Enter a question with no suitable result. With a supporting imported Source and suitable 3D components, choose **Buat modul** and verify that the request uses the question as entered. Without a supporting Source, choose **Lanjut ke Teach** and verify that the same question appears in the editable composer. Neither case requires retyping the question.

### Repeat generation test

Bookmark the first eclipse draft and pause its guided tour. Search for the exact same question with the required Source and components still available. Verify that the existing draft appears first and **Buat modul** remains available. Choose it and verify that the new draft has a different `moduleId`. Advance the second tour, then reopen both bookmarks. Each link must restore its own progress without another generation request.

### External module link test

Copy a saved draft's link and confirm that it contains only the module ID after `learnharness://modules/`. Click it from another application with LearnHarness closed, then again while it is running. Both clicks must open the same local draft and restore its progress, even if the server port changed. A normal launch without a link still opens Home.

Open the same link in a second profile with Interactive Learning enabled and no copy of that draft. Verify that LearnHarness reports the module was not found. It must neither transfer data from the first profile nor generate a replacement.

### Session title selection test

Request additional suggestions with more than five Sessions available. Verify that only the five most recently active Sessions appear, initially checked. Uncheck one title and submit. Verify that the model receives only the four selected titles. Choose **Buat modul** from a suggestion and verify that every title starts unchecked. Select one title, generate the module, and start another request. Verify that the first generation request included only the selected title and the new request starts with no titles selected.

## Consequences

### Desktop launcher and navigation

- Interactive Learning is available only in the LearnHarness Electron app. The Modules entry, launcher, and experiments are unavailable in standalone browsers, including browsers on desktop computers. Every module uses full animation and 3D as its primary medium. Home remains the default, and learners can use Teach and Practice without opening the plugin.
- The **Modules** navigation entry stays visible even when Interactive Learning is disabled. In that state, `/modules` explains the feature and directs learners to **Settings → Core plugins** to enable it.
- Once enabled, `/modules` shows the launcher. Selecting a module opens the shared Interactive Learning view.
- Inside the app the runtime identifies the selected module in the query string, for example `/plugins/interactive-learning/explore?moduleId=double-slit`. Reloading the view restores the module from the current profile.
- **Amended (2026-12-16):** The launcher accepts `/modules?q=<query>` to prefill the local search field. In the desktop app (`window.lh?.platform`), the plugin also registers three local **Visualize in 3D** entry points (zero automatic model calls, zero Session/Graph writes): (1) a Teaching/Practice text-selection toolbar action visible only when the highlighted tutor text locally matches one of the nine 3D concepts; (2) a Teaching/Practice top-bar action and `Ctrl/Cmd+Shift+3` shortcut that open a live right-hand **3D Explorer** companion side panel embedding a compact interactive 3D simulation beside the chat (with **Open full view** and **Open in Modules** shortcuts and clean WebGL disposal on switch or close); and (3) a Knowledge Graph rail action opening a dialog that groups Source-backed ready-to-generate topics, matching 3D modules, and all seven built-in simulations.
- External bookmarks use `learnharness://modules/<moduleId>`, for example `learnharness://modules/double-slit`. Clicking a link starts or focuses Electron and opens the matching module with its local progress. Only the ID travels in the link. Draft contents, Sources and progress stay in the local profile. If the module is missing, LearnHarness reports that it was not found. A normal launch still opens Home.
- The launcher borrows the shelf and cartridge interaction metaphor while using LearnHarness typography, colors, layout, and voice. It does not reproduce re.vantis branding or visual styling.
- Put one wide search field below Modules, followed by the built-in and collection shelves, then recommendations and the additional suggestions action. Search replaces the shelves with results and topic actions. Cards lift on hover and slide into a slot when opened. Use English UI labels and generate material in the language of the question. The English equivalents of **Buat modul**, **Lanjut ke Teach**, **Tambahkan**, **Hasil ekstraksi** and **Salin tautan** are **Create module**, **Continue in Teach**, **Add to collection**, **Extracted evidence** and **Copy link**.

### Search and topic requests

- One field in **Modules** serves both local search and new topic requests. Typing searches available modules and saved drafts without calling the model.
- Show existing matches first. Even for an exact match, offer **Buat modul** when an imported Source supports the explanation and the available components can illustrate it. Otherwise, offer **Lanjut ke Teach** with the original text. The learner chooses the action.

### Recommendations

- Opening the launcher computes recommendations locally without a model call. A separate button lets the learner request additional suggestions from the configured LearnHarness model. Requesting suggestions does not start module generation.
- For additional suggestions, learning context is limited to relevant Propositions and Chains, related Source names, available module titles, and recent Session titles. The plugin sends no Session transcripts, original documents, or file paths. A [Session's initial title](../../src/core/contracts/graph.ts#L338) can itself contain the opening prompt.
- Before sending a request for additional suggestions, show titles from up to five Sessions ordered by most recent activity. The titles start checked. Learners can uncheck any or all of them. Only titles still checked at submission are sent to the model.
- Recommendations explain why a topic was suggested. Learners can open a built-in module or a module in their collection directly.
- **Amended (2026-12-16):** Recommendations rank up to five distinct topics by readiness first (ready-to-build topics supported by both 3D components and imported Sources, then 3D-compatible topics missing imported Sources, then other recent activity), breaking ties by recency. Topic rows show a match summary (simulation family and supporting Source count) when ready, or a specific unavailability explanation (no imported Sources yet, related statements only in Sessions, partial Source missing a required factor, or outside available 3D components).
- For a new topic with a supporting imported Source, wait for the learner to choose **Buat modul** before starting generation.
- A new topic without a supporting imported Source can still appear in recommendations. Explain why generation is unavailable and offer **Lanjut ke Teach** instead of **Buat modul**. This opens an editable Teach draft for the suggested topic.

### Generation and references

- A generated module can combine existing 3D components. The plugin supplies the calculations behind the interaction. If the available components cannot illustrate the requested concept meaningfully, offer Teach for the original request.
- On-demand module generation uses the configured LearnHarness model together with available Propositions, Chains, and Sources. At least one imported Source must support the core explanation through Propositions or Chains whose provenance links them to that Source. If support is insufficient, offer Teach with the original request.
- **Amended (2026-12-16):** Local evidence matching uses bilingual (English/Indonesian) token/stem and synonym matching, indexes proposition `name` and `aliases` alongside `statement` without changing saved `Evidence` records, and accepts same-Source composite evidence when multiple propositions from the same `src_*` file jointly establish cause and effect (citing all contributing statements; `GraphChain` records continue to require their own `src_*` provenance). When local matching marks a topic unavailable while imported Source statements exist, the launcher also offers an explicit **Check with model** action alongside **Continue in Teach**. That action uses the same unchecked Session-title review, sends up to 25 top-ranked imported Source statements with the 3D scene catalog, re-verifies all cited references against live Sources, and falls back to Teach without writing a module if the model returns `null`. Post-generation validation accepts valid paraphrases and non-EN/ID explanations backed by verified imported Source references while rejecting off-topic hallucinations.
- When learners choose **Buat modul**, offer a review of up to five Session titles ordered by most recent activity. Every generation request starts with all titles unchecked, including requests opened from a suggestion. Only titles explicitly selected for that request are sent. Session titles provide learning context and cannot satisfy the Source requirement.
- Opening a reference shows the Source name and the supporting Propositions or Chains under **Hasil ekstraksi**. Learners can inspect this evidence without reopening the original file. The label distinguishes extracted statements from direct quotations.

### Drafts and collection

- The plugin automatically saves each successfully generated draft locally so its bookmark can reopen the same module and restore progress without generating it again. The draft appears in the learner's collection only after the learner chooses **Tambahkan** (**Add to collection**).
- Each new draft gets its own `moduleId`, bookmarkable URL, and progress. Repeating a question leaves earlier modules, bookmarks, and progress intact.
- **Amended (2026-12-16):** While uncollected, a saved draft remains out of **Recommended** and model suggestion context, appears in results for a matching topic search, and is listed in a collapsible **Saved drafts (N)** disclosure below **Collection** on `/modules` (shown only when uncollected drafts exist, collapsed by default). A direct link or bookmark still opens it.
- Generated modules can be added to or removed from **Collection**, renamed inline (validated to 1–100 safe characters without links, code, or formulas), or permanently deleted with an inline confirmation step (removing collection membership, definition, and saved progress). These actions are available in both the opened module header and compact quick actions below generated launcher cards. Built-in modules remain protected and cannot be removed, renamed, or deleted.
- If the last supporting Source is removed, learners can still open the saved module and resume their progress. The plugin warns that the supporting reference is unavailable. This applies both to drafts and to modules added to the collection. Generating a new version still requires at least one imported Source supporting the core explanation.

### Exploration, playback, overlays, and the double-slit pilot

- Each module opens in free exploration. An optional guided tour can be skipped, paused, resumed, or completed without taking over the experiment.
- **Amended (2026-12-16):** Every module offers an opt-in **Predict → Test** button beside **Start guided tour** below the 3D stage (curated deterministic challenges across all nine scenes, filtered by enabled `lesson.controls`, with zero model calls). Learners pick a prediction, lock it, test it directly in the live 3D controls for automatic verification and explanation, and may open **Discuss in Teach** or **Discuss in Practice** with editable challenge context (creating no Session until submitted).
- **Amended (2026-12-16):** Modules expose ephemeral simulation playback controls (**Play simulation / Pause simulation** and **0.5×, 1×, 2×, 5×** speed; not persisted to disk). Double-slit opens playing at **1×** (20 hits/s); orbital modules with an orbital position control open paused at **1×** (30°/s when played) and pause automatically if the learner drags the orbital position slider.
- **Amended (2026-12-16):** Visual inspection overlays include a **Reset view** camera button, toggleable 3D part labels projected onto the stage (on by default), and for double-slit a toggleable theoretical intensity distribution curve layered over both 2D detector canvases (on by default). All transitions and continuous wave animations respect `prefers-reduced-motion`.
- **Amended (2026-12-16):** The 3D simulation catalog spans nine scenes across eight physics, chemistry, math, and machine-learning families: `interference`, `shadow`, `phase`, `gradient` (3D loss landscape gradient descent with learning rate & momentum), `optics` (Snell's law refraction & total internal reflection), `molecule` (VSEPR 3D geometry, bond angles & polarity for steric numbers 2–6), `oscillator` (RK4 damped harmonic mass-spring with a live 2D displacement-vs-time chart), `fields` (two-charge 3D Coulomb vector field & test probe), and `linear` (3D matrix scaling, shear, rotation, basis vectors & determinant). Seven ready-to-explore built-in modules ship on the **Built-in modules** shelf (`double-slit`, `gradient-descent`, `snell-optics`, `vsepr-geometry`, `harmonic-oscillator`, `electric-field`, `linear-transforms`, all protected from rename/delete/collection-removal), while all nine scenes remain available for on-demand Source-backed module generation.
- The first pilot is a double-slit experiment focused on wave–particle duality, the interference pattern, and how measurement changes the observed result.
- Learners can choose photons or electrons. Switching particles preserves the wavelength, slit separation, and which-path setting so learners can vary one factor at a time. The plugin recalculates the energy per photon or kinetic energy per electron at the same wavelength and displays it as a read-only value.
- The experiment provides a slit separation control, a wavelength slider, and a which-path measurement toggle. The scene includes a detector screen, live pattern accumulation, parameter readouts, explanatory narrative, and Reset.
- Start the idealized simulation with photons, an empty detector, which-path off, 550 nm wavelength (400–700 nm) and 0.25 mm slit separation (0.10–0.50 mm). Use 0.04 mm slit width, a 1 m screen distance and energies in eV. Explain the idealized electron comparison at the same wavelength.
- Changing particle type, slit separation, wavelength, or the which-path setting starts a new detector pattern at zero detections. The previous pattern stays frozen beside the live pattern, including when switching between photons and electrons. Each pattern is labeled with its particle type, wavelength, slit separation, and which-path setting.
- **Reset** restarts only the active pattern at zero detections. It preserves the current settings, the frozen comparison pattern, and the learner's position in the guided tour.

### Local progress

- The plugin saves a lightweight local snapshot with `moduleId` and guided tour status. For the double-slit pilot it also saves the active pattern and, when available, only the most recent comparison pattern. Each pattern has its own particle type, slit separation, wavelength, which-path setting, seed, and detection count.
- **Amended (2026-12-16):** Progress snapshots may also include an optional `completedChallenges` array containing only verified challenge IDs belonging to that module. Wrong predictions, transcripts, learner thinking, and model reasoning are never persisted.
- On reopening, the plugin reconstructs both patterns. The active pattern resumes from its saved count and the comparison remains frozen. The snapshot contains no transcript, learner thinking, or model reasoning.

### Teach and Practice

- Exploring a module alone creates no Session and writes no Propositions or Chains. The learner chooses whether to continue in Teach or Practice.
- Continue-in-Teach and Continue-in-Practice actions open the ordinary LearnHarness composer with editable module context. The host creates no Session and sends no message until the learner submits the draft, after which the existing Session lifecycle and persistence remain unchanged.
