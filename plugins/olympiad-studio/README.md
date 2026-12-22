# Olympiad Studio

Enable this fork Core plugin in Settings to open Olympiad Studio from the sidebar.
The workspace provides four competition Tracks (`IMO`, `IPhO`, `IOI`, and `IAIO`),
editable seed Syllabus Trees spanning Tiers `T1` through `T5` with default solo time
budgets, and read-only Knowledge graph coverage signals matched against Propositions and Chains in
your core Knowledge graph without modifying core records or calling any model.

All writable records persist atomically inside `<learning data>/core-plugin-data/olympiad-studio/`.
Corrupt or unsupported store files surface a recovery error instead of resetting saved data.

Run `npm run sdk` before installing dependencies in this directory, or run
`npm run plugins:setup` from the repository root. Run `npm run typecheck`,
`npm test`, and `npm run build` from this directory.
