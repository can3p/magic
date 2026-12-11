# Implementation plan

The index of planned work. **Read this file and the one milestone file you work on (`docs/plan/<id>.md`);
never the other milestone files.** What we're building and why is in `docs/brief.md`, and undecided
questions are in `docs/open-questions.md`. Never resolve an open question in code.

## Milestones

Only the next one or two milestones are planned in detail; the rest are outlines, which get a file in
`docs/plan/` when they come up. Planning late keeps plans true and cheap.

| Id | Milestone | Demo (= its acceptance guide) | Depends on |
|---|---|---|---|
| M0 | **Foundations**: repo, CI, docs site, release pipeline skeleton, agent process (skills, prompts, hooks) | A PR runs CI; merging publishes the site | — |
| M1 | **Walking skeleton**: host + core + runtime + MCP bridge + signed dmg + auto-update | Clean Mac: install from the site → "Connect Claude Desktop" → "make me a pomodoro timer" → window in < 60 s → quit, relaunch from the launcher without the agent → publish a release → app updates itself | M0 |
| M2 | **Live loop**: state-preserving hot swap, validated atomic writes, checks, history/revert, SDK v0, data layers (bundled datasets + user data written through SDK collections with a change feed, one SQLite connection for reads (in the page), app deletion, stable-id overlays, local UI state kept apart from user data), Spotlight/Dock/hotkey entries, eval harness | Trip planner built and changed 10× while open, nothing lost; eval baseline recorded | M1 |
| M3 | **Capability platform**: manifest, broker, grant sheets, Touch ID, Apps × Grants window, audit, CSP, the **driver recipe**, and the first drivers: `net`, `files`, `notifications` | Scenarios 2 (data mode) and 4, plus a keyless API app | M1 (∥ M2 once M1 fixes the RPC contract) |
| M4 | **Portable apps**: `.magicapp` bundles (code + datasets + manifest + signature, optionally user data and history), export from the launcher, AirDrop/share sheet, double-click to install, updates by the same signer keep user data, install from a git URL, install identity and keys, static web export | Scenario 14: move the OMD browser to a second Mac with its stars; send it to a friend without them; reinstall a newer bundle and keep data; open the web export on a phone | M2, M3 |
| M5 | **Credentials & external services**: `secrets` injection, generic OAuth, `mcp` client pool, `llm`, `web.embed`, source/sink data-flow grants | Scenarios 2 (skin, logged in), 3, 5 and 8's LLM half, against fixtures | M3 |
| M6 | **Devices**: `midi`, native `audio` engine, `serial`, `hid`, `camera`, `mic`; one driver per task from the recipe | Scenario 6, plus a serial plotter | M3 (∥ M5) |
| M7 | **OS & ambient**: `background`/headless, `clipboard`, `hotkey`, EventKit, file and URL handlers, `exec` templates, `apps.*` commands, apps as agent tools, ⌘K built-in agent | Scenarios 7–12 | M3 (∥ M5, M6); ⌘K after M5 |
| M8 | **Marketplaces**: package format and signing, `marketplace.json`, public `magic-apps`, private marketplaces, org policy, fork-and-track updates, `magic publish`, datasets in packages (content-addressed, delta updates), user-data overlays | Install from public, add private, fork and update | M4 (∥ M5–M7) |
| M9 | **Collaboration**: `collab` driver (shared documents as CRDTs, rooms with presence and messages), invites that carry the app bundle, an end-to-end-encrypted relay (open source, self-hostable), LAN discovery, my-devices sync, web-export clients can join | Scenarios 15 and 16: notes shared with two friends, a 4-player game, the same app synced across my two Macs | M4 (∥ M5–M8) |
| M10 | **Second platform**: Windows or Linux (Q2); drivers ported by the same recipe | M1 demo and scenarios 1–5 on the new OS | M5 |

Scenarios, families and the capability each needs are in `docs/scenarios.md`. A milestone isn't done
until every reference scenario it unlocks passes as an eval (in CI, against `fixtures/`) and as a guide
(the owner, on a Mac). A new use case that no capability covers is added to `docs/scenarios.md` and
planned as a driver, never as a special case.

The critical path to a working prototype is **M0 → M1**, and M1 is deliberately thin: no permissions
(nothing generated can reach anything privileged yet), no connectors, and an SDK with just enough to make
small apps.

## Milestone files

`docs/plan/<id>.md` exists while a milestone is planned or running and is **deleted when it closes**, so
the files in `docs/plan/` are the status. Each starts with one line:

```markdown
## M1 — Walking skeleton
Status: planned · Depends on: M0 · Branch: `m1-walking-skeleton`
```

Then the goal, the shared design the tasks implement, the task table, one `###` section per task,
and `### Open questions` for what the owner decides during the milestone.

**Task table columns:** `Id · Task · Tier · Owns (files) · After · State`. `State` is `todo`,
`running`, `done <short sha>` or `blocked: <reason>`. The coordinator updates it and pushes after each
task, so a new session knows exactly where things stand.

## Running the work

- **Coordinator.** One session per milestone, on the strongest tier, on the milestone's branch. It reads
  this file, its milestone file and the open questions; builds task prompts with the `task-prompt`
  script; dispatches subagents; verifies; and updates `State`. It writes code only for contract tasks
  or after a task has failed twice. How is the `run-milestone` skill; closing is the `close-milestone`
  skill.
- **Subagents** read only their prompt, `AGENTS.md`, and the files they own. They run no git commands.
  Their reply is at most 12 lines: `DONE | BLOCKED <id>`, `files:`, `tests:`, `bugs:`, `needs:`, `unsure:`. No code
  or logs.
- **Parallel by construction.** Tasks that own disjoint files run in one dispatch, each in its own git
  worktree when it builds or tests the whole tree. A contract task (shared types, protocols, a
  directory layout) runs first and is committed before the parallel tasks start. Milestones marked ∥
  run in separate sessions on separate branches, so the owner, or a conductor session using the remote
  sessions API, can run several at once.
- **Surviving session limits.** Everything a session needs is in the repo: the milestone file's
  `State` column, committed work and pushed branches. A new session says "continue M1" and the
  coordinator resumes from the table. A rate-limited subagent is resumed, not re-dispatched.
- **The owner's role** is to supervise decisions and architecture. Coordinators stop at the checkpoints
  the milestone file marks (a row with tier `owner`) and at open questions, and otherwise keep going.

### Model tiers

| Tier | Use for |
|---|---|
| strong | coordination, planning, contract tasks, security and permission logic, audits |
| mid | features and their tests, integration and UI tests, guides |
| cheap | CI config, scripts, mechanical edits, unit tests of pure functions, example apps, doc checks |

Rule of thumb: if a mistake would be caught by a test the task writes itself, go cheap. If it would go
unnoticed (a permission check that passes when it should fail), go strong. A task that fails twice moves
up one tier, once.

### Closing a milestone

A milestone is done when its demo guide passes on a real Mac (an owner checkpoint), CI is green, and
the docs describe the code as it now is. Closing deletes the milestone file, folds its decisions into
`docs/architecture.md` / `docs/brief.md` and its lessons into `AGENTS.md` or a skill, records a short
history with token use in `docs/archive/history/<id>.md`, and opens the PR.

## Branching

One milestone, one branch, one PR, branched from `origin/main` (or from the parent milestone's branch while
that is in review). Merge, don't squash. A fix outside the milestone goes on its own branch and PR.
