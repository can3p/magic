---
name: run-milestone
description: Coordinate one Magic milestone (M0, M1, …) - what to read, building subagent prompts with tools/task-prompt.ts, dispatching at the right tier, verifying each task cheaply and keeping the task table current. Use when starting, resuming or dispatching a milestone's tasks, or when asked to "run M1" or "continue M2".
---

# Running a milestone

Most of a milestone's cost is context re-read every turn and output nobody needed. The coordinator's
context lives for the whole milestone, so it reads little, writes little and dispatches the rest. When
every task is done, use the `close-milestone` skill.

## 1. Read only what your role needs

| Role | Reads |
|---|---|
| Coordinator | `docs/implementation-plan.md`, the one milestone file `docs/plan/<id>.md`, `docs/open-questions.md` |
| Subagent | its prompt, `AGENTS.md` (auto-loaded), the files it owns or tests |

Never read another milestone's file or `docs/archive/` unless the task says so.

## 2. Start or resume

1. Be on the milestone's branch (`docs/implementation-plan.md`, "Branching"). Every session of the
   milestone runs on it. Set the file's `Status` to `running` on the first start.
2. The `State` column is the truth: tell yourself in one line what is done and what is next. Committed
   work with a stale `State` gets its row fixed first.
3. A row with tier `owner`, or an open question the next task depends on, is a stop: report what the owner
   must do or decide, and wait.

## 3. Build prompts; don't write them

```bash
bun tools/task-prompt.ts m1 A B C     # one prompt per task, separated by =====, `model:` on line 1
```

The prompt carries the goal, the shared design, the task's row and its `###` section. Before dispatching:

- Replace every `<FILL: …>`, above all **Done when** (an observable result and the check proving it) and
  owned files when the row says "see X".
- Paste in anything the task refers to that a subagent can't read: another task's decision, an open
  question's text, an issue's content. Subagents read no plan files and have no GitHub access.
- Prompts longer than a screen, or shared by several tasks, go to a scratchpad file each; the dispatch
  says "read <path> and follow it".

## 4. Dispatch; don't do

- Each task goes to a `general-purpose` subagent with the model on the prompt's first line (`haiku`
  cheap, `sonnet` mid, `opus` strong). The coordinator writes code only for contract tasks the plan marks
  as its own, or after a task failed twice. Never `fork`: it drags your context along.
- Tasks owning disjoint files go out in **one message**, each in a worktree of its own, since `check-q`
  runs over the whole tree and fails on another task's half-written files. Make the worktrees yourself
  from the milestone's head (`git worktree add -b <id>-task-<X> <dir> HEAD`, then `bun install` there) and
  start the prompt with "your working tree is <dir>; work only there". The Agent tool's `isolation:
  "worktree"` starts from `origin/main`, not the milestone branch, and fails in clones without that ref.
  Merge a finished task by committing in its worktree and cherry-picking; remove the worktrees after.
- **Splitting is yours.** No two parallel tasks write the same file (`package.json`, a registry, a
  shared type). A signature that one task defines and another calls is fixed and committed by you before
  dispatch.
- Subagents run no git commands and delete no tracked files: deletions are yours, with `git rm`, first.
- **Resume, don't re-dispatch.** A rate-limited subagent keeps its context: continue it with
  `SendMessage`, and so does a follow-up to a finished task (reset its worktree to the milestone head
  first). Past ~250k context, a rework round goes to a fresh agent with a focused prompt.
- **Code that can't run here** (Electrobun, macOS APIs) is proven by a workflow on that platform: the task
  writes it, you push and run it. `workflow_dispatch` works only once the workflow is on `main`, so a new
  one also triggers on pushes to the milestone branch, limited by `paths`, until close. Make it record
  raw values (frames, versions, errors) and print its reports to the job log: artifacts can't be
  downloaded from every session, and a bare pass/fail costs another run to explain.
- **Open the PR early,** as soon as the owner can try something: `pr-build.yml` gives each PR push a
  dmg to install, so the owner never needs a release to test. `close-milestone` then finishes on that PR.
- **Escalate once.** A task that fails its Done-when twice moves up one tier with the failure summary. If
  it fails there, stop and report.
- **Tier by consequence, not difficulty.** A mistake its own tests would catch: go cheap. One that would go
  unnoticed (a permission check that passes when it should fail): go strong.

Replies are at most 12 lines: `DONE | BLOCKED <id>`, `files:`, `tests:`, `bugs:`, `needs:`, `unsure:`. Ask for
details with `SendMessage`, never by reading the subagent's files whole.

## 5. Verify each task on a budget

1. `bun run test-q <task paths>`, then `bun run check-q`.
2. `git status --short`: only the owned files changed, no stray files.
3. **One mutation check.** Copy the file aside to your scratchpad, break the code where a failure would
   matter most, confirm the break applied (`grep -c`), watch a test fail, copy the file back. Never
   `git checkout` a file a subagent may still be writing, nor anything in a worktree with untracked work
   (it reverts the subagent's other edits too). The break must change what the tested inputs produce:
   `n !== 1` → `n === 0` is no break when `n` is only ever 0 or 1. A test that survives a real break
   covers nothing: send it back.
4. For tasks on security or permissions, have a strong read-only `Explore` agent classify each new test
   as OK, weak (passes whether or not the behavior works), duplicate, or unfailable, with a fix for each.
   Send the fixes back before committing.

Where parallel tasks meet at runtime (core, runtime, SDK, examples), run one real app through the real
loop after merging them, before the next wave: an integration test, or a script that calls `app_create`
and `app_write` and prints the result and snapshot. Each side's unit tests passed while the snapshot
lacked the roles the new SDK components used, and an example's checks failed only live.

Then commit the task with explicit paths, set its `State` to `done <short sha>` in the milestone file,
commit that, and push. A new session must be able to resume from the table alone.

## 6. Bugs outside the task

A subagent's `bugs:` line is checked (`git log -S`, `gh issue list`) and filed as an issue if new. It is not
fixed in the milestone's diff. If the milestone can't proceed without it, fix it on its own branch from
`origin/main`, as its own PR.

## 7. Session hygiene

One milestone per session. After each commit in a long conversation, `/compact` with "keep: milestone,
task states, bugs filed, next step".
