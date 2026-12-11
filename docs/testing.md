# Testing

How Magic is checked. Every check runs through the quiet scripts, locally and in CI alike.

## Quiet scripts

| Command | Runs |
|---|---|
| `bun run check-q` | All four steps below, in parallel. Run it before every commit; CI runs it on every PR. |
| `bun run test-q [path…]` | `bun test`, on the given files or directories. |
| `bun run lint-q [path…]` | Biome lint and format check. `bunx biome check --write <path>` fixes what it can. |

They print one line on success (`check-q: ok lint types tests docs (0.3s)`). On failure they print the
failing step, its failing items (at most 15) and the step's log in `.q/<step>.log`; `grep` that log rather
than reading it. With `CI=true` the whole log of a failing step is printed too. Triage is the
`test-failure` skill.

| Step | Tool | Fails on |
|---|---|---|
| `lint` | Biome | lint findings, unformatted code |
| `types` | `tsc --noEmit` | type errors anywhere in the repo |
| `tests` | `bun test` | a failing `*.test.ts`; `tools/workflows.test.ts` also fails on a GitHub workflow that doesn't parse (GitHub reports one only as a failed run after the event) |
| `docs` | `tools/docs-check.ts` | see below |

## Docs checks

- Every `docs/guide/<feature>.md` (except `_`-prefixed files such as `_template.md`) is listed in
  `docs/features.md`, and every guide listed there exists.
- Every guide has the sections `## What it does`, `## Try it` (with numbered steps) and `## Limits`.
- Every relative Markdown link in the repo's `.md` files points at a file that exists. Links inside code
  spans and fenced blocks are ignored; anchors aren't checked.

## Checks, the trip test and evals

- **`checks.ts`** is an app's own test file (see `sdk/REFERENCE.md`). It does not run in `check-q`: it runs in
  the app's window, on every `app_write` and `app_revert`, inside the hidden copy that is tried before the
  change is swapped in. A failing check keeps the change out and comes back in the write's result.
  `examples/trip/checks.ts` is a model; `examples/examples.test.ts` only checks that it exists and is shaped
  right.
- **The trip integration test** (`tests/integration/trip.test.ts`) is the live-loop demo through a real MCP client: ten
  changes to a running trip planner with no loss of data or UI state, changes that must be refused, a revert, a
  dataset update that orphans a mark, a relaunch, and delete then recreate under the same name.
- **Evals** (`bun run eval [ids…] [--driver fake|claude-code|api] [--model m] [--baseline]`) measure how well an
  agent builds and changes apps: tool calls, tokens, cost and time per eval, recorded in
  `evals/results/` (git-ignored) and compared with `evals/baseline.json` when it exists; `--baseline` rewrites
  the baseline. The `claude-code` driver (the default) uses the owner's Claude plan, so run it sparingly and
  never in CI. CI runs only the `fake` driver, scripted MCP calls, through `evals/evals.test.ts`. An eval's
  check judges the final app and data, not each step: agents take different routes to a right result.
  `evals/baseline.json` is generated, so Biome skips it. Details:
  [evals/README.md](../evals/README.md).

## Fixtures

`fixtures/` (see [fixtures/README.md](../fixtures/README.md)) holds the fake outside world that tests, evals and
demos run against. `bun fixtures/serve.ts` starts the servers; tests call `startFixtures` with port 0.

| Fixture | Where | What |
|---|---|---|
| News site | `fixtures/site/`, port 8401 | "Fixture News": 60 server-rendered posts over three pages, detail pages, no scripts. |
| Weather API | `fixtures/api/`, port 8402 | Keyless JSON: `/cities`, `/forecast?city=`; five days per city; the `examples/weather` app runs on it. |
| `results.parquet` | `fixtures/datasets/results/v1`, `v2` | About 1,000 benchmark runs; v2 keeps the rows and changes most scores, to prove a linked file reloads. |
| Tiles | `fixtures/tiles/`, port 8403 | Deterministic PNG tiles for the SDK `Map`. |
| Monuments | `fixtures/datasets/monuments/` | A bundled dataset in CSV, JSON and SQLite, v1 and v2. |

`tests/integration/capabilities.test.ts` drives scenario 2 (wrap the news site), scenario 4 (the Parquet file,
rerun) and the weather app through the real core, with the test playing the host and answering grant sheets.
`core/drivers/drivers.test.ts` fails on a driver that lacks a part of the driver recipe.

## Writing tests

- Tests sit next to their code as `<name>.test.ts` and use `bun:test`.
- A test must fail when the behavior it names breaks. Verify that once per change with a mutation: break
  the code, watch the test fail, restore it.
- Tests that need files write them to a fresh `mkdtemp` directory, never into the repo.
- Compare generated binaries (SQLite files, archives) by their content, never byte for byte: the same data
  gives different bytes across library versions.
- `tests/integration/` drives the whole agent loop through a real MCP client and `magic mcp`, with
  Playwright pages playing the host. It runs inside `check-q`: WebKit in CI, Chromium where WebKit isn't
  installed (`MAGIC_IT_BROWSER` picks). Anything else that opens Playwright pages in `check-q` (the eval
  host does) picks the same way, since CI installs only WebKit.
- A runtime or SDK change is proven in the real loop too, not only in happy-dom: an integration test that
  writes an app through MCP and reads its snapshot.
- Code that only runs inside Electrobun (`host/app/`) can't run on Linux: keep its logic in tested
  `host/*.ts` modules and prove the rest with `host-mac.yml`, which records raw values (frames, versions,
  errors) in its report, so a failure says why without another run. Its checks take the user's path, not
  a shortcut: `open Foo.app` launching a stub proved nothing about Spotlight, which only lists bundles
  LaunchServices registered as applications.
