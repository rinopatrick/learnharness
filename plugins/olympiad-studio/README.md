# Olympiad Studio

Enable this fork Core plugin in Settings to open Olympiad Studio from the sidebar.
The workspace provides four competition Tracks (`IMO`, `IPhO`, `IOI`, and `IAIO`),
editable seed Syllabus Trees spanning Tiers `T1` through `T5` with default solo time
budgets, and read-only Knowledge graph coverage signals matched against Propositions and Chains in
your core Knowledge graph without modifying core records or calling any model.

All writable records persist atomically inside `<learning data>/core-plugin-data/olympiad-studio/`.
Corrupt or unsupported store files surface a recovery error instead of resetting saved data.

## IOI local runs

Set the Python 3 and g++ executable paths, timeout and output limits in Plugin
Settings. You can leave AI Local Verifier off. Only run code and scripts you
trust. They run with your OS permissions and have no sandbox.

Start an IOI Solo Attempt and write C++17 or Python in the editor. The attempt
saves the language, source and editable samples with your notes and timer.

- **Run Sample** checks each input against its expected output.
- **Run Local Tests** reads up to 100 UTF-8 input files from the absolute
  testdata directory attached to the task. For each `name.in`, provide
  `name.out` or `name.ans`. The runner prefers `.out` and compares tokens,
  ignoring whitespace differences. Each file can contain up to 16 MiB.
- **Run Stress** runs two standalone Python scripts from that directory.
  `generator.py` takes a seed as its first argument and prints a test input.
  `brute.py` reads that input from stdin and prints the expected output.
  The runner tries seeds 1 through 10 and stops at the first failure.

Each test uses a fresh temporary directory. C++ compilation and execution
share the timeout for that case. The timer measures execution only. Local
wall-clock timings depend on your machine and cannot establish an Online
Judge time or memory limit verdict. **Cancel run** stops the active run.

No local run contacts the coach. The attempt keeps the latest result for each
action. Rerun after editing files on disk. **Submit for critique** shares your
current code, current verdicts and timings, and any recorded stress
counterexample with the coach. Review the complexity and subtask feedback,
then edit the suggested error tags before saving your post-mortem.

## Development

Run `npm run sdk` before installing dependencies in this directory, or run
`npm run plugins:setup` from the repository root. Run `npm run typecheck`,
`npm test`, and `npm run build` from this directory.
