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
| `release.yml` | pushes to `main` | release-please keeps a release PR from the conventional commits; merging it tags `vX.Y.Z` and creates the release, and a macOS job attaches `Magic-macos.zip`. Any other push refreshes the `canary` prerelease (a moving tag) with a build of that commit. |

The macOS build is a placeholder zip until M1 makes the signed dmg. Versions come from release-please
(`release-please-config.json`, `.release-please-manifest.json`, `package.json`'s `version`); the first
release is 0.1.0. The canary build runs even when release-please fails.

Repository settings these rely on: Pages source set to "GitHub Actions", and Actions allowed to create
pull requests (Settings → Actions → General) so release-please can open its PR.
