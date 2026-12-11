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

## Writing tests

- Tests sit next to their code as `<name>.test.ts` and use `bun:test`.
- A test must fail when the behavior it names breaks. Verify that once per change with a mutation: break
  the code, watch the test fail, restore it.
- Tests that need files write them to a fresh `mkdtemp` directory, never into the repo.
- `tests/integration/` drives the whole agent loop through a real MCP client and `magic mcp`, with
  Playwright pages playing the host. It runs inside `check-q`: WebKit in CI, Chromium where WebKit isn't
  installed (`MAGIC_IT_BROWSER` picks).
- Code that only runs inside Electrobun (`host/app/`) can't run on Linux: keep its logic in tested
  `host/*.ts` modules and prove the rest with `host-mac.yml`, which records raw values (frames, versions,
  errors) in its report, so a failure says why without another run.
