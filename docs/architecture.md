# Architecture

How Magic is built, as it is now. What it should become is in [the brief](brief.md); what's next is in
[the plan](implementation-plan.md). There is no product code yet: M1 adds the host, core, runtime and
SDK, and this file grows with them.

## Desktop shell

The host is [Electrobun](https://electrobun.dev) 2.x: a Bun main process on the system webview
(WKWebView), with a tray, an updater fed from static files (GitHub Releases) and ad-hoc or Developer ID
signing. Its SDK and build tools come through Hutch (`hutch electrobun build`), not npm. Chosen over Swift +
Sparkle to keep one language (spike S0, M1).

Electrobun can't register a custom URL scheme that answers dynamically, so apps are not `app://` origins.
The core serves each app on a loopback port of its own (`http://127.0.0.1:<port>/`), which makes each app
its own origin, and each app window gets its own storage partition. Builds are ad-hoc signed until there
is an Apple Developer ID (Q3).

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
points at `releases/latest`, which skips prereleases.

## Workflows

| Workflow | Runs on | Does |
|---|---|---|
| `ci.yml` | PRs, pushes to `main` | `bun run check-q` on Ubuntu, Bun's install cache keyed on `bun.lock`. Logs uploaded on failure. |
| `pages.yml` | pushes to `main` | Builds the site and deploys it to GitHub Pages. |
| `release.yml` | a published release | Publishing a release in GitHub's UI (tag `vX.Y.Z`) builds that tag on macOS and attaches `Magic-macos.zip`. No per-merge canary: the free plan's macOS minutes don't cover it (Q9). |

The macOS build is a placeholder zip until M1 makes the signed dmg. A release's version is its tag; the repo holds no version or changelog: the tags and releases are the record.

Repository setting these rely on: Pages source set to "GitHub Actions".
