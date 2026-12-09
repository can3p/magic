# Architecture

How Magic is built, as it is now. What it should become is in [the brief](brief.md); what's next is in
[the plan](implementation-plan.md). There is no product code yet: M1 adds the host, core, runtime and
SDK, and this file grows with them.

## Toolchain

One toolchain, Bun, with a single `package.json` at the root. TypeScript runs directly, without a build
step. Biome lints and formats code (`.ts`, `.tsx`, `.js`, `.json`; not Markdown), `tsc --noEmit` checks
types, `bun test` runs tests. The Bun version is pinned in `package.json` (`packageManager`), and CI reads
it from there.

## Layout

| Path | Holds |
|---|---|
| `host/` `core/` `runtime/` `sdk/` `cli/` | Product code, empty until M1. Each has a README saying what goes there. |
| `examples/` `fixtures/` `evals/` | Reference apps, fake servers and devices, eval prompts. |
| `docs/` | Brief, plan, open questions, scenarios, this file, `testing.md`, `features.md`, `guide/`, `archive/`. |
| `website/` | The site generator (`build.ts`), its page template and assets. |
| `tools/` | Quiet runner (`qrun.ts`), docs checks (`docs-check.ts`), subagent prompt builder (`task-prompt.ts`). |
| `.claude/` | Skills, the SessionStart hook (`bun install` in cloud sessions) and settings. |
| `.github/workflows/` | CI, Pages and Release. |

## Website

`bun run site` writes `site/` from the repo's Markdown: `README.md` is the landing page,
`docs/features.md` the feature list, and each `docs/guide/<feature>.md` a guide page (files starting with
`_` are skipped). Links between published pages are rewritten to their HTML; links to any other repo file
go to it on GitHub. Markdown is rendered by Bun's built-in `Bun.markdown`. The header's download button
points at `releases/latest`, which skips canary prereleases.

## Workflows

| Workflow | Runs on | Does |
|---|---|---|
| `ci.yml` | PRs, pushes to `main` | `bun run check-q` on Ubuntu, Bun's install cache keyed on `bun.lock`. Logs uploaded on failure. |
| `pages.yml` | pushes to `main` | Builds the site and deploys it to GitHub Pages. |
| `release.yml` | pushes to `main`; "Run workflow" | A push refreshes the `canary` prerelease (a moving tag) with a macOS build of that commit. Running it by hand on `main` with a version (`0.2.0`) tags `v0.2.0` and publishes that GitHub Release with generated notes. Both attach `Magic-macos.zip`. |

The macOS build is a placeholder zip until M1 makes the signed dmg. A release's version is the one typed
when running the workflow; the repo holds no version or changelog: the tags and releases are the record.

Repository setting these rely on: Pages source set to "GitHub Actions".
