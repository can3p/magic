// The capability transport on `__magic.caps` (task I): `cap.call` over the app's WebSocket, streams,
// the `cap.changed` status, and a shadow's calls sent through its parent page flagged `shadow`.
import {
  CapError,
  type CapErrorCode,
  type CapTransport,
  type CoreToRuntime,
  type DriverKey,
  type GrantStatus,
  type Json,
  type RuntimeToCore,
} from "../core/contracts.ts";

/** How long a call made while the socket is down waits for it to come back before it rejects (`failed`). */
export const CAP_RECONNECT_MS = 10000;

type Pending = {
  resolve(v: Json, sub?: number): void;
  reject(e: CapError): void;
  /** Already written to an open socket: a disconnect loses its answer. */
  sent: boolean;
};

type Stream = { onEvent(data: Json): void; onEnd(reason: string): void };

/** What a shadow's calls go through: the parent page's transport, which flags them `shadow`. */
export type ShadowCaps = {
  call(driver: DriverKey, method: string, args: Json): Promise<Json>;
  subscribe: CapTransport["subscribe"];
};

export type LiveCaps = {
  transport: CapTransport;
  /** The parent's side of a shadow's calls: same wire, flagged `shadow`. */
  shadowTransport: ShadowCaps;
  /** Feed it every message from the core; true when it was a `cap.*` message. */
  onMessage(msg: CoreToRuntime): boolean;
  /** The socket opened. */
  onOpen(): void;
  /** The socket closed: pending calls reject, open streams end. */
  onClose(): void;
};

/** The live page's transport. `setTimeout` must be the unpatched timer. */
export function makeLiveCaps(opts: {
  send(msg: RuntimeToCore): void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  reconnectMs?: number;
}): LiveCaps {
  const wait = opts.reconnectMs ?? CAP_RECONNECT_MS;
  const calls = new Map<number, Pending>();
  const subs = new Map<number, Stream>();
  let nextId = 1;
  let connected = false;
  let status: GrantStatus[] = [];
  const statusFns = new Set<(g: GrantStatus[]) => void>();

  const failed = (m: string) => new CapError("failed", m);

  const start = (
    driver: string,
    method: string,
    args: Json,
    shadow: boolean,
    p: Omit<Pending, "sent">,
  ): number => {
    const id = nextId++;
    const entry: Pending = { ...p, sent: connected };
    calls.set(id, entry);
    if (!connected) {
      opts.setTimeout(() => {
        if (calls.get(id) === entry && !entry.sent) {
          calls.delete(id);
          entry.reject(failed("the connection to Magic is down"));
        }
      }, wait);
    }
    opts.send({ t: "cap.call", id, driver, method, args, ...(shadow ? { shadow: true } : {}) });
    return id;
  };

  const callWith = (shadow: boolean) => (driver: DriverKey, method: string, args: Json) =>
    new Promise<Json>((resolve, reject) => {
      start(driver, method, args, shadow, { resolve, reject });
    });

  const subscribeWith =
    (shadow: boolean): CapTransport["subscribe"] =>
    (driver, method, args, onEvent, onEnd) => {
      let sub: number | undefined;
      let closed = false;
      const ready = new Promise<Json>((resolve, reject) => {
        start(driver, method, args, shadow, {
          resolve: (v, n) => {
            if (n !== undefined) {
              sub = n;
              // closed before the first answer: end the stream as soon as the core names it
              if (closed) opts.send({ t: "cap.unsub", sub: n });
              else
                subs.set(n, {
                  onEvent: (d) => {
                    if (!closed) onEvent(d);
                  },
                  onEnd: (r) => {
                    if (!closed) onEnd?.(r);
                  },
                });
            }
            resolve(v);
          },
          reject,
        });
      });
      void ready.catch(() => {});
      return {
        ready,
        close() {
          if (closed) return;
          closed = true;
          if (sub !== undefined && subs.delete(sub)) opts.send({ t: "cap.unsub", sub });
        },
      };
    };

  const transport: CapTransport = {
    call: callWith(false),
    subscribe: subscribeWith(false),
    status: () => status,
    onStatus(fn) {
      statusFns.add(fn);
      return () => void statusFns.delete(fn);
    },
  };

  return {
    transport,
    shadowTransport: { call: callWith(true), subscribe: subscribeWith(true) },
    onMessage(msg) {
      switch (msg.t) {
        case "cap.result": {
          const c = calls.get(msg.id);
          calls.delete(msg.id);
          if (!c) return true;
          if (msg.ok) c.resolve(msg.value, msg.sub);
          else c.reject(new CapError(msg.code as CapErrorCode, msg.error));
          return true;
        }
        case "cap.event":
          subs.get(msg.sub)?.onEvent?.(msg.data);
          return true;
        case "cap.end": {
          const s = subs.get(msg.sub);
          subs.delete(msg.sub);
          s?.onEnd?.(msg.reason);
          return true;
        }
        case "cap.changed":
          status = msg.grants;
          for (const fn of [...statusFns]) {
            try {
              fn(status);
            } catch {
              // a failing listener does not stop the others
            }
          }
          return true;
        default:
          return false;
      }
    },
    onOpen() {
      connected = true;
      for (const c of calls.values()) c.sent = true;
    },
    onClose() {
      connected = false;
      for (const [id, c] of [...calls]) {
        if (!c.sent) continue;
        calls.delete(id);
        c.reject(failed("the connection to Magic was lost"));
      }
      for (const [s, e] of [...subs]) {
        subs.delete(s);
        e.onEnd?.("disconnected");
      }
    },
  };
}

/** The shadow's transport: every call goes to its parent, which sends it flagged `shadow`. */
export function makeShadowCaps(parent: ShadowCaps | undefined, status: GrantStatus[]): CapTransport {
  const none = () => Promise.reject(new CapError("failed", "capabilities are not available here"));
  return {
    call: (d, m, a) => (parent ? parent.call(d, m, a) : none()),
    subscribe: (d, m, a, onEvent, onEnd) =>
      parent ? parent.subscribe(d, m, a, onEvent, onEnd) : { ready: none(), close() {} },
    status: () => status,
    onStatus: () => () => {},
  };
}

/** A transport that refuses every call, for SDK tests that run without a runtime. */
export function unavailableCaps(): CapTransport {
  const no = () => Promise.reject(new CapError("failed", "capabilities are not available here"));
  return {
    call: no,
    subscribe: () => ({ ready: no(), close() {} }),
    status: (): GrantStatus[] => [],
    onStatus: () => () => {},
  };
}
