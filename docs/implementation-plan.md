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
| M2 | **Live loop**: state-preserving hot swap, validated atomic writes, checks, history/revert, SDK v0, per-app SQLite, Spotlight/Dock/hotkey entries, eval harness | Trip planner built and changed 10× while open, nothing lost; eval baseline recorded | M1 |
| M3 | **Capabilities & sandbox**: manifest, broker, native grant sheets, Touch ID, Apps × Grants window, audit, CSP/egress, QuickJS sandbox for headless logic | Guide walks through approving, using and revoking each capability | M1 (∥ M2 once M1 fixes the RPC contract) |
| M4 | **MCP connectors**: client pool, OAuth 2.1 via the system browser, Keychain, per-tool and argument grants, taint and egress rules, chart kit | Service dashboard against a fake observability MCP server shipped in `fixtures/` | M2, M3 |
| M5 | **Hardware**: MIDI driver, native audio engine (graph JSON + Faust), MIDI learn | Keyboard sound-design scenario | M2, M3 (∥ M4) |
| M6 | **Marketplaces**: package format and signing, `marketplace.json`, public `magic-apps` repo, private marketplaces, org policy, fork-and-track updates, `magic publish` | Install the calculator from the public marketplace; add a private one; fork and update | M3 (∥ M4, M5) |
| M7 | **Ambient**: ⌘K "improve this" with a built-in agent, background jobs, notifications, headless apps | "Ping me when error rate > 2%" | M4 |
| M8 | **Second platform**: Windows or Linux (Q2) | Same M1 guide on the new OS | M3 |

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
  Their reply is at most 12 lines: `DONE | BLOCKED <id>`, `files:`, `tests:`, `bugs:`, `needs:`. No code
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
