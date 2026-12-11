# runtime

What runs inside an app window. `index.ts` is bundled by `sdk/build.ts` into `lib/runtime.js` (a classic
script loaded before the entry module) and calls `install` from `runtime.ts`:

- `runtime.ts`: the WebSocket to `/__magic/ws` (hello with the `?rev=`, reconnect with backoff, a bounded
  queue while down), console forwarding, error capture (`load`, `window`, `promise`, `render`), `ready`
  after load plus two animation frames, `reload` and `snapshot` handling, and `globalThis.__magic`
  (`RuntimeGlobal`: `reportError`, and `state` in `localStorage` under `magic:state:<key>`).
- `snapshot.ts`: the `a11y-text-v1` text of a DOM subtree.

Tests (`runtime.test.ts`) run `install` on a happy-dom window with a fake WebSocket.
