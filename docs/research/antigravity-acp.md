# Antigravity through the official `agy acp` agent (issue #19)

**Question.** Can the fork connect a Google Antigravity subscription by running Google's official `agy` CLI in ACP mode, the way T3 Code does, so the tutor and helper agents use the learner's Antigravity plan without LearnHarness implementing Google sign-in itself? Can the same adapter serve other ACP agents?

_Work in progress. Sections below are filled in as the research proceeds._

## Local facts

- `agy.exe --version` on the driving dev's machine prints `1.5.13`.
- `agy acp --help` (1.5.13) lists `--login` ("Log in with Google interactively, then exit (ACP terminal auth)"), `--app-data-dir`, `--gemini-dir`, `--dangerously-skip-permissions`, `--process-per-session`, `--sandbox`, `--disable-telemetry`, `--ide-mcp-port`, `--stdio` (default).
