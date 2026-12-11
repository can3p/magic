# evals

How well does an agent build and change apps through Magic? An eval is a conversation (one prompt per turn) plus a
check of the result. The runner measures tool calls, tokens, cost and time.

```
bun run eval [ids…] [--driver fake|claude-code|api] [--model m] [--baseline]
```

Defaults: every eval, driver `claude-code`, model `claude-haiku-5-5`. Each eval runs in a fresh temp
environment: its own core (apps, data, lib dir, trash), a browser page per app window (WebKit where it launches, else Chromium) (the host's part;
`confirm` is answered no and every grant sheet Allow, Touch ID included) and an MCP connection through `magic mcp`. One line per eval is printed (ok, tool
calls, tokens, cost, seconds), the record goes to `evals/results/<time>-<driver>-<model>.json` (git-ignored),
and when `evals/baseline.json` exists the change against it is printed. `--baseline` also writes that file.

| Eval | What it checks |
|---|---|
| `pomodoro` | Scenario 1, "Make me a pomodoro timer.": an app exists, its window opened, a 25:00 display and a start control, the time goes down after start. |
| `trip` | The M2 demo: a trip planner (collection `trips`), two trips added through `__magic.data` after turn 1, then 10 changes. Every turn wrote, the final app loads without errors, both trips are still in user data. |
| `wrap-site` | Scenario 2, data mode: wrap the fixture news site. The app requests the site's host, the sheet is allowed, the front page's headlines show (read live, not copied into the source) and the broker audited the call. |
| `explore-results` | Scenario 4: explore `results.parquet` (fixture v1) linked as a table; after turn 1 the file is replaced by v2 and the app must show v2's average without a rewrite. |
| `weather` | A keyless API app: three cities from the fixture weather API, each with its live temperature, three audited `net` calls. |

An eval is `evals/<id>/eval.ts` exporting `evalDef`: `{ id, title, prompts, setup?, afterTurn?, check(ctx) }`. `setup({ workDir })` starts fixtures (`world.ts`: the news site and weather API on free ports outside 41000-41999, the results file) and returns `vars` that fill `{{name}}` in the prompts. `ctx` calls
Magic's MCP tools, reads the app's page and its user data, and holds the turns recorded so far, the `vars`, the grant sheets shown, the app's grants and its audit log (`types.ts`).

## Drivers

- `fake`: scripted MCP calls that build tiny apps which pass the checks. No model; CI runs it (`evals.test.ts`).
- `claude-code`: `claude -p --output-format stream-json --verbose` with an MCP config naming only Magic,
  `--strict-mcp-config`, no built-in tools, only `mcp__magic` and MCP resource reading allowed. Later turns use
  `--resume`. Tool calls, tokens, cost and turns come from the stream (`drivers/stream.ts`, tested on a recorded
  sample). Uses the owner's Claude plan: run it sparingly.
- `api`: a tool loop over the Messages API with `fetch`; needs `ANTHROPIC_API_KEY`. Not run in CI.

Adding an eval: a directory with `eval.ts`, a case in `drivers/fake.ts` so CI covers it, and a mutation test in `evals.test.ts` that shows its check can fail.
