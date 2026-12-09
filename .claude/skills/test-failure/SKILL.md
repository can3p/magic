---
name: test-failure
description: Triage a failing check in Magic cheaply. Use when `bun run check-q`, `test-q` or `lint-q` (locally or in CI) reports FAIL, a crash or a type error, before reading any log or test file.
---

# Triage a failing check

Goal: find the cause while reading as little as possible. Stop at the first step that explains it.

1. **Read the report you already have.** The quiet scripts print the failing step (`lint`, `types`,
   `tests`, `docs`), its failing items (assertion, expected/received, `file(line,col): error TS…`,
   `✗ …`) and a log path. Most failures are explained here.
2. **By step:**
   - `lint`: `bunx biome check --write <file>` fixes format and safe lint issues; the rest name the rule.
     Fix the code; don't add an ignore comment unless the rule is wrong for that line, and say why in it.
   - `types`: go to the named line; read only that function.
   - `docs`: each `✗` line names the file and what's missing. A guide needs `## What it does`,
     `## Try it` with numbered steps and `## Limits`, and a row in `docs/features.md`.
   - `tests`: continue below.
3. **One test, alone:** `bun test <file> -t '<test name>' 2>&1 | tail -n 40`.
4. **Search the log, don't print it:** `grep -n -A5 '<test name>' .q/tests.log`. Never `cat` a log.
5. **Read the code under test narrowly:** `grep -n` for the function, then `Read` with `offset`/`limit`.
6. **Decide what kind of failure it is:**
   - The test is wrong: fix the test.
   - The code your task changes is wrong: fix it.
   - The code is wrong elsewhere: don't fix it in this diff. Report a one-line repro (under `bugs:`, or as
     an issue if you coordinate; check `gh issue list --search '<keyword>'` first).
   - Flaky (passes sometimes with `--rerun-each 5`): look for wall-clock asserts, ordering, shared temp
     files or ports. Report it; don't paper over it with retries or longer timeouts.
   - Environment (missing tool, network refused): say so in one line and stop.
   - CI only: `gh run view --log-failed | tail -n 60`, or the `check-logs` artifact.
7. **Two attempts, then report.** If two fixes didn't work, stop and say briefly what you tried.
