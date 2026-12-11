---
name: close-milestone
description: Finish a Magic milestone - fold its decisions and lessons into the docs and skills, prune what it made stale, write its history, make split commits, open the PR and watch CI. Use when every task of a milestone is done, or when asked to wrap up, close or ship one.
---

# Closing a milestone

A milestone is done when its demo guide passes on a real Mac (the owner's checkpoint), CI is green and the
docs describe the code as it now is. The docs are how the next session learns: what this milestone found
out goes into them, and what it made untrue comes out.

1. **Plan.** Delete `docs/plan/<id>.md`; the files left in `docs/plan/` are the status. Edit a later
   milestone's file only where what you learned changes it. If the next milestone has no file yet, say so
   in the report: planning it is the next session's first job.
2. **Decisions.** Write each decision the milestone made or relied on where it applies, as the current
   rule with its reason: `docs/brief.md` (what Magic is and does), `docs/architecture.md` (how it is
   built), `docs/testing.md` (how it is checked). Delete answered questions from `docs/open-questions.md`.
3. **Lessons.** For each thing that went wrong or surprised you (subagent reports, failed tasks, your own
   detours), ask whether it would help most sessions doing that kind of work:
   - **General:** add it as a rule with its reason where that work's reader looks: `AGENTS.md`
     (everyone), a skill (`run-milestone`, `test-failure`), the preamble in `tools/task-prompt.ts`,
     `docs/testing.md`. If a rule already covers it, sharpen that rule instead of adding a second.
   - **One-off:** it goes in the history only.
4. **Prune.** `grep -rn '\b<ID>\b'` over `AGENTS.md`, `.claude/`, `docs/*.md`, `docs/plan`, `tools/`.
   A rule that held only while the milestone ran is deleted; one that still holds is restated without
   the milestone's name ("from M1 on" becomes the rule). Check that paths, commands and numbers the docs
   name in the areas touched still match the code. A rule proven wrong is rewritten, not annotated.
5. **Guides.** Every user-facing feature the milestone added has a guide listed in `docs/features.md`
   (`check-q` enforces the shape, not the truth). Have a strong read-only agent check the guides' steps
   and claims against the code, citing file and line; drafts read well and generalize wrongly. Build the
   site once (`bun run site`) and open a page.
6. **History.** Write `docs/archive/history/<id>.md`, headed `# M1 — Walking skeleton (done <date>,
   branch …, PR …)`: what was built, what turned out wrong, what was left out on purpose, the decisions
   and the options weighed, which docs and skills steps 2–4 changed, and a **Cost** line: sessions,
   subagents, tasks escalated, rough token use. Compare it with the previous history file in one sentence.
7. **Commits.** Logically split commits, docs last. Never one "milestone complete" commit.
8. **PR and CI.** Push, open the PR if it isn't open yet (base: the parent milestone's branch if that is still in review),
   and watch it with `gh pr checks --watch`. On a failure, read `gh run view --log-failed | tail -n 60`
   and follow the `test-failure` skill. **Red or pending CI means not finished.**
9. **Report and stop.** The PR link, the docs and skills changed, bugs filed, the cost line. Merging is
   the owner's call.
