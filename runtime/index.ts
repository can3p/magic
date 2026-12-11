// Bundled by sdk/build.ts into lib/runtime.js (a classic script, loaded before the entry module).

import { install, type SocketCtor } from "./runtime.ts";

// The runtime's own timer, taken before app code can see (or a swap patch) the global.
const rawSetTimeout = window.setTimeout.bind(window);

install({
  win: window,
  WebSocket: WebSocket as unknown as SocketCtor,
  console,
  setTimeout: (fn, ms) => rawSetTimeout(fn, ms),
});
