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
  | { kind: "ready"; rev?: string };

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
  private pending = new Map<number, (text: string) => void>();
  private nextId = 1;
  /** Called when an app gains its first or loses its last connection. */
  onOpenChange: (name: string, open: boolean) => void = () => {};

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

  /** Handle one text frame from a runtime. Malformed frames are ignored. */
  message(name: string, raw: string): void {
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
      case "snapshot": {
        const done = this.pending.get(m.id);
        if (done) {
          this.pending.delete(m.id);
          done(String(m.text));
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

  /** Ask the app's newest runtime for a snapshot; undefined when none answers in time. */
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
      this.pending.set(id, (text) => {
        clearTimeout(timer);
        resolve(text);
      });
      sock.send(JSON.stringify({ t: "snapshot", id } satisfies CoreToRuntime));
    });
  }
}
