# Olympiad Studio

Enable this fork Core plugin in Settings to open Olympiad Studio from the sidebar.
The workspace provides four competition Tracks (`IMO`, `IPhO`, `IOI`, and `IAIO`),
editable seed Syllabus Trees spanning Tiers `T1` through `T5` with default solo time
budgets, and read-only Knowledge graph coverage signals matched against Propositions and Chains in
your core Knowledge graph without modifying core records or calling any model.

All writable records persist atomically inside `<learning data>/core-plugin-data/olympiad-studio/`.
Corrupt or unsupported store files surface a recovery error instead of resetting saved data.

## Mock Contest

In **Task Bank**, choose **Mock Contest** and select two to four imported
Tasks from one Track. Finish any open Attempt on those Tasks first.
The shared timer defaults to 270 minutes for IMO and 300 for the other
Tracks. You can set a duration from 5 to 600 whole minutes.

After you choose **Start contest**, the clock runs even when you close
the app. Time away counts toward the selected Task. Switch Tasks to save
your work and move the clock to the next Task. Bind an IAIO workspace
before closing the app to keep its project settings. You cannot pause
the clock, request hints, or reveal solutions during the contest.

**Submit contest** or the deadline freezes your work and starts a coach
critique for each Task. If time runs out while the app is closed, reopen
the contest to start grading. **Retry grading** skips saved critiques.
**Abort contest** keeps drafts in the Attempt Ledger, skips grading, and
leaves readiness and due Re-attempts unchanged.

The scorecard shows points for IMO and IPhO, Tasks solved for IOI, and
theory points alongside experiment feedback for IAIO. For IOI, the scorecard
and contest drafts use the coach’s verdict until you save your post-mortem.
They then use your saved outcome. Unanswered Tasks earn zero credit.
Review each Task to edit error tags and schedule a
Re-attempt. Use the contest post-mortem to open an editable **Teach** or
**Practice** draft about your pacing and priority gaps.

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

For a Task that supplies a grader, put `grader.cpp` and its `.h` files directly
in the testdata directory, next to any `.in` files:

```text
nile/
  grader.cpp
  nile.h
  01.in
  01.out
```

All three actions then compile `grader.cpp` with your C++ solution. The runner
copies only `grader.cpp` and up to 32 top-level `.h` files, each up to 16 MiB,
and never changes the directory. Without `grader.cpp`, your solution must read
stdin and write stdout itself. Custom checkers and interactive Tasks are not
supported.

Each run compiles a C++ solution once, then executes it for every test. Each
test uses a fresh temporary directory. Compilation and each execution get the
full configured timeout separately. If compilation fails or times out, the run
stops with one error and executes no tests. The timer measures execution only.
Local wall-clock timings depend on your machine and cannot establish an Online
Judge time or memory limit verdict. **Cancel run** stops the active run.

No local run contacts the coach. The attempt keeps the latest result for each
action. Rerun after editing files on disk. **Submit for critique** shares your
current code, current verdicts and timings, and any recorded stress
counterexample with the coach. Review the complexity and subtask feedback,
then edit the suggested error tags before saving your post-mortem.

## IAIO local evaluation

In an IAIO Attempt, enter an absolute project directory and an optional
script path relative to it, such as `scripts/evaluate.py`. Choose **Bind
workspace** to capture code excerpts. Write your ML theory and experiment
notes in the Markdown and LaTeX editor.

**Run Local Evaluation** runs the script in the project directory using
the Python executable, timeout and output limits in Plugin Settings.
Only run trusted scripts. They run with your OS permissions without a
sandbox, even when AI Local Verifier is off. Print a JSON object of finite
numeric metrics on the last stdout line, for example `{"accuracy":0.94,"f1":0.88}`.
The Attempt keeps the last ten evaluations and their bounded logs.
**Cancel run** discards an interrupted evaluation.

Rebind or rerun after changing files. Review **Code excerpts for critique**
before submitting. The snapshot samples up to six top-level Python files
and notebooks, capped at 6,000 characters in total. **Submit for critique**
shares those excerpts and matching local metrics with the coach alongside
your writeup. Review the theory scores and experiment feedback, then edit
the suggested error tags and continue in Teach or Practice.

## Development

Run `npm run sdk` before installing dependencies in this directory, or run
`npm run plugins:setup` from the repository root. Run `npm run typecheck`,
`npm test`, and `npm run build` from this directory.
