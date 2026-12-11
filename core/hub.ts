// The runtime hub: the WebSocket connections of each app's windows, the log ring buffer, and the
// request/response plumbing (snapshots, waiting for `ready`).
import {
  type CoreToRuntime,
  type ErrorSource,
  LOG_BUFFER,
  type LogEntry,
  type LogLevel,
  type RuntimeToCore,
} from "./contracts.ts";

export type Sock = { send(data: string): unknown };

/** What a listener sees of a runtime's messages. */
export type RuntimeNote =
  | { kind: "error"; source: ErrorSource; message: string }
  | { kind: "ready"; rev?: string }
  | { kind: "swapped"; rev: string; ok: boolean; error?: string };

/** The runtime's messages the hub does not handle itself: user data, which the core's ops route. */
export type DataMessage = Extract<RuntimeToCore, { t: "data.sync" | "data.write" }>;
/** Capability calls, which the core's broker handles. */
export type CapMessage = Extract<RuntimeToCore, { t: "cap.call" | "cap.unsub" }>;

/** How a request to a runtime ended: its reply, or why there is none. */
export type Reply<T> = { ok: true; reply: T } | { ok: false; why: "none" | "timeout" | "closed" };
type Replying = Extract<RuntimeToCore, { t: "attempt" | "eval" }>;

type AppState = {
  socks: Set<Sock>;
  logs: LogEntry[];
  seq: number;
  listeners: Set<(n: RuntimeNote) => void>;
};

const LEVELS: LogLevel[] = ["log", "info", "warn", "error", "debug"];
const MAX_TEXT = 4000;

export class Hub {
  private apps = new Map<string, AppState>();
  private pending = new Map<number, { name: string; sock: Sock; done: (text: string) => void }>();
  private requests = new Map<number, { name: string; sock: Sock; done: (r: Reply<Replying>) => void }>();
  private nextId = 1;
  /** Called when an app gains its first or loses its last connection. */
  onOpenChange: (name: string, open: boolean) => void = () => {};
  /** Called with each `data.sync` and `data.write`, and the connection they came from. */
  onData: (name: string, sock: Sock | undefined, m: DataMessage) => void = () => {};
  /** Called with each `cap.call` and `cap.unsub` that came from a connection. */
  onCap: (name: string, sock: Sock, m: CapMessage) => void = () => {};
  /** Called with each `hello` that came from a connection. */
  onHello: (name: string, sock: Sock) => void = () => {};
  /** Called when one of the app's connections closes. */
  onClose: (name: string, sock: Sock) => void = () => {};

  constructor(private snapshotTimeoutMs = 5000) {}

  private app(name: string): AppState {
    let a = this.apps.get(name);
    if (!a) {
      a = { socks: new Set(), logs: [], seq: 0, listeners: new Set() };
      this.apps.set(name, a);
    }
    return a;
  }

  isOpen(name: string): boolean {
    return (this.apps.get(name)?.socks.size ?? 0) > 0;
  }

  connect(name: string, sock: Sock): void {
    const a = this.app(name);
    a.socks.add(sock);
    if (a.socks.size === 1) this.onOpenChange(name, true);
  }

  disconnect(name: string, sock: Sock): void {
    const a = this.apps.get(name);
    if (!a?.socks.delete(sock)) return;
    for (const [id, r] of [...this.requests]) {
      if (r.sock !== sock) continue;
      this.requests.delete(id);
      r.done({ ok: false, why: "closed" });
    }
    this.onClose(name, sock);
    if (a.socks.size === 0) this.onOpenChange(name, false);
  }

  log(name: string, level: LogLevel, text: string): void {
    const a = this.app(name);
    a.logs.push({ seq: ++a.seq, ts: Date.now(), level, text: text.slice(0, MAX_TEXT) });
    if (a.logs.length > LOG_BUFFER) a.logs.splice(0, a.logs.length - LOG_BUFFER);
  }

  /** Entries with seq > `after`, the newest `limit` of them, oldest first. */
  logs(name: string, after = 0, limit = 50): LogEntry[] {
    const entries = (this.apps.get(name)?.logs ?? []).filter((e) => e.seq > after);
    return limit > 0 ? entries.slice(-limit) : [];
  }

  /** Handle one text frame from a runtime (`sock`: its connection). Malformed frames are ignored. */
  message(name: string, raw: string, sock?: Sock): void {
    let m: RuntimeToCore;
    try {
      m = JSON.parse(raw) as RuntimeToCore;
    } catch {
      return;
    }
    if (!m || typeof m !== "object") return;
    const a = this.app(name);
    switch (m.t) {
      case "log":
        this.log(name, LEVELS.includes(m.level) ? m.level : "log", String(m.text));
        break;
      case "error": {
        const message = String(m.message);
        this.log(name, "error", `${m.source}: ${message}`);
        for (const l of a.listeners) l({ kind: "error", source: m.source, message });
        break;
      }
      case "ready":
        for (const l of a.listeners) l({ kind: "ready", rev: m.rev });
        break;
      case "swapped":
        for (const l of a.listeners)
          l({
            kind: "swapped",
            rev: String(m.rev),
            ok: m.ok === true,
            ...(m.error !== undefined && { error: String(m.error) }),
          });
        break;
      case "attempt":
      case "eval": {
        const r = this.requests.get(m.id);
        if (r && r.name === name && (sock === undefined || r.sock === sock)) {
          this.requests.delete(m.id);
          r.done({ ok: true, reply: m });
        }
        break;
      }
      case "data.sync":
      case "data.write":
        this.onData(name, sock, m);
        break;
      case "hello":
        if (sock) this.onHello(name, sock);
        break;
      case "cap.call":
      case "cap.unsub":
        if (sock) this.onCap(name, sock, m);
        break;
      case "snapshot": {
        const p = this.pending.get(m.id);
        if (p && p.name === name && (sock === undefined || p.sock === sock)) {
          this.pending.delete(m.id);
          p.done(String(m.text));
        }
        break;
      }
      default:
        break;
    }
  }

  listen(name: string, fn: (n: RuntimeNote) => void): () => void {
    const a = this.app(name);
    a.listeners.add(fn);
    return () => a.listeners.delete(fn);
  }

  /** Send to every connected runtime of the app; returns how many. */
  send(name: string, msg: CoreToRuntime): number {
    const socks = this.apps.get(name)?.socks ?? new Set<Sock>();
    for (const s of socks) s.send(JSON.stringify(msg));
    return socks.size;
  }

  /** Send to one connection. */
  sendTo(sock: Sock, msg: CoreToRuntime): void {
    sock.send(JSON.stringify(msg));
  }

  /**
   * Send `make(id)` to the app's newest runtime and wait for its reply with that id (`attempt` or
   * `eval`): `closed` if that runtime's connection ends first, `timeout` after `timeoutMs`, `none` if
   * no runtime is connected.
   */
  request<T extends Replying>(
    name: string,
    make: (id: number) => CoreToRuntime,
    timeoutMs: number,
  ): Promise<Reply<T>> {
    const socks = [...(this.apps.get(name)?.socks ?? [])];
    const sock = socks[socks.length - 1];
    if (!sock) return Promise.resolve({ ok: false, why: "none" });
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        resolve({ ok: false, why: "timeout" });
      }, timeoutMs);
      this.requests.set(id, {
        name,
        sock,
        done: (r) => {
          clearTimeout(timer);
          resolve(r as Reply<T>);
        },
      });
      this.sendTo(sock, make(id));
    });
  }

  /** Forget an app that was deleted: its runtimes, logs and listeners. */
  forget(name: string): void {
    const a = this.apps.get(name);
    if (!a) return;
    for (const [id, r] of [...this.requests]) {
      if (r.name !== name) continue;
      this.requests.delete(id);
      r.done({ ok: false, why: "closed" });
    }
    this.apps.delete(name);
  }

  /** Ask the app's newest runtime for a snapshot (only its reply counts); undefined when none answers in time. */
  snapshot(name: string): Promise<string | undefined> {
    const socks = [...(this.apps.get(name)?.socks ?? [])];
    const sock = socks[socks.length - 1];
    if (!sock) return Promise.resolve(undefined);
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(undefined);
      }, this.snapshotTimeoutMs);
      this.pending.set(id, {
        name,
        sock,
        done: (text) => {
          clearTimeout(timer);
          resolve(text);
        },
      });
      sock.send(JSON.stringify({ t: "snapshot", id } satisfies CoreToRuntime));
    });
  }
}
