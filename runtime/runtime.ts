// The runtime's pieces. `install` wires them to a window; index.ts calls it with the real globals and
// tests call it with a happy-dom window and a fake WebSocket.

import {
  CapError,
  CHECKS_FILE,
  type CoreToRuntime,
  type ErrorSource,
  EVAL_MAX_CHARS,
  type GrantStatus,
  type LogLevel,
  type PageError,
  RUNTIME_KEY_PARAM,
  RUNTIME_WS_PATH,
  type RuntimeGlobal,
  type RuntimeToCore,
  SHADOW_PARAM,
  type StoredDoc,
  VERSION_PARAM,
} from "../core/contracts.ts";
import { makeLiveCaps, makeShadowCaps, type ShadowCaps } from "./caps.ts";
import { type CheckPage, runChecks } from "./checks.ts";
import { makeForkData, makeLiveData } from "./data.ts";
import { recordDrafts, restoreDrafts } from "./drafts.ts";
import { track } from "./generation.ts";
import { describe, findByName, snapshot } from "./snapshot.ts";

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

/** The warning for a CSP block: what was blocked, and the Magic way to reach it. */
export function cspHint(directive: string, blocked: string): string {
  const what = `Magic's sandbox blocked ${blocked || "a request"} (${directive || "CSP"}).`;
  if (
    directive.startsWith("connect-src") ||
    directive.startsWith("img-src") ||
    directive.startsWith("default-src")
  ) {
    return `${what} Apps reach other hosts only through capabilities: request the host in app.json ("capabilities": { "net": ["host[:port]"] }) and use net from "magic" (net.json, net.fetch, net.image); see magic://sdk.`;
  }
  return `${what} Only the app's own files and "magic", "preact", "preact/hooks" and "@preact/signals" load; see magic://sdk.`;
}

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
  /** Called when an open socket closes. */
  onClose: (() => void) | null;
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
    onClose: null,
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
      conn.onClose?.();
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

/** Acts on the simple messages from the core: reload the page, or answer a snapshot request. */
export function handleCoreMessage(
  msg: CoreToRuntime,
  deps: { send(msg: RuntimeToCore): void; replace(url: string): void; body(): Node },
): void {
  if (msg.t === "reload") deps.replace(`/?${VERSION_PARAM}=${encodeURIComponent(msg.rev)}`);
  else if (msg.t === "snapshot") deps.send({ t: "snapshot", id: msg.id, text: snapshot(deps.body()) });
}

// ───────────────────────────── eval ─────────────────────────────

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (...args: unknown[]) => Promise<unknown>;

/**
 * Runs `js` as an async function body when it contains `return`, else as an expression (`await` allowed).
 * The result is JSON (`String(x)` when that fails), cut to EVAL_MAX_CHARS.
 */
export async function evaluate(js: string, win: Window): Promise<string> {
  const names = ["window", "document"];
  let fn: (...args: unknown[]) => Promise<unknown>;
  if (/\breturn\b/.test(js)) fn = new AsyncFunction(...names, js);
  else {
    try {
      fn = new AsyncFunction(...names, `return (${js}\n)`);
    } catch {
      fn = new AsyncFunction(...names, js);
    }
  }
  const value = await fn(win, win.document);
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    text = undefined;
  }
  return (text ?? String(value)).slice(0, EVAL_MAX_CHARS);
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

/** Storage that lives only in memory, for a shadow. */
function memoryStorage(seed: Record<string, string>): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const m = new Map(Object.entries(seed));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

// ───────────────────────────── Shadows ─────────────────────────────

/** What a shadow page hands its parent when it is ready. */
export type ShadowPage = CheckPage & { importModule(url: string): Promise<unknown> };

/**
 * How a shadow and its parent page's runtime talk (same origin, so the shadow reaches it as
 * `parent.__magicHost`). The shadow opens no socket: errors and readiness go through here.
 */
export type ShadowHost = {
  /** Copies of the parent's `magic:state:` localStorage entries and user data. */
  fork(): {
    state: Record<string, string>;
    data: { seq: number; docs: StoredDoc[] };
    /** The parent's grants as of the fork. */
    grants: GrantStatus[];
  };
  /** Capability calls of the shadow of version `v`: the parent sends them flagged `shadow`. */
  caps(v: string): ShadowCaps;
  error(v: string, e: PageError): void;
  ready(v: string, page: ShadowPage): void;
};

export const SHADOW_READY_MS = 4000;

// ───────────────────────────── Install ─────────────────────────────

export type Env = {
  win: Window & typeof globalThis;
  WebSocket: SocketCtor;
  console: Console;
  /** Must be the unpatched timer: the runtime's own timers are not stopped by a swap. */
  setTimeout: (fn: () => void, ms: number) => unknown;
  /** `import(url)` in the page; tests pass a fake. */
  importModule?: (url: string) => Promise<unknown>;
  /** A shadow's parent runtime; default `window.parent.__magicHost`. */
  host?: ShadowHost;
  /** How long the parent waits for a shadow's ready. */
  shadowReadyMs?: number;
};

export const KEY_PARAM = RUNTIME_KEY_PARAM;
const KEY_STORE = "magic:key";

/**
 * The runtime key the core put in the window URL's fragment: kept in sessionStorage (it survives reloads
 * and `/?v=` navigations, which drop the fragment) and taken off the address. Undefined without one.
 */
function takeKey(win: Window): string | undefined {
  const hash = new URLSearchParams(win.location.hash.slice(1));
  const fresh = hash.get(KEY_PARAM);
  if (fresh) {
    hash.delete(KEY_PARAM);
    const rest = hash.toString();
    win.history.replaceState(
      win.history.state,
      "",
      `${win.location.pathname}${win.location.search}${rest ? `#${rest}` : ""}`,
    );
    try {
      win.sessionStorage.setItem(KEY_STORE, fresh);
    } catch {
      // storage refused: this load still connects
    }
    return fresh;
  }
  try {
    return win.sessionStorage.getItem(KEY_STORE) ?? undefined;
  } catch {
    return undefined;
  }
}

const sleepWith = (st: Env["setTimeout"]) => (ms: number) => new Promise<void>((r) => void st(r, ms));

/** Wires everything to `env.win`. Returns the connection (for tests). */
export function install(env: Env): Connection {
  const { win } = env;
  const params = new URLSearchParams(win.location.search);
  let rev = params.get(VERSION_PARAM) ?? undefined;
  const isShadow = params.get(SHADOW_PARAM) === "1";
  const importModule = env.importModule ?? ((url: string) => import(/* @vite-ignore */ url));
  const raf = win.requestAnimationFrame?.bind(win);
  const sleep = sleepWith(env.setTimeout);
  const now = () => Date.now();

  const host: ShadowHost | undefined = isShadow
    ? (env.host ??
      (win.parent !== win ? (win.parent as unknown as { __magicHost?: ShadowHost }).__magicHost : undefined))
    : undefined;
  const fork = isShadow ? host?.fork() : undefined;

  let conn: Connection;
  if (isShadow) {
    // A shadow opens no socket and sends nothing: errors and readiness go to its parent.
    conn = {
      onMessage: null,
      onOpen: null,
      onClose: null,
      send(msg) {
        if (msg.t === "error") {
          host?.error(rev ?? "", {
            source: msg.source,
            message: msg.message,
            ...(msg.stack ? { stack: msg.stack } : {}),
          });
        }
      },
    };
  } else {
    const proto = win.location.protocol === "https:" ? "wss" : "ws";
    const key = takeKey(win);
    conn = connect({
      url: `${proto}://${win.location.host}${RUNTIME_WS_PATH}${key ? `?${KEY_PARAM}=${encodeURIComponent(key)}` : ""}`,
      ...(rev ? { rev } : {}),
      WebSocket: env.WebSocket,
      setTimeout: env.setTimeout,
    });
  }
  const live = isShadow ? undefined : makeLiveData(conn.send);
  const liveCaps = isShadow ? undefined : makeLiveCaps({ send: conn.send, setTimeout: env.setTimeout });

  let readySent = false;
  const page: ShadowPage = { win, doc: win.document, importModule };
  const sendReady = () => {
    readySent = true;
    if (isShadow) host?.ready(rev ?? "", page);
    else conn.send({ t: "ready", ...(rev ? { rev } : {}) });
  };
  // After a core restart the new core has not seen ready, and the data feed must resume.
  conn.onOpen = () => {
    live?.sync();
    liveCaps?.onOpen();
    if (readySent) sendReady();
  };

  conn.onClose = () => liveCaps?.onClose();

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

  // The sandbox's CSP blocked something: say how to reach it the Magic way (agents read this in app_logs).
  const cspSeen = new Set<string>();
  win.addEventListener("securitypolicyviolation", (ev: Event) => {
    const e = ev as Event & { blockedURI?: string; effectiveDirective?: string; violatedDirective?: string };
    const directive = e.effectiveDirective || e.violatedDirective || "";
    const what = `${directive} ${e.blockedURI ?? ""}`;
    if (cspSeen.has(what)) return;
    cspSeen.add(what);
    conn.send({ t: "log", level: "warn", text: cspHint(directive, e.blockedURI ?? ""), ts: Date.now() });
  });

  // Everything the runtime itself starts is made above or through `gen.originals`; what app code starts
  // from here on is stopped at the next swap.
  const gen = track(win);

  const disposers: (() => void)[] = [];
  const state = makeState(isShadow ? memoryStorage(fork?.state ?? {}) : win.localStorage);
  const magic: RuntimeGlobal = {
    reportError,
    state,
    data: isShadow
      ? makeForkData(fork?.data ?? { seq: 0, docs: [] })
      : (live as NonNullable<typeof live>).transport,
    caps: liveCaps ? liveCaps.transport : makeShadowCaps(host?.caps(rev ?? ""), fork?.grants ?? []),
    shadow: isShadow,
    onDispose: (fn) => void disposers.push(fn),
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
    if (raf) raf(() => raf(finish));
    else env.setTimeout(finish, 32);
  };
  if (win.document.readyState === "complete") afterLoad();
  else gen.originals.addEventListener.call(win, "load", afterLoad, { once: true });

  // ───── swap ─────
  const settle = () =>
    new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      env.setTimeout(finish, 500);
      if (raf) raf(() => raf(finish));
      else env.setTimeout(finish, 32);
    });

  const focusOf = () => {
    const el = win.document.activeElement as HTMLInputElement | null;
    if (!el || el === win.document.body || el === (win.document.documentElement as unknown)) return null;
    const d = describe(el);
    return {
      id: el.id || undefined,
      role: d?.role,
      name: d?.name || undefined,
      start: typeof el.selectionStart === "number" ? el.selectionStart : undefined,
      end: typeof el.selectionEnd === "number" ? el.selectionEnd : undefined,
    };
  };
  const restoreFocus = (f: ReturnType<typeof focusOf>) => {
    if (!f) return;
    const doc = win.document;
    let el: Element | null = f.id ? doc.getElementById(f.id) : null;
    if (!el && f.name && f.role) el = findByName(doc.body as unknown as Node, f.name, [f.role]);
    if (!el) return;
    (el as HTMLElement).focus();
    const input = el as HTMLInputElement;
    try {
      if (f.start !== undefined && f.end !== undefined && input.setSelectionRange) {
        input.setSelectionRange(f.start, f.end);
      }
    } catch {
      // not a text field
    }
  };

  const swap = async (newRev: string, entry: string) => {
    try {
      const scroll = { x: win.scrollX ?? 0, y: win.scrollY ?? 0 };
      const focus = focusOf();
      const drafts = recordDrafts(win.document);
      const touched = new Set<Element>();
      const mark = (e: Event) => void (e.target && touched.add(e.target as Element));
      gen.originals.addEventListener.call(win, "input", mark, true);
      gen.originals.addEventListener.call(win, "change", mark, true);
      for (const fn of disposers.splice(0)) {
        try {
          fn();
        } catch (e) {
          reportError(e, "window");
        }
      }
      gen.clear();
      rev = newRev;
      await importModule(`/${entry}?${VERSION_PARAM}=${encodeURIComponent(newRev)}`);
      await settle();
      win.scrollTo?.(scroll.x, scroll.y);
      win.removeEventListener("input", mark, true);
      win.removeEventListener("change", mark, true);
      restoreDrafts(win, drafts, touched);
      restoreFocus(focus);
      conn.send({ t: "swapped", rev: newRev, ok: true });
    } catch (e) {
      conn.send({ t: "swapped", rev: newRev, ok: false, error: describeError(e).message });
      win.location.replace(`/?${VERSION_PARAM}=${encodeURIComponent(newRev)}`);
    }
  };

  // ───── try (parent side of a shadow) ─────
  type Entry = {
    errors: PageError[];
    page?: ShadowPage;
    ready: Promise<void>;
    markReady(): void;
    /** The shadow's open streams, closed when it is removed. */
    streams: Set<{ close(): void }>;
  };
  const shadows = new Map<string, Entry>();
  if (!isShadow) {
    const parentHost: ShadowHost = {
      fork() {
        const stateCopy: Record<string, string> = {};
        try {
          for (let i = 0; i < win.localStorage.length; i++) {
            const k = win.localStorage.key(i);
            if (k?.startsWith(STATE_PREFIX)) stateCopy[k] = win.localStorage.getItem(k) ?? "";
          }
        } catch {
          // no storage: the shadow starts empty
        }
        return { state: stateCopy, data: magic.data.current(), grants: magic.caps.status() };
      },
      caps(v) {
        const via = (liveCaps as NonNullable<typeof liveCaps>).shadowTransport;
        const entry = shadows.get(v);
        const gone = () => Promise.reject(new CapError("failed", "the shadow is gone"));
        return {
          call: (d, m, a) => (shadows.get(v) ? via.call(d, m, a) : gone()),
          subscribe(d, m, a, onEvent, onEnd) {
            if (!entry || shadows.get(v) !== entry) return { ready: gone(), close() {} };
            const s = via.subscribe(d, m, a, onEvent, onEnd);
            entry.streams.add(s);
            return {
              ready: s.ready,
              close() {
                entry.streams.delete(s);
                s.close();
              },
            };
          },
        };
      },
      error: (v, e) => void shadows.get(v)?.errors.push(e),
      ready(v, p) {
        const entry = shadows.get(v);
        if (!entry) return;
        entry.page = p;
        entry.markReady();
      },
    };
    (win as unknown as { __magicHost: ShadowHost }).__magicHost = parentHost;
  }

  const tryCandidate = async (id: number, v: string, wantChecks: boolean) => {
    let markReady!: () => void;
    const entry: Entry = {
      errors: [],
      ready: new Promise<void>((r) => {
        markReady = r;
      }),
      markReady: () => markReady(),
      streams: new Set(),
    };
    shadows.set(v, entry);
    const doc = win.document;
    const frame = doc.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("tabindex", "-1");
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${win.innerWidth || 1024}px;height:${win.innerHeight || 768}px;border:0;opacity:0;pointer-events:none`;
    frame.setAttribute("src", `/?${VERSION_PARAM}=${encodeURIComponent(v)}&${SHADOW_PARAM}=1`);
    let checks: Awaited<ReturnType<typeof runChecks>> = [];
    let text: string | undefined;
    try {
      (doc.body ?? doc.documentElement).appendChild(frame);
      let timer: unknown;
      const timedOut = new Promise<false>((r) => {
        timer = env.setTimeout(() => r(false), env.shadowReadyMs ?? SHADOW_READY_MS);
      });
      const loaded = await Promise.race([entry.ready.then(() => true as const), timedOut]);
      (timer as { unref?(): void } | undefined)?.unref?.();
      if (!loaded || !entry.page) {
        entry.errors.push({ source: "load", message: "the candidate did not finish loading in time" });
      } else {
        const shadowPage = entry.page;
        if (wantChecks) {
          try {
            const mod = (await shadowPage.importModule(
              `/${CHECKS_FILE}?${VERSION_PARAM}=${encodeURIComponent(v)}`,
            )) as {
              default?: unknown;
            };
            checks = await runChecks(mod.default, shadowPage, { sleep, now, setTimeout: env.setTimeout });
          } catch (e) {
            checks = [{ name: CHECKS_FILE, ok: false, message: describeError(e).message, ms: 0 }];
          }
        }
        await sleep(0); // errors raised by the last check's effects
        text = snapshot(shadowPage.doc.body as unknown as Node);
      }
    } catch (e) {
      entry.errors.push({ source: "load", message: describeError(e).message });
    } finally {
      frame.remove();
      shadows.delete(v);
      for (const s of [...entry.streams]) s.close();
      entry.streams.clear();
    }
    const errors = entry.errors;
    conn.send({
      t: "attempt",
      id,
      ok: text !== undefined && errors.length === 0 && checks.every((c) => c.ok),
      errors,
      checks,
      ...(text !== undefined ? { snapshot: text } : {}),
    });
  };

  if (!isShadow) {
    conn.onMessage = (msg) => {
      if (live?.onMessage(msg) || liveCaps?.onMessage(msg)) return;
      switch (msg.t) {
        case "try":
          void tryCandidate(msg.id, msg.v, msg.checks);
          return;
        case "swap":
          void swap(msg.rev, msg.entry);
          return;
        case "eval":
          evaluate(msg.js, win).then(
            (value) => conn.send({ t: "eval", id: msg.id, ok: true, value }),
            (e) => conn.send({ t: "eval", id: msg.id, ok: false, error: describeError(e).message }),
          );
          return;
        default:
          handleCoreMessage(msg, {
            send: conn.send,
            replace: (url) => win.location.replace(url),
            body: () => win.document.body,
          });
      }
    };
  }

  return conn;
}
