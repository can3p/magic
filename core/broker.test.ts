// The broker and the grant flow, end to end through the core's ops and an app's WebSocket, with fake
// drivers: every refusal, revocation, shadows, who may decide, and grants keyed by app id.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import git from "isomorphic-git";
import {
  appOrigin,
  type CoreEvent,
  type GrantItem,
  type Json,
  PORT_RANGE,
  RUNTIME_WS_PATH,
  TOOLS,
} from "./contracts.ts";
import { type Driver, DriverError, method } from "./drivers/driver.ts";
import { driver as realNet, setResolver } from "./drivers/net/index.ts";
import { GrantStore } from "./grants.ts";
import { startBridge } from "./mcp/index.ts";
import { type Core, createOps, dataRequests, tableNameFor } from "./ops.ts";

type Msg = Record<string, unknown>;

// ───────────── Fake drivers ─────────────

/** What the fake drivers did: runs by method, streams' abort state. */
const ran: string[] = [];
const streams: { signal: AbortSignal }[] = [];

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    throw new DriverError("invalid", `bad url ${url}`);
  }
};
const urlArgs = (a: Json): { url: string } => {
  if (!a || typeof a !== "object" || Array.isArray(a) || typeof a.url !== "string")
    throw new DriverError("invalid", "url must be a string");
  return { url: a.url };
};

/** A promise a fake driver waits on, released by the test. */
function gate() {
  let open: () => void = () => {};
  const p = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { p, open, waiting: false };
}
let coverGate = gate();
let runGate = gate();

const net: Driver = {
  key: "net",
  items(request) {
    if (!Array.isArray(request) || !request.every((h) => typeof h === "string"))
      throw new DriverError("invalid", "net: expected a list of hosts");
    if (request.includes("never.test")) throw new DriverError("refused", "net: never.test is never granted");
    return request.map((h) => ({ driver: "net", item: h, text: `Reach ${h}`, sensitive: false }));
  },
  methods: {
    fetch: method<{ url: string }>({
      kind: "read",
      parse: urlArgs,
      cover: (a, allowed) => {
        if (hostOf(a.url) === "refused.test") throw new DriverError("refused", "an app port");
        return allowed.find((g) => g.item === hostOf(a.url));
      },
      run: async (a) => {
        ran.push(`fetch ${a.url}`);
        if (hostOf(a.url) === "boom.test") throw new Error("kaput");
        return { status: 200 };
      },
      summary: (a) => {
        const u = new URL(a.url);
        return `GET ${u.origin}${u.pathname}`;
      },
      bytes: () => 12,
    }),
    /** Its cover waits (as net's does on DNS) until the test opens `coverGate`. */
    slow: method<{ url: string }>({
      kind: "read",
      parse: urlArgs,
      cover: async (a, allowed) => {
        coverGate.waiting = true;
        await coverGate.p;
        return allowed.find((g) => g.item === hostOf(a.url));
      },
      run: async () => {
        ran.push("slow");
        return null;
      },
      summary: () => "slow",
    }),
    open: method<{ url: string }>({
      kind: "write",
      parse: urlArgs,
      cover: (a, allowed) => allowed.find((g) => g.item === hostOf(a.url)),
      run: async (a, ctx) => {
        ran.push(`open ${a.url}`);
        ctx.emit({ event: "open.url", name: ctx.app.name, url: a.url });
        return null;
      },
      summary: (a) => `open ${a.url}`,
    }),
    /** Claims an item the app was never allowed: the broker must not take its word. */
    forge: method<{ url: string }>({
      kind: "read",
      parse: urlArgs,
      cover: () => ({ driver: "net", item: "forged.test", text: "", sensitive: false }),
      run: async () => {
        ran.push("forge");
        return null;
      },
      summary: () => "forge",
    }),
  },
};

const files: Driver = {
  key: "files",
  items(request) {
    if (!Array.isArray(request)) throw new DriverError("invalid", "files: expected a list");
    return request.map((r: { path: string }) => ({
      driver: "files",
      item: `read+watch:${r.path}`,
      text: `Read and watch ${r.path}`,
      sensitive: true,
    }));
  },
  methods: {
    watch: method<{ path: string }>({
      kind: "read",
      stream: true,
      parse: (a) => ({ path: String((a as { path?: unknown })?.path) }),
      cover: (a, allowed) => allowed.find((g) => g.item === `read+watch:${a.path}`),
      run: async (a, ctx) => {
        ran.push(`watch ${a.path}`);
        streams.push({ signal: ctx.signal });
        ctx.push("early");
        const timer = setInterval(() => ctx.push("tick"), 20);
        ctx.signal.addEventListener("abort", () => clearInterval(timer));
        return { size: 1 };
      },
      summary: (a) => `watch ${a.path}`,
    }),
    /** A stream whose first answer waits until the test opens `runGate`. */
    slowWatch: method<{ path: string }>({
      kind: "read",
      stream: true,
      parse: (a) => ({ path: String((a as { path?: unknown })?.path) }),
      cover: (a, allowed) => allowed.find((g) => g.item === `read+watch:${a.path}`),
      run: async (_a, ctx) => {
        ctx.push("early");
        runGate.waiting = true;
        await runGate.p;
        ctx.push("late");
        return { size: 1 };
      },
      summary: (a) => `watch ${a.path}`,
    }),
  },
};

const notifications: Driver = {
  key: "notifications",
  items(request) {
    if (request !== true) throw new DriverError("invalid", "notifications: expected true");
    return [{ driver: "notifications", item: "notifications", text: "Show notifications", sensitive: false }];
  },
  methods: {
    notify: method<{ title: string }>({
      kind: "write",
      parse: (a) => ({ title: String((a as { title?: unknown })?.title) }),
      cover: (_a, allowed) => allowed.find((g) => g.item === "notifications"),
      run: async (a, ctx) => {
        ran.push(`notify ${a.title}`);
        ctx.emit({ event: "notify", name: ctx.app.name, title: a.title, body: "" });
        return null;
      },
      summary: (a) => a.title,
    }),
  },
};

const DRIVERS = { net, files, notifications };

// ───────────── Harness ─────────────

/** An app's page: says hello, answers the live loop's requests, makes capability calls. */
class Page {
  ws: WebSocket;
  got: Msg[] = [];
  private waiters: { pred: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];
  private id = 1;
  opened: Promise<void>;
  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${RUNTIME_WS_PATH}`, {
      headers: { Origin: appOrigin(port) },
    } as never);
    this.opened = new Promise((resolve) => {
      this.ws.onopen = () => {
        this.send({ t: "hello" });
        resolve();
      };
    });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as Msg;
      this.got.push(m);
      if (m.t === "try") this.send({ t: "attempt", id: m.id, ok: true, errors: [], checks: [] });
      else if (m.t === "reload") this.send({ t: "ready", rev: m.rev });
      else if (m.t === "swap") this.send({ t: "swapped", rev: m.rev, ok: true });
      else if (m.t === "snapshot") this.send({ t: "snapshot", id: m.id, text: "x" });
      for (const w of [...this.waiters])
        if (w.pred(m)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(m);
        }
    };
  }
  send(m: Msg) {
    this.ws.send(JSON.stringify(m));
  }
  next(pred: (m: Msg) => boolean, ms = 1000): Promise<Msg> {
    const seen = this.got.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no such message")), ms);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }
  /** One `cap.call`; resolves with its `cap.result`. */
  call(driver: string, methodName: string, args: Json, shadow?: boolean): Promise<Msg> {
    const id = this.id++;
    this.send({ t: "cap.call", id, driver, method: methodName, args, ...(shadow && { shadow }) });
    return this.next((m) => m.t === "cap.result" && m.id === id);
  }
}

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
  ran.length = 0;
  streams.length = 0;
  coverGate = gate();
  runGate = gate();
});

async function setup(drivers: Record<string, Driver> = DRIVERS) {
  const root = await mkdtemp(join(tmpdir(), "magic-broker-"));
  const p = { appsDir: join(root, "apps"), dataDir: join(root, "data"), libDir: join(root, "lib") };
  await mkdir(p.libDir, { recursive: true });
  const events: CoreEvent[] = [];
  const pages: Page[] = [];
  const core: Core = createOps({
    paths: {
      ...p,
      registry: join(p.dataDir, "registry.json"),
      socket: join(p.dataDir, "core.sock"),
      grants: join(p.dataDir, "grants.db"),
      token: join(p.dataDir, "core.token"),
      trashDir: join(root, "trash"),
    },
    emit: (e) => events.push(e),
    readyTimeoutMs: 300,
    snapshotTimeoutMs: 300,
    shadowTimeoutMs: 300,
    grantTimeoutMs: 300,
    drivers,
  });
  await core.start();
  cleanup.push(async () => {
    for (const pg of pages) pg.ws.close();
    await core.stop();
    await rm(root, { recursive: true, force: true });
  });
  const h = {
    core,
    events,
    root,
    paths: { ...p, socket: join(p.dataDir, "core.sock"), token: join(p.dataDir, "core.token") },
    async create(name: string, capabilities?: Record<string, unknown>) {
      await core.app_create({ name, title: name, open: false });
      if (capabilities) await h.caps(name, capabilities);
    },
    caps: (name: string, capabilities: Record<string, unknown>) =>
      core.app_write({
        name,
        files: [{ path: "app.json", content: JSON.stringify({ name, title: name, capabilities }) }],
      }),
    async page(name: string) {
      const port = (await core.list()).find((a) => a.name === name)?.port as number;
      const pg = new Page(port);
      await pg.opened;
      pages.push(pg);
      await pg.next((m) => m.t === "cap.changed");
      return pg;
    },
    requests: () => events.filter((e) => e.event === "grant.request"),
    /** Ask with grant_request and answer the sheet as the host. */
    async decide(name: string, decide: (items: GrantItem[]) => Msg[]) {
      const n = h.requests().length;
      const asking = core.grant_request({ name });
      const req = await until(() => h.requests()[n]);
      core.answerGrant({ id: req.id, decisions: decide(req.items) });
      return asking;
    },
    allowAll: (name: string) =>
      h.decide(name, (items) => items.map((i) => ({ ...i, allow: true, touchId: true }))),
    states: async (name: string) =>
      Object.fromEntries(
        ((await core.listGrants()).find((a) => a.name === name)?.items ?? []).map((i) => [i.item, i.state]),
      ),
    audit: (app?: string) => core.auditList(app ? { app } : {}),
  };
  return h;
}

type ToolReply = { isError?: boolean; content: { text: string }[] };
/** Speak the bridge protocol and MCP's JSON-RPC on the core's socket: hello, initialize, then each call. */
async function mcpCalls(
  socket: string,
  tokenFile: string,
  calls: { name: string; arguments: unknown }[],
): Promise<ToolReply[]> {
  const token = fs.readFileSync(tokenFile, "utf8").trim();
  const s = connect(socket);
  const replies = new Map<number, ToolReply>();
  let buf = "";
  const done = new Promise<void>((resolve, reject) => {
    s.on("error", reject);
    s.on("data", (d) => {
      buf += d.toString();
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        if (typeof m.id === "number" && m.id > 0) replies.set(m.id, m.result ?? m.error);
        if (replies.size === calls.length) resolve();
      }
    });
  });
  const line = (m: unknown) => s.write(`${JSON.stringify(m)}\n`);
  line({ magic: "bridge/1", token });
  line({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
  });
  line({ jsonrpc: "2.0", method: "notifications/initialized" });
  for (const [i, c] of calls.entries()) line({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: c });
  await done;
  s.destroy();
  return calls.map((_c, i) => replies.get(i + 1) as ToolReply);
}

async function until<T>(f: () => T | undefined, ms = 1000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(5);
  }
}

// ───────────── Tests ─────────────

describe("each refusal", () => {
  test("not requested: not-granted, not run, audited denied, logged for the agent", async () => {
    const h = await setup();
    await h.create("plain");
    const pg = await h.page("plain");
    const r = await pg.call("net", "fetch", { url: "https://a.test/x" });
    expect(r).toMatchObject({ ok: false, code: "not-granted" });
    expect(r.error).toBe(
      'net: GET https://a.test/x is not granted (not requested in app.json "capabilities")',
    );
    expect(ran).toEqual([]);
    expect(h.audit("plain")).toMatchObject([
      { app: "plain", driver: "net", method: "fetch", outcome: "denied" },
    ]);
    const logs = (await h.core.app_logs({ name: "plain" })).entries;
    expect(logs.at(-1)).toMatchObject({ level: "warn", text: r.error as string });
  });

  test("requested but not granted (pending): not-granted and the driver never runs", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    const pg = await h.page("app");
    const r = await pg.call("net", "fetch", { url: "https://a.test/x" });
    expect(r).toMatchObject({ ok: false, code: "not-granted" });
    expect(String(r.error)).toContain("call grant_request");
    expect(ran).toEqual([]);
  });

  test("denied: not-granted; allowed: runs, answers and audits ok with the item, summary and bytes", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test", "b.test"] });
    await h.decide("app", () => [
      { driver: "net", item: "a.test", allow: true },
      { driver: "net", item: "b.test", allow: false },
    ]);
    const pg = await h.page("app");
    const denied = await pg.call("net", "fetch", { url: "https://b.test/" });
    expect(denied).toMatchObject({ ok: false, code: "not-granted" });
    expect(String(denied.error)).toContain("the user denied it");
    const ok = await pg.call("net", "fetch", { url: "https://a.test/p" });
    expect(ok).toMatchObject({ ok: true, value: { status: 200 } });
    expect(ran).toEqual(["fetch https://a.test/p"]);
    expect(h.audit("app")[0]).toMatchObject({
      outcome: "ok",
      item: "a.test",
      summary: "GET https://a.test/p",
      bytes: 12,
    });
  });

  test("a driver's refusal, invalid args, unknown driver or method, a forged item, a crash", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test", "boom.test"] });
    await h.allowAll("app");
    const pg = await h.page("app");
    expect(await pg.call("net", "fetch", { url: "https://refused.test/" })).toMatchObject({
      ok: false,
      code: "refused",
    });
    expect(h.audit("app")[0]).toMatchObject({ outcome: "denied", summary: "GET https://refused.test/" });
    expect(await pg.call("net", "fetch", { nope: 1 })).toMatchObject({ ok: false, code: "invalid" });
    expect(await pg.call("midi", "send", {})).toMatchObject({ ok: false, code: "invalid" });
    expect(await pg.call("net", "constructor", {})).toMatchObject({ ok: false, code: "invalid" });
    expect(await pg.call("net", "forge", { url: "https://a.test/" })).toMatchObject({
      ok: false,
      code: "not-granted",
    });
    expect(await pg.call("net", "fetch", { url: "https://boom.test/" })).toMatchObject({
      ok: false,
      code: "failed",
      error: "net.fetch: kaput",
    });
    expect(ran).toEqual(["fetch https://boom.test/"]);
  });

  test("dropping a request from app.json stops its use at once, and ends its streams", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"], files: [{ path: "/w/r.csv" }] });
    await h.allowAll("app");
    const pg = await h.page("app");
    expect(await pg.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({ ok: true });
    const w = await pg.call("files", "watch", { path: "/w/r.csv" });
    const sub = w.sub;
    expect(typeof sub).toBe("number");
    await h.caps("app", { notifications: true });
    expect(await pg.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({
      ok: false,
      code: "not-granted",
    });
    await pg.next((m) => m.t === "cap.end" && m.sub === sub);
    expect(streams[0]?.signal.aborted).toBe(true);
  });
});

describe("streams", () => {
  test("a revoke mid-stream aborts it, sends cap.end and cap.changed; events queued before the answer follow it", async () => {
    const h = await setup();
    await h.create("app", { files: [{ path: "/w/r.csv" }] });
    await h.allowAll("app");
    const pg = await h.page("app");
    const w = await pg.call("files", "watch", { path: "/w/r.csv" });
    const sub = w.sub as number;
    await pg.next((m) => m.t === "cap.event");
    const firstEvent = pg.got.findIndex((m) => m.t === "cap.event");
    expect(firstEvent).toBeGreaterThan(pg.got.indexOf(w));
    expect(pg.got[firstEvent]).toEqual({ t: "cap.event", sub, data: "early" });
    await pg.next((m) => m.t === "cap.event" && m.data === "tick");
    await h.core.setGrant({ app: "app", driver: "files", item: "read+watch:/w/r.csv", state: "denied" });
    await pg.next((m) => m.t === "cap.end" && m.sub === sub);
    expect(streams[0]?.signal.aborted).toBe(true);
    const changed = await pg.next(
      (m) => m.t === "cap.changed" && (m.grants as { state: string }[])[0]?.state === "denied",
    );
    expect(changed).toBeDefined();
    const n = pg.got.length;
    await Bun.sleep(60);
    expect(pg.got.slice(n).filter((m) => m.t === "cap.event")).toEqual([]);
  });

  test("cap.unsub and a disconnect abort the stream", async () => {
    const h = await setup();
    await h.create("app", { files: [{ path: "/a" }, { path: "/b" }] });
    await h.allowAll("app");
    const pg = await h.page("app");
    const a = await pg.call("files", "watch", { path: "/a" });
    await pg.call("files", "watch", { path: "/b" });
    pg.send({ t: "cap.unsub", sub: a.sub });
    await until(() => (streams[0]?.signal.aborted ? true : undefined));
    expect(streams[1]?.signal.aborted).toBe(false);
    pg.ws.close();
    await until(() => (streams[1]?.signal.aborted ? true : undefined));
  });
});

describe("shadows", () => {
  test("a shadow's write method is answered null without running and audited suppressed; reads run", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"], notifications: true });
    await h.allowAll("app");
    const pg = await h.page("app");
    expect(await pg.call("notifications", "notify", { title: "hi" }, true)).toMatchObject({
      ok: true,
      value: null,
    });
    expect(await pg.call("net", "open", { url: "https://a.test/" }, true)).toMatchObject({ ok: true });
    expect(ran).toEqual([]);
    expect(h.events.some((e) => e.event === "notify" || e.event === "open.url")).toBe(false);
    expect(h.audit("app").map((e) => e.outcome)).toEqual(["suppressed", "suppressed"]);
    expect(await pg.call("net", "fetch", { url: "https://a.test/" }, true)).toMatchObject({ ok: true });
    expect(ran).toEqual(["fetch https://a.test/"]);
    await pg.call("notifications", "notify", { title: "live" });
    expect(h.events.filter((e) => e.event === "notify")).toEqual([
      { event: "notify", name: "app", title: "live", body: "" },
    ]);
  });

  test("a shadow is still checked against grants", async () => {
    const h = await setup();
    await h.create("app", { notifications: true });
    const pg = await h.page("app");
    expect(await pg.call("notifications", "notify", { title: "x" }, true)).toMatchObject({
      ok: false,
      code: "not-granted",
    });
  });
});

describe("who decides", () => {
  test("no runtime message and no MCP tool changes a grant", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    const pg = await h.page("app");
    const asking = h.core.grant_request({ name: "app" });
    const req = await until(() => h.requests().at(-1));
    const decisions = [{ driver: "net", item: "a.test", allow: true, touchId: true }];
    for (const m of [
      { t: "grant.answer", id: req.id, decisions },
      { method: "grant.answer", params: { id: req.id, decisions } },
      { t: "grant.set", app: "app", driver: "net", item: "a.test", state: "allowed" },
      { t: "cap.changed", grants: [{ driver: "net", item: "a.test", state: "allowed" }] },
    ])
      pg.send(m);
    await Bun.sleep(30);
    expect((await asking).items.map((i) => i.state)).toEqual(["pending"]);
    // Every tool an agent has, none approving: a write and a revert keep the item pending.
    expect(Object.keys(TOOLS).sort()).toEqual(
      [
        "app_create",
        "app_delete",
        "app_eval",
        "app_history",
        "app_list",
        "app_logs",
        "app_open",
        "app_read",
        "app_revert",
        "app_snapshot",
        "app_write",
        "grant_request",
      ].sort(),
    );
    // Through the real MCP bridge, the host's grant methods are no tools.
    const bridge = await startBridge({ ops: h.core, paths: h.paths as never, version: "0" });
    try {
      const names = ["grant.set", "grant.answer", "answerGrant", "setGrant", "grant_set", "grant_answer"];
      const replies = await mcpCalls(
        h.paths.socket,
        h.paths.token,
        names.map((n) => ({ name: n, arguments: { app: "app", id: req.id, decisions, state: "allowed" } })),
      );
      for (const [i, r] of replies.entries()) {
        expect(r.isError).toBe(true);
        expect(r.content[0]?.text).toBe(`unknown tool: ${names[i]}`);
      }
    } finally {
      await bridge.close();
    }
    await h.caps("app", { net: ["a.test"], notifications: true });
    await h.core.app_revert({ name: "app", rev: "HEAD~1" });
    expect(await h.states("app")).toEqual({ "a.test": "pending" });
    expect(await pg.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({ code: "not-granted" });
  });

  test("grant.answer counts only for a request the core sent, and only for that request's items", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    h.core.answerGrant({ id: 999, decisions: [{ driver: "net", item: "a.test", allow: true }] });
    expect(await h.states("app")).toEqual({ "a.test": "pending" });
    const asking = h.core.grant_request({ name: "app" });
    const first = await until(() => h.requests().at(-1));
    await h.caps("app", { net: ["a.test", "b.test"] });
    h.core.answerGrant({ id: first.id, decisions: [{ driver: "net", item: "b.test", allow: true }] });
    await asking;
    expect(await h.states("app")).toEqual({ "a.test": "pending", "b.test": "pending" });
    // A request is answered once; a second answer to it counts for nothing.
    h.core.answerGrant({ id: first.id, decisions: [{ driver: "net", item: "a.test", allow: true }] });
    expect(await h.states("app")).toEqual({ "a.test": "pending", "b.test": "pending" });
  });

  test("a newer request replaces an unanswered one, whose answer then counts for nothing", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    const one = h.core.grant_request({ name: "app" });
    const first = await until(() => h.requests().at(-1));
    const two = h.core.grant_request({ name: "app" });
    const second = await until(() => (h.requests().length === 2 ? h.requests()[1] : undefined));
    h.core.answerGrant({ id: first.id, decisions: [{ driver: "net", item: "a.test", allow: true }] });
    expect(await h.states("app")).toEqual({ "a.test": "pending" });
    h.core.answerGrant({ id: second.id, decisions: [{ driver: "net", item: "a.test", allow: true }] });
    expect((await one).items[0]?.state).toBe("allowed");
    expect((await two).items[0]?.state).toBe("allowed");
  });

  test("a sensitive allow without touchId: true, or a non-boolean decision, stays pending", async () => {
    const h = await setup();
    await h.create("app", { files: [{ path: "/a" }, { path: "/b" }], net: ["a.test"] });
    const r = await h.decide("app", () => [
      { driver: "files", item: "read+watch:/a", allow: true },
      { driver: "files", item: "read+watch:/b", allow: true, touchId: "yes" },
      { driver: "net", item: "a.test", allow: "true" },
    ]);
    expect(r.items.map((i) => i.state)).toEqual(["pending", "pending", "pending"]);
    const r2 = await h.decide("app", () => [
      { driver: "files", item: "read+watch:/a", allow: true, touchId: true },
      { driver: "files", item: "read+watch:/b", allow: false },
    ]);
    expect(r2.items).toMatchObject([
      { item: "read+watch:/a", state: "allowed", touchId: true, at: expect.any(String) },
      { item: "read+watch:/b", state: "denied", touchId: false },
      { item: "a.test", state: "pending" },
    ]);
    expect(() => h.core.answerGrant({ id: 1.5, decisions: [] })).toThrow();
    expect(() => h.core.answerGrant({ id: 1, decisions: "all" })).toThrow();
  });

  test("grant.set: allow (every item needs touchId), deny, forget; malformed or unknown is an error", async () => {
    const h = await setup();
    await h.create("app", { files: [{ path: "/a" }], net: ["a.test"] });
    const set = (p: Msg) => h.core.setGrant(p);
    await expect(
      set({ app: "app", driver: "files", item: "read+watch:/a", state: "allowed" }),
    ).rejects.toThrow("Touch ID");
    await expect(set({ app: "app", driver: "net", item: "a.test", state: "allowed" })).rejects.toThrow(
      "Touch ID",
    );
    await expect(set({ app: "app", driver: "net", item: "a.test", state: "yes" })).rejects.toThrow();
    await expect(set({ app: "app", driver: "net", item: "z.test", state: "denied" })).rejects.toThrow(
      "app does not request net:z.test",
    );
    await expect(set({ app: "nope", driver: "net", item: "a.test", state: "denied" })).rejects.toThrow(
      'no app named "nope"',
    );
    await expect(
      set({ app: "app", driver: "net", item: "a.test", state: "allowed", touchId: 1 }),
    ).rejects.toThrow();
    expect(await h.states("app")).toEqual({ "read+watch:/a": "pending", "a.test": "pending" });
    await set({ app: "app", driver: "files", item: "read+watch:/a", state: "allowed", touchId: true });
    await set({ app: "app", driver: "net", item: "a.test", state: "denied" });
    expect(await h.states("app")).toEqual({ "read+watch:/a": "allowed", "a.test": "denied" });
    expect(h.events.filter((e) => e.event === "grants.changed").length).toBeGreaterThanOrEqual(2);
    await set({ app: "app", driver: "net", item: "a.test", state: "pending" });
    expect(await h.states("app")).toEqual({ "read+watch:/a": "allowed", "a.test": "pending" });
    expect(await h.core.listGrants()).toMatchObject([{ name: "app", title: "app", items: [{}, {}] }]);
  });
});

describe("asking", () => {
  test("grant_request: nothing pending is not asked; no answer in time leaves items pending; denied items are not asked again", async () => {
    const h = await setup();
    await h.create("app");
    expect(await h.core.grant_request({ name: "app" })).toEqual({ asked: false, items: [] });
    expect(h.requests()).toEqual([]);
    await h.caps("app", { net: ["a.test", "b.test"] });
    const timedOut = await h.core.grant_request({ name: "app" });
    expect(timedOut.asked).toBe(true);
    expect(timedOut.items.map((i) => i.state)).toEqual(["pending", "pending"]);
    await h.decide("app", () => [{ driver: "net", item: "a.test", allow: false }]);
    await h.core.grant_request({ name: "app" });
    expect(h.requests().at(-1)).toMatchObject({ items: [{ item: "b.test" }] });
  });

  test("a write adding items while a window shows the app asks at once; results and summaries carry grants", async () => {
    const h = await setup();
    await h.create("app");
    const pg = await h.page("app");
    const r = await h.caps("app", { net: ["a.test"], notifications: true });
    expect(r.saved).toBe(true);
    expect(r.grants).toEqual({
      pending: [
        { driver: "net", item: "a.test", text: "Reach a.test", sensitive: false },
        { driver: "notifications", item: "notifications", text: "Show notifications", sensitive: false },
      ],
      denied: [],
    });
    expect(h.requests()).toMatchObject([{ app: { name: "app", title: "app" }, items: [{}, {}] }]);
    expect(h.events.some((e) => e.event === "grants.changed" && e.name === "app")).toBe(true);
    expect(await pg.next((m) => m.t === "cap.changed" && (m.grants as unknown[]).length === 2)).toBeDefined();
    expect((await h.core.list())[0]?.grants).toEqual({ allowed: 0, denied: 0, pending: 2 });
    // A write that adds nothing new does not ask again.
    await h.core.app_write({ name: "app", files: [{ path: "x.ts", content: "export {};\n" }] });
    expect(h.requests().length).toBe(1);
    await h.decide("app", (items) => items.map((i) => ({ ...i, allow: true })));
    const after = await h.core.app_write({ name: "app", files: [{ path: "y.ts", content: "export {};\n" }] });
    expect(after.grants).toBeUndefined();
    expect((await h.core.list())[0]?.grants).toEqual({ allowed: 2, denied: 0, pending: 0 });
  });
});

describe("the manifest", () => {
  test("an unknown capability key or a request items() refuses is a manifest error and nothing is committed", async () => {
    const h = await setup();
    await h.create("app");
    const dir = join(h.root, "apps", "app");
    const before = (await git.log({ fs, dir })).length;
    for (const caps of [{ midi: true }, { net: "a.test" }, { net: ["never.test"] }, []]) {
      const r = await h.caps("app", caps as Record<string, unknown>);
      expect(r.saved).toBe(false);
      expect(r.errors[0]).toMatchObject({ kind: "manifest", path: "app.json" });
    }
    expect((await git.log({ fs, dir })).length).toBe(before);
    expect(JSON.parse(fs.readFileSync(join(dir, "app.json"), "utf8")).capabilities).toBeUndefined();
  });

  test("app_create with data writes a read + watch files request linked as a table per file", async () => {
    const h = await setup();
    const r = await h.core.app_create({
      name: "explore",
      title: "Explore",
      open: false,
      data: ["/w/Results 2024.parquet", "/w/9lives.csv"],
    });
    const json = JSON.parse(fs.readFileSync(join(h.root, "apps", "explore", "app.json"), "utf8"));
    expect(json.capabilities.files).toEqual([
      { path: "/w/Results 2024.parquet", access: "read", watch: true, as: "results_2024" },
      { path: "/w/9lives.csv", access: "read", watch: true, as: "t_9lives" },
    ]);
    expect(r.grants?.pending.map((g) => g.item)).toEqual([
      "read+watch:/w/Results 2024.parquet",
      "read+watch:/w/9lives.csv",
    ]);
    await expect(h.core.app_create({ name: "bad", title: "b", data: [""] })).rejects.toThrow();
  });

  test("table names for data files", () => {
    expect(tableNameFor("/a/results.parquet")).toBe("results");
    expect(tableNameFor("/a/My-Data.v2.csv")).toBe("my_data_v2");
    expect(tableNameFor("/a/_x")).toBe("t__x");
    expect(tableNameFor(`/a/${"x".repeat(60)}.csv`)).toHaveLength(40);
    expect(dataRequests(["/a/r.csv", "/b/r.json"]).map((d) => d.as)).toEqual(["r", "r_2"]);
  });
});

describe("grants are keyed by app id", () => {
  test("a deleted and recreated app has no grants; the audit is kept", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    await h.allowAll("app");
    const pg = await h.page("app");
    expect(await pg.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({ ok: true });
    const oldId = (await h.core.list())[0]?.id as string;
    await h.core.deleteApp("app");
    const db = new GrantStore(join(h.root, "data", "grants.db"));
    expect(db.get(oldId).size).toBe(0);
    db.close();
    await h.create("app", { net: ["a.test"] });
    expect(await h.states("app")).toEqual({ "a.test": "pending" });
    const pg2 = await h.page("app");
    expect(await pg2.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({ code: "not-granted" });
    expect(h.audit("app").map((e) => e.outcome)).toEqual(["denied", "ok"]);
  });
});

describe("races and the audit", () => {
  test("a revoke while cover waits refuses the call, and run is never called", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    await h.allowAll("app");
    const pg = await h.page("app");
    const r = pg.call("net", "slow", { url: "https://a.test/" });
    await until(() => (coverGate.waiting ? true : undefined));
    await h.core.setGrant({ app: "app", driver: "net", item: "a.test", state: "denied" });
    coverGate.open();
    expect(await r).toMatchObject({ ok: false, code: "not-granted" });
    expect(ran).toEqual([]);
    expect(h.audit("app")[0]).toMatchObject({ method: "slow", outcome: "denied" });
  });

  test("a stream revoked before its first answer is refused and delivers no events", async () => {
    const h = await setup();
    await h.create("app", { files: [{ path: "/a" }] });
    await h.allowAll("app");
    const pg = await h.page("app");
    const r = pg.call("files", "slowWatch", { path: "/a" });
    await until(() => (runGate.waiting ? true : undefined));
    await h.core.setGrant({ app: "app", driver: "files", item: "read+watch:/a", state: "denied" });
    runGate.open();
    expect(await r).toMatchObject({ ok: false, code: "not-granted" });
    await Bun.sleep(40);
    expect(pg.got.filter((m) => m.t === "cap.event")).toEqual([]);
  });

  test("the audit stores the driver's summary (no query string); a not-granted call is audited denied", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test", "b.test"] });
    await h.decide("app", () => [{ driver: "net", item: "a.test", allow: true }]);
    const pg = await h.page("app");
    await pg.call("net", "fetch", { url: "https://a.test/p?secret=1" });
    await pg.call("net", "fetch", { url: "https://b.test/q?secret=2" });
    const [denied, ok] = h.audit("app");
    expect(ok).toMatchObject({ outcome: "ok", summary: "GET https://a.test/p" });
    expect(denied).toMatchObject({ outcome: "denied", summary: "GET https://b.test/q" });
    expect(JSON.stringify(h.audit("app"))).not.toContain("secret");
  });

  test("with the real net driver, a URL's ?token= never reaches the audit", async () => {
    const restore = setResolver(async () => [{ address: "192.0.2.1", family: 4 }]);
    try {
      const h = await setup({ ...DRIVERS, net: realNet });
      await h.create("app", { net: ["api.example.com"] });
      const pg = await h.page("app");
      const r = await pg.call("net", "fetch", { url: "https://api.example.com/v1/x?token=hunter2" });
      expect(r).toMatchObject({ ok: false, code: "not-granted" });
      const [e] = h.audit("app");
      expect(e).toMatchObject({ outcome: "denied", summary: "GET https://api.example.com/v1/x" });
      expect(JSON.stringify(h.audit("app"))).not.toContain("token");
      expect(String(r.error)).not.toContain("hunter2");
    } finally {
      restore();
    }
  });

  test("a redirect hop is checked against the grants now: A redirects to B, B revoked meanwhile, not-granted", async () => {
    const free = (opts: Omit<Parameters<typeof Bun.serve>[0], "port" | "hostname">) => {
      for (;;) {
        const s = Bun.serve({ ...opts, hostname: "127.0.0.1", port: 0 } as Parameters<typeof Bun.serve>[0]);
        if (s.port !== undefined && (s.port < PORT_RANGE.from || s.port > PORT_RANGE.to)) return s;
        s.stop(true);
      }
    };
    let release = () => {};
    let reachedB = 0;
    let started = false;
    const b = free({
      fetch: () => {
        reachedB++;
        return new Response("b");
      },
    });
    const a = free({
      fetch: () =>
        new Promise<Response>((r) => {
          started = true;
          release = () =>
            r(new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${b.port}/y` } }));
        }),
    });
    try {
      const h = await setup({ ...DRIVERS, net: realNet });
      const ia = `127.0.0.1:${a.port}`;
      const ib = `127.0.0.1:${b.port}`;
      await h.create("app", { net: [ia, ib] });
      await h.allowAll("app");
      const pg = await h.page("app");
      const r = pg.call("net", "fetch", { url: `http://${ia}/x` });
      await until(() => (started ? true : undefined));
      await h.core.setGrant({ app: "app", driver: "net", item: ib, state: "denied" });
      release();
      expect(await r).toMatchObject({ ok: false, code: "not-granted" });
      expect(reachedB).toBe(0);
    } finally {
      a.stop(true);
      b.stop(true);
    }
  });

  test("the audit summary names every host a followed redirect contacted", async () => {
    const free = (opts: Omit<Parameters<typeof Bun.serve>[0], "port" | "hostname">) => {
      for (;;) {
        const s = Bun.serve({ ...opts, hostname: "127.0.0.1", port: 0 } as Parameters<typeof Bun.serve>[0]);
        if (s.port !== undefined && (s.port < PORT_RANGE.from || s.port > PORT_RANGE.to)) return s;
        s.stop(true);
      }
    };
    const b = free({ fetch: () => new Response("b") });
    const a = free({
      fetch: () =>
        new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${b.port}/y?k=1` } }),
    });
    try {
      const h = await setup({ ...DRIVERS, net: realNet });
      await h.create("app", { net: [`127.0.0.1:${a.port}`, `127.0.0.1:${b.port}`] });
      await h.allowAll("app");
      const pg = await h.page("app");
      expect(await pg.call("net", "fetch", { url: `http://127.0.0.1:${a.port}/x?s=1` })).toMatchObject({
        ok: true,
      });
      const [e] = h.audit("app");
      expect(e?.summary).toBe(`GET http://127.0.0.1:${a.port}/x -> http://127.0.0.1:${b.port}/y`);
    } finally {
      a.stop(true);
      b.stop(true);
    }
  });

  test("an answer to a request of a deleted app changes nothing for a new app of the same name", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    h.core.grant_request({ name: "app" });
    const old = await until(() => h.requests().at(-1));
    await h.core.deleteApp("app");
    await h.create("app", { net: ["a.test"] });
    h.core.answerGrant({
      id: old.id,
      decisions: [{ driver: "net", item: "a.test", allow: true, touchId: true }],
    });
    await Bun.sleep(20);
    expect(await h.states("app")).toEqual({ "a.test": "pending" });
    const pg = await h.page("app");
    expect(await pg.call("net", "fetch", { url: "https://a.test/" })).toMatchObject({ code: "not-granted" });
  });
});

describe("host requests", () => {
  test("audit.list filters by app and seq, limits, and refuses malformed params", async () => {
    const h = await setup();
    await h.create("app", { net: ["a.test"] });
    const pg = await h.page("app");
    for (let i = 0; i < 3; i++) await pg.call("net", "fetch", { url: `https://a.test/${i}` });
    const all = h.core.auditList({});
    expect(all.map((e) => e.summary)).toEqual([2, 1, 0].map((i) => `GET https://a.test/${i}`));
    expect(h.core.auditList({ before: all[0]?.seq, limit: 1 }).map((e) => e.seq)).toEqual([
      all[1]?.seq as number,
    ]);
    expect(h.core.auditList({ app: "other" })).toEqual([]);
    for (const bad of [{ limit: 0 }, { before: "1" }, { app: 3 }, "x"])
      expect(() => h.core.auditList(bad)).toThrow();
  });

  test("the grant store prunes audit entries past AUDIT_KEEP_DAYS and keeps decisions by app id", async () => {
    const dir = await mkdtemp(join(tmpdir(), "magic-grants-"));
    let now = Date.UTC(2026, 0, 1);
    const g = new GrantStore(join(dir, "grants.db"), () => now);
    try {
      const e = {
        app: "a",
        appId: "1",
        driver: "net" as const,
        method: "fetch",
        outcome: "ok" as const,
        summary: "s",
      };
      g.audit(e);
      now += 91 * 86_400_000;
      g.audit(e);
      g.prune();
      expect(g.auditList().length).toBe(1);
      g.set("1", { driver: "net", item: "a.test" }, "allowed", true);
      expect(g.get("1").get("net:a.test")).toMatchObject({ state: "allowed", touchId: true });
      expect(g.get("2").size).toBe(0);
      g.dropApp("1");
      expect(g.get("1").size).toBe(0);
    } finally {
      g.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
