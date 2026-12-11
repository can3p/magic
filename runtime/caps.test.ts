import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CapError, CoreToRuntime, GrantStatus, RuntimeGlobal } from "../core/contracts.ts";
import { type Env, install, type SocketLike } from "./runtime.ts";

class Sock implements SocketLike {
  sent: string[] = [];
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onmessage: SocketLike["onmessage"] = null;
  constructor(public url: string) {}
  send(d: string) {
    this.sent.push(d);
  }
  close() {}
  open() {
    this.onopen?.();
  }
  drop() {
    this.onclose?.();
  }
  receive(msg: CoreToRuntime) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  of(t: string) {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>).filter((m) => m.t === t);
  }
}

class NoSocket {
  constructor() {
    throw new Error("a shadow must not open a socket");
  }
}

const until = async (fn: () => unknown, ms = 1500) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${fn}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} } as unknown as Console;

function page() {
  // sockets are per page: a stale page's reconnect timer must not show up in another test
  const all: Sock[] = [];
  class PageSock extends Sock {
    constructor(url: string) {
      super(url);
      all.push(this);
    }
  }
  const win = new Window({
    url: "http://127.0.0.1:41000/?v=r1",
    settings: { disableIframePageLoading: true },
  });
  const raw = win.setTimeout.bind(win);
  const env: Env = {
    win: win as unknown as Env["win"],
    WebSocket: PageSock,
    console: quiet,
    setTimeout: (fn, ms) => raw(fn, ms),
  };
  install(env);
  const magic = (win as unknown as { __magic: RuntimeGlobal }).__magic;
  return { win, env, magic, all, sock: () => all[all.length - 1] as Sock };
}

const caught = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as CapError;
  }
  throw new Error("expected a rejection");
};
const grant = (item: string, state: GrantStatus["state"]): GrantStatus =>
  ({ driver: "net", item, state, sheet: item, sensitive: false }) as unknown as GrantStatus;

describe("cap.call", () => {
  test("sends cap.call with an id and resolves with the matching cap.result", async () => {
    const p = page();
    p.sock().open();
    const a = p.magic.caps.call("net", "fetch", { url: "http://a" });
    const b = p.magic.caps.call("files", "stat", { path: "/x" });
    const calls = p.sock().of("cap.call");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ driver: "net", method: "fetch", args: { url: "http://a" } });
    expect(calls[0]).not.toHaveProperty("shadow");
    expect(calls[0]?.id).not.toBe(calls[1]?.id);
    // answered out of order
    p.sock().receive({ t: "cap.result", id: calls[1]?.id as number, ok: true, value: "B" });
    p.sock().receive({ t: "cap.result", id: calls[0]?.id as number, ok: true, value: "A" });
    expect(await a).toBe("A");
    expect(await b).toBe("B");
  });

  test("rejects with a CapError that carries the core's code and message", async () => {
    const p = page();
    p.sock().open();
    const r = p.magic.caps.call("net", "fetch", {});
    const id = p.sock().of("cap.call")[0]?.id as number;
    p.sock().receive({
      t: "cap.result",
      id,
      ok: false,
      code: "not-granted",
      error: "net: example.com is not granted",
    });
    const e = await caught(r);
    expect(e.name).toBe("CapError");
    expect(e.code).toBe("not-granted");
    expect(e.message).toBe("net: example.com is not granted");
  });
});

describe("streams", () => {
  test("ready resolves with the first answer; events and end reach the callbacks", async () => {
    const p = page();
    p.sock().open();
    const events: unknown[] = [];
    const ends: string[] = [];
    const s = p.magic.caps.subscribe(
      "files",
      "watch",
      { path: "/w" },
      (d) => events.push(d),
      (r) => ends.push(r),
    );
    const id = p.sock().of("cap.call")[0]?.id as number;
    p.sock().receive({ t: "cap.event", sub: 7, data: "early" }); // before ready: no subscription yet
    p.sock().receive({ t: "cap.result", id, ok: true, value: "first", sub: 7 });
    expect(await s.ready).toBe("first");
    p.sock().receive({ t: "cap.event", sub: 7, data: 1 });
    p.sock().receive({ t: "cap.event", sub: 8, data: "other stream" });
    p.sock().receive({ t: "cap.event", sub: 7, data: 2 });
    expect(events).toEqual([1, 2]);
    p.sock().receive({ t: "cap.end", sub: 7, reason: "revoked" });
    p.sock().receive({ t: "cap.event", sub: 7, data: 3 });
    expect(ends).toEqual(["revoked"]);
    expect(events).toEqual([1, 2]);
  });

  test("close() sends cap.unsub once and silences the stream", async () => {
    const p = page();
    p.sock().open();
    const events: unknown[] = [];
    const s = p.magic.caps.subscribe("files", "watch", {}, (d) => events.push(d));
    p.sock().receive({
      t: "cap.result",
      id: p.sock().of("cap.call")[0]?.id as number,
      ok: true,
      value: null,
      sub: 5,
    });
    await s.ready;
    s.close();
    s.close();
    expect(p.sock().of("cap.unsub")).toEqual([{ t: "cap.unsub", sub: 5 }]);
    p.sock().receive({ t: "cap.event", sub: 5, data: "late" });
    expect(events).toEqual([]);
  });

  test("closing before the first answer unsubscribes once the core names the sub", async () => {
    const p = page();
    p.sock().open();
    const s = p.magic.caps.subscribe("files", "watch", {}, () => {});
    s.close();
    expect(p.sock().of("cap.unsub")).toEqual([]);
    p.sock().receive({
      t: "cap.result",
      id: p.sock().of("cap.call")[0]?.id as number,
      ok: true,
      value: null,
      sub: 9,
    });
    await s.ready;
    expect(p.sock().of("cap.unsub")).toEqual([{ t: "cap.unsub", sub: 9 }]);
  });

  test("a failed subscribe rejects ready", async () => {
    const p = page();
    p.sock().open();
    const s = p.magic.caps.subscribe("files", "watch", {}, () => {});
    p.sock().receive({
      t: "cap.result",
      id: p.sock().of("cap.call")[0]?.id as number,
      ok: false,
      code: "not-granted",
      error: "files: /w is not granted",
    });
    expect((await caught(s.ready)).code).toBe("not-granted");
  });
});

describe("status", () => {
  test("follows cap.changed; onStatus listeners can be removed", () => {
    const p = page();
    p.sock().open();
    expect(p.magic.caps.status()).toEqual([]);
    const seen: GrantStatus[][] = [];
    const off = p.magic.caps.onStatus((g) => seen.push(g));
    const one = [grant("a.test", "allowed")];
    p.sock().receive({ t: "cap.changed", grants: one });
    expect(p.magic.caps.status()).toEqual(one);
    expect(seen).toEqual([one]);
    off();
    const two = [grant("a.test", "denied")];
    p.sock().receive({ t: "cap.changed", grants: two });
    expect(p.magic.caps.status()).toEqual(two);
    expect(seen).toEqual([one]);
  });
});

describe("disconnect", () => {
  test("pending calls reject with failed; open streams end with 'disconnected'", async () => {
    const p = page();
    p.sock().open();
    const pending = p.magic.caps.call("net", "fetch", {});
    const ends: string[] = [];
    const s = p.magic.caps.subscribe(
      "files",
      "watch",
      {},
      () => {},
      (r) => ends.push(r),
    );
    p.sock().receive({
      t: "cap.result",
      id: p.sock().of("cap.call")[1]?.id as number,
      ok: true,
      value: null,
      sub: 3,
    });
    await s.ready;
    p.sock().drop();
    const e = await caught(pending);
    expect(e.name).toBe("CapError");
    expect(e.code).toBe("failed");
    expect(ends).toEqual(["disconnected"]);
  });

  test("a call made while the socket is down waits for the reconnect", async () => {
    const p = page();
    p.sock().open();
    p.sock().drop();
    const r = p.magic.caps.call("net", "fetch", {});
    await until(() => p.all.length === 2); // the runtime reconnects with backoff
    const s2 = p.sock();
    s2.open();
    const calls = s2.of("cap.call");
    expect(calls).toHaveLength(1);
    s2.receive({ t: "cap.result", id: calls[0]?.id as number, ok: true, value: "late" });
    expect(await r).toBe("late");
  });

  test("a call that finds no socket within the wait rejects with failed", async () => {
    const p = page();
    // never opened; shorten the wait through a fresh transport instance
    const { makeLiveCaps } = await import("./caps.ts");
    const sent: unknown[] = [];
    const c = makeLiveCaps({
      send: (m) => void sent.push(m),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      reconnectMs: 10,
    });
    const e = await caught(c.transport.call("net", "fetch", {}));
    expect(e.code).toBe("failed");
    expect(p.magic.caps).toBeDefined();
  });
});

describe("shadow", () => {
  function shadowOf(parent: ReturnType<typeof page>) {
    const host = (parent.win as unknown as { __magicHost: Env["host"] }).__magicHost;
    const sw = new Window({ url: "http://127.0.0.1:41000/?v=c1&shadow=1" });
    const raw = sw.setTimeout.bind(sw);
    install({
      win: sw as unknown as Env["win"],
      WebSocket: NoSocket as unknown as Env["WebSocket"],
      console: quiet,
      setTimeout: (fn, ms) => raw(fn, ms),
      ...(host ? { host } : {}),
    });
    return (sw as unknown as { __magic: RuntimeGlobal }).__magic;
  }

  test("calls reach the socket only through the parent, flagged shadow; status is the parent's at fork", async () => {
    const p = page();
    p.sock().open();
    const forkedStatus = [grant("a.test", "allowed")];
    p.sock().receive({ t: "cap.changed", grants: forkedStatus });
    p.sock().receive({ t: "try", id: 4, v: "c1", entry: "main.tsx", checks: false });
    await until(() => p.win.document.querySelector("iframe"));
    const sm = shadowOf(p);
    expect(sm.shadow).toBe(true);
    expect(sm.caps.status()).toEqual(forkedStatus);
    // the parent's status changes later: the shadow keeps the fork's
    p.sock().receive({ t: "cap.changed", grants: [] });
    expect(sm.caps.status()).toEqual(forkedStatus);

    const r = sm.caps.call("net", "fetch", { url: "http://a.test" });
    const events: unknown[] = [];
    const s = sm.caps.subscribe("files", "watch", { path: "/w" }, (d) => events.push(d));
    const calls = p.sock().of("cap.call");
    expect(p.all).toHaveLength(1);
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.shadow).toBe(true);
    expect(calls[0]).toMatchObject({ driver: "net", method: "fetch", args: { url: "http://a.test" } });

    p.sock().receive({ t: "cap.result", id: calls[0]?.id as number, ok: true, value: "ok" });
    p.sock().receive({ t: "cap.result", id: calls[1]?.id as number, ok: true, value: null, sub: 11 });
    expect(await r).toBe("ok");
    await s.ready;
    p.sock().receive({ t: "cap.event", sub: 11, data: "changed" });
    expect(events).toEqual(["changed"]);

    // the try ends (the shadow is removed): its stream is closed in the core
    await until(() => p.sock().of("attempt").length === 1 || p.sock().of("cap.unsub").length === 1, 6000);
    await until(() => p.sock().of("cap.unsub").length === 1);
    expect(p.sock().of("cap.unsub")).toEqual([{ t: "cap.unsub", sub: 11 }]);
  }, 10000);

  test("a live page's own calls are not flagged shadow", () => {
    const p = page();
    p.sock().open();
    void p.magic.caps.call("net", "fetch", {}).catch(() => {});
    expect(p.sock().of("cap.call")[0]).not.toHaveProperty("shadow");
  });
});
