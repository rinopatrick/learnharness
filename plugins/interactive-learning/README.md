# Interactive Learning

Enable this Core plugin in Settings and open Modules in the LearnHarness desktop app.
The built-in double-slit experiment runs locally. Additional suggestions and module
generation use the configured strong model only after a user request. A generated
draft requires evidence from an imported Source. Saved drafts, collection membership
and experiment progress live in the current profile. Sharing a module link shares
only its ID.

Run `npm run sdk` before installing dependencies in this directory or use
`npm run plugins:setup` from the repository root. Run `npm run typecheck`,
`npm test` and `npm run build` from this directory.

After building the standalone server with `scripts/build-server.mjs`, run
`node plugins/interactive-learning/tests/run-desktop.mjs` from the checkout root.
It checks WebGL, progress, navigation and editable drafts in temporary profiles.

The detector uses a [finite-width double-slit distribution](https://openstax.org/books/university-physics-volume-3/pages/4-3-double-slit-diffraction)
and an ideal [which-path measurement](https://www.feynmanlectures.caltech.edu/III_01.html).
The [orbital geometry](https://science.nasa.gov/eclipses/geometry/) uses parallel rays and simplified radii.
The shadow readout tests overlap at a selected orbital position. It cannot predict dates or durations.
