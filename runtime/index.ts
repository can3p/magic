// Bundled by sdk/build.ts into lib/runtime.js (a classic script, loaded before the entry module).

import { install, type SocketCtor } from "./runtime.ts";

install({
  win: window,
  WebSocket: WebSocket as unknown as SocketCtor,
  console,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
});
