// The runtime's pieces. `install` wires them to a window; index.ts calls it with the real globals and
// tests call it with a happy-dom window and a fake WebSocket.

import {
  type CoreToRuntime,
  type ErrorSource,
  type LogLevel,
  RUNTIME_WS_PATH,
  type RuntimeGlobal,
  type RuntimeToCore,
} from "../core/contracts.ts";
import { snapshot } from "./snapshot.ts";

export const MAX_LOG_CHARS = 2000;
export const MAX_QUEUE = 200;
const STATE_PREFIX = "magic:state:";
const LEVELS: LogLevel[] = ["log", "info", "warn", "error", "debug"];

// ───────────────────────────── Stringifying ─────────────────────────────

const cut = (s: string, max = MAX_LOG_CHARS): string => (s.length > max ? `${s.slice(0, max)}…` : s);

/** One console argument as text: errors with their message, objects as JSON (cycles marked). */
export function stringify(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  if (typeof arg === "function") return `[Function ${arg.name || "anonymous"}]`;
  if (typeof arg === "symbol" || typeof arg === "bigint" || arg === undefined) return String(arg);
  try {
    const seen = new WeakSet<object>();
    const json = JSON.stringify(arg, (_k, v) => {
      if (typeof v === "bigint") return String(v);
      if (v instanceof Error) return `${v.name}: ${v.message}`;
      if (typeof v === "object" && v !== null) {
        if (seen.has(v)) return "[Circular]";
        seen.add(v);
      }
      return v;
    });
    return json ?? String(arg);
  } catch {
    return String(arg);
  }
}

export const formatArgs = (args: unknown[]): string => cut(args.map(stringify).join(" "));

function describeError(e: unknown): { message: string; stack?: string } {
  if (e instanceof Error) return { message: e.message || e.name, ...(e.stack ? { stack: e.stack } : {}) };
  if (typeof e === "object" && e !== null && "message" in e) {
    const m = (e as { message: unknown }).message;
    return { message: stringify(m) };
  }
  return { message: stringify(e) };
}

const LOAD_FAILURE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Failed to resolve module specifier|Unable to resolve module|does not provide an export named/i;

// ───────────────────────────── Connection ─────────────────────────────

export type SocketLike = {
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror?: ((ev?: unknown) => void) | null;
};
export type SocketCtor = new (url: string) => SocketLike;

export type Connection = {
  send(msg: RuntimeToCore): void;
  /** Called with each parsed message from the core. */
  onMessage: ((msg: CoreToRuntime) => void) | null;
  /** Called after each (re)connect, after hello went out. */
  onOpen: (() => void) | null;
};

/**
 * A WebSocket that says hello on every open, reconnects with backoff, and holds up to `maxQueue` messages
 * (the oldest dropped first) while it is down.
 */
export function connect(opts: {
  url: string;
  rev?: string;
  WebSocket: SocketCtor;
  setTimeout: (fn: () => void, ms: number) => unknown;
  maxQueue?: number;
}): Connection {
  const queue: string[] = [];
  const max = opts.maxQueue ?? MAX_QUEUE;
  let sock: SocketLike | null = null;
  let open = false;
  let attempt = 0;

  const conn: Connection = {
    onMessage: null,
    onOpen: null,
    send(msg) {
      const data = JSON.stringify(msg);
      if (open && sock) {
        sock.send(data);
        return;
      }
      queue.push(data);
      if (queue.length > max) queue.shift();
    },
  };

  const start = () => {
    let s: SocketLike;
    try {
      s = new opts.WebSocket(opts.url);
    } catch {
      retry();
      return;
    }
    sock = s;
    s.onopen = () => {
      open = true;
      attempt = 0;
      s.send(JSON.stringify({ t: "hello", ...(opts.rev ? { rev: opts.rev } : {}) } satisfies RuntimeToCore));
      for (const d of queue.splice(0)) s.send(d);
      conn.onOpen?.();
    };
    s.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        conn.onMessage?.(JSON.parse(ev.data) as CoreToRuntime);
      } catch {
        // a malformed frame is ignored
      }
    };
    s.onclose = () => {
      if (sock !== s) return;
      open = false;
      sock = null;
      retry();
    };
  };
  const retry = () => {
    const delay = Math.min(250 * 2 ** attempt, 5000);
    attempt++;
    opts.setTimeout(start, delay);
  };
  start();
  return conn;
}

// ───────────────────────────── Core messages ─────────────────────────────

/** Acts on one message from the core: reload the page, or answer a snapshot request. */
export function handleCoreMessage(
  msg: CoreToRuntime,
  deps: { send(msg: RuntimeToCore): void; replace(url: string): void; body(): Node },
): void {
  if (msg.t === "reload") deps.replace(`/?rev=${encodeURIComponent(msg.rev)}`);
  else if (msg.t === "snapshot") deps.send({ t: "snapshot", id: msg.id, text: snapshot(deps.body()) });
}

// ───────────────────────────── State ─────────────────────────────

export function makeState(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): RuntimeGlobal["state"] {
  return {
    get(key) {
      try {
        const raw = storage.getItem(STATE_PREFIX + key);
        return raw === null ? undefined : JSON.parse(raw);
      } catch {
        return undefined;
      }
    },
    set(key, value) {
      try {
        if (value === undefined) storage.removeItem(STATE_PREFIX + key);
        else storage.setItem(STATE_PREFIX + key, JSON.stringify(value));
      } catch {
        // quota or serialization failure: state is best effort
      }
    },
  };
}

// ───────────────────────────── Install ─────────────────────────────

export type Env = {
  win: Window & typeof globalThis;
  WebSocket: SocketCtor;
  console: Console;
  setTimeout: (fn: () => void, ms: number) => unknown;
};

/** Wires everything to `env.win`. Returns the connection (for tests). */
export function install(env: Env): Connection {
  const { win } = env;
  const rev = new URLSearchParams(win.location.search).get("rev") ?? undefined;
  const proto = win.location.protocol === "https:" ? "wss" : "ws";
  const conn = connect({
    url: `${proto}://${win.location.host}${RUNTIME_WS_PATH}`,
    ...(rev ? { rev } : {}),
    WebSocket: env.WebSocket,
    setTimeout: env.setTimeout,
  });
  let readySent = false;
  const sendReady = () => {
    readySent = true;
    conn.send({ t: "ready", ...(rev ? { rev } : {}) });
  };
  // After a core restart the new core has not seen ready.
  conn.onOpen = () => {
    if (readySent) sendReady();
  };
  conn.onMessage = (msg) =>
    handleCoreMessage(msg, {
      send: conn.send,
      replace: (url) => win.location.replace(url),
      body: () => win.document.body,
    });

  const reportError = (error: unknown, source: ErrorSource) => {
    const { message, stack } = describeError(error);
    conn.send({ t: "error", source, message, ...(stack ? { stack } : {}), ts: Date.now() });
  };

  // console.*
  for (const level of LEVELS) {
    const original = env.console[level]?.bind(env.console);
    env.console[level] = (...args: unknown[]) => {
      original?.(...args);
      conn.send({ t: "log", level, text: formatArgs(args), ts: Date.now() });
    };
  }

  const loadFailures = new Set<string>();
  // Errors. Capture phase, so a failing <script> (which does not bubble) is seen too.
  win.addEventListener(
    "error",
    (ev: Event) => {
      const target = ev.target as Element | null;
      if (target && target !== (win as unknown) && target.nodeType === 1) {
        const tag = target.tagName.toLowerCase();
        const url = target.getAttribute("src") ?? target.getAttribute("href") ?? "";
        const message = `Failed to load ${url}`;
        // A failing import can raise the error on the element and again on the window: report it once.
        if ((tag === "script" || tag === "link") && !loadFailures.has(message)) {
          loadFailures.add(message);
          conn.send({ t: "error", source: "load", message, ts: Date.now() });
        }
        return;
      }
      const e = ev as ErrorEvent;
      const { message, stack } = e.error
        ? describeError(e.error)
        : { message: e.message || "Script error", stack: undefined };
      const text = e.error ? message : e.message || message;
      conn.send({
        t: "error",
        source: LOAD_FAILURE.test(text) ? "load" : "window",
        message: text,
        ...(stack ? { stack } : {}),
        ts: Date.now(),
      });
    },
    true,
  );
  win.addEventListener("unhandledrejection", (ev: Event) => {
    const { message, stack } = describeError((ev as PromiseRejectionEvent).reason);
    conn.send({
      t: "error",
      source: LOAD_FAILURE.test(message) ? "load" : "promise",
      message,
      ...(stack ? { stack } : {}),
      ts: Date.now(),
    });
  });

  // M2 stubs (task D): the real data transport, shadow mode and swap disposal.
  const magic: RuntimeGlobal = {
    reportError,
    state: makeState(win.localStorage),
    data: {
      ready: Promise.resolve(),
      current: () => ({ seq: 0, docs: [] }),
      subscribe: () => () => {},
      write: () => Promise.reject(new Error("user data is not implemented yet")),
    },
    shadow: false,
    onDispose: () => {},
  };
  (win as unknown as { __magic: RuntimeGlobal }).__magic = magic;

  // ready: after load, then two animation frames (or a short timeout where frames do not run).
  const afterLoad = () => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      sendReady();
    };
    env.setTimeout(finish, 500);
    const raf = win.requestAnimationFrame?.bind(win);
    if (raf) raf(() => raf(finish));
    else env.setTimeout(finish, 32);
  };
  if (win.document.readyState === "complete") afterLoad();
  else win.addEventListener("load", afterLoad, { once: true });

  return conn;
}
