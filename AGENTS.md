# Agent context for Magic

Magic: a local, live environment where agents build and modify desktop apps on the fly (`docs/brief.md`).
This file is loaded into every session, so it holds only what every task needs.

| Need | Read |
|---|---|
| What we build and why | `docs/brief.md`; use cases and the capabilities they need: `docs/scenarios.md` |
| What's planned, how work is run | `docs/implementation-plan.md`, then only your milestone's `docs/plan/<id>.md` |
| Undecided questions (never resolve one in code) | `docs/open-questions.md` |
| How it is built, the repo layout | `docs/architecture.md` |
| How to test, the checks | `docs/testing.md` |
| Feature guides, the website | `docs/guide/`, `website/` |

## Rules

- **Stay in scope.** A diff holds its task. Something you notice outside it goes into a GitHub issue
  (coordinators) or under `bugs:` in your report (subagents).
- **Docs describe the present.** A change that makes a doc, skill or guide untrue updates it in the same
  diff. State rules once, where the next person doing that work will look, and delete what no longer holds.
- **Every user-facing feature has a guide** in `docs/guide/` with `Try it` steps, listed in
  `docs/features.md`. `check-q` enforces it.
- **Generated app code never runs in the core.** Only the sandboxed webview, QuickJS or DSP graphs run
  it (`docs/brief.md`, Security model).

## Working economically

- Use the quiet scripts: `bun run check-q` (lint, types, tests, docs) before a commit;
  `bun run test-q <path>` / `bun run lint-q <path>` while iterating. They print one line on success.
  Never pipe them; on failure, `grep` the log path they print (`.q/<step>.log`) instead of reading it
  whole. `bunx biome check --write <path>` fixes formatting.
- Don't re-read a file you just wrote. Read only the lines you need.
- Reports to a coordinator carry no code and no logs.
