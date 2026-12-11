# runtime

What runs inside an app window. `index.ts` is bundled by `sdk/build.ts` into `lib/runtime.js` (a classic
script loaded before the entry module) and calls `install` from `runtime.ts`:

- `runtime.ts`: the WebSocket to `/__magic/ws` (hello with the `?v=`, reconnect with backoff, a bounded
  queue while down), console forwarding, error capture (`load`, `window`, `promise`, `render`), `ready`
  after load plus two animation frames, and `globalThis.__magic` (`RuntimeGlobal`: `reportError`, `state`
  in `localStorage` under `magic:state:<key>`, `data`, `shadow`, `onDispose`). It handles the core's messages:
  - `reload` goes to `/?v=<rev>`; `snapshot` answers the page text; `eval` runs `js` as a function body
    (when it contains `return`) or an expression, answering JSON cut to `EVAL_MAX_CHARS`.
  - `swap` runs the `onDispose` functions, stops what app code started since the last load or swap
    (`generation.ts`), imports `/<entry>?v=<rev>`, waits for the render, restores scroll and focus (by id,
    else accessible name) and answers `swapped`; any failure answers `ok:false` and reloads.
  - `try` adds a hidden same-origin iframe at `/?v=<v>&shadow=1`, waits for its ready, runs `checks.ts`
    inside it (`checks.ts`: `t`, 2 s each, 5 s in all), answers `attempt` and removes the iframe.
- A shadow (`shadow=1`) opens no socket. Its `store()` state and user data are in-memory copies of the
  parent's, taken through `parent.__magicHost`; errors and readiness go to the parent the same way.
- `data.ts`: the `DataTransport` (`data.sync` after every connect, feed and snapshot in, writes acked or
  rejected) and the in-memory fork a shadow uses.
- `snapshot.ts`: the `a11y-text-v1` text of a DOM subtree, and the name lookup `t` uses. Besides the basic roles
  it prints `tablist`, `tab` (`selected`), `tabpanel`, `dialog` (`modal`) and tables: `table`, then one line per row,
  `row "a | b"` (the header row as `columnheader "A | B"`); a row holding controls lists its `cell`s instead.

Tests (`runtime.test.ts`, `live.test.ts`) run `install` on happy-dom windows with a fake WebSocket, a fake
module importer and, for shadows, a second window installed with the parent's `__magicHost`.
