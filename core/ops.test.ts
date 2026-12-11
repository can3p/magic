import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import git from "isomorphic-git";
import {
  appOrigin,
  type CoreEvent,
  LOG_BUFFER,
  MAX_FILE_BYTES,
  PORT_RANGE,
  RUNTIME_WS_PATH,
  ToolError,
  type WriteError,
} from "./contracts.ts";
import { type Core, createOps } from "./ops.ts";
import { runtimeWsUrl } from "./serve.ts";

type Msg = Record<string, unknown>;

/** Plays the runtime of an app window: says hello, answers reload and snapshot. */
class FakeRuntime {
  ws: WebSocket;
  received: Msg[] = [];
  /** Errors sent before `ready` after each reload, and before `swapped` after each swap. */
  errorsOnReload: string[] = [];
  /** The answer to `try`: "silent" never answers, "close" closes the connection instead. */
  attempt: { ok: boolean; errors: Msg[]; checks: Msg[]; snapshot?: string } | "silent" | "close" = {
    ok: true,
    errors: [],
    checks: [],
  };
  /** Called with the id of each `try`, before the `attempt` setting is applied. */
  onTry?: (id: number) => void;
  swapOk = true;
  evalReply: Msg = { ok: true, value: "42" };
  opened: Promise<void>;
  constructor(port: number, origin = appOrigin(port), readyOnHello = false) {
    this.ws = new WebSocket(runtimeWsUrl(port), {
      headers: { Origin: origin },
    } as never);
    this.opened = new Promise((resolve, reject) => {
      this.ws.onopen = () => {
        this.send({ t: "hello" });
        if (readyOnHello) this.send({ t: "ready" });
        resolve();
      };
      this.ws.onerror = () => reject(new Error("ws refused"));
    });
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as Msg;
      this.received.push(m);
      if (m.t === "reload") {
        for (const message of this.errorsOnReload)
          this.send({ t: "error", source: "render", message, ts: Date.now() });
        this.send({ t: "ready", rev: m.rev });
      } else if (m.t === "try") {
        this.onTry?.(m.id as number);
        if (this.attempt === "close") this.ws.close();
        else if (this.attempt !== "silent") this.send({ t: "attempt", id: m.id, ...this.attempt });
      } else if (m.t === "swap") {
        for (const message of this.errorsOnReload)
          this.send({ t: "error", source: "render", message, ts: Date.now() });
        if (this.swapOk) this.send({ t: "swapped", rev: m.rev, ok: true });
        else {
          this.send({ t: "swapped", rev: m.rev, ok: false, error: "import failed" });
          this.send({ t: "ready", rev: m.rev });
        }
      } else if (m.t === "eval") this.send({ t: "eval", id: m.id, ...this.evalReply });
      else if (m.t === "snapshot") this.send({ t: "snapshot", id: m.id, text: 'heading "Hi"' });
    };
  }
  send(m: Msg) {
    this.ws.send(JSON.stringify(m));
  }
  close() {
    this.ws.close();
  }
}

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

/** In-memory user data per directory, like the real one in behaviour: seq never repeats. */
const dataStores = new Map<string, { seq: number; docs: Map<string, unknown>; log: Msg[] }>();
let datasetCalls: string[][] = [];
let datasetErrors: WriteError[] = [];
function fakeData(dir: string) {
  const state = dataStores.get(dir) ?? { seq: 0, docs: new Map(), log: [] as Msg[] };
  dataStores.set(dir, state);
  return {
    write(ops: Msg[]) {
      if (ops.some((o) => o.id === "bad")) throw new Error("bad id");
      const changes: Msg[] = ops.map((o) => ({ seq: ++state.seq, ts: 1, ...o }));
      for (const c of changes) {
        if (c.op === "put") state.docs.set(`${c.collection}/${c.id}`, c.doc);
        else state.docs.delete(`${c.collection}/${c.id}`);
      }
      state.log.push(...changes);
      return { seq: state.seq, changes: changes as never };
    },
    since(since: number) {
      if (since === 0 || since > state.seq)
        return {
          seq: state.seq,
          reset: true as const,
          docs: [...state.docs].map(([k, doc]) => ({
            collection: k.split("/")[0] as string,
            id: k.split("/")[1] as string,
            doc: doc as never,
          })),
        };
      return { seq: state.seq, changes: state.log.filter((c) => (c.seq as number) > since) as never };
    },
    seq: () => state.seq,
    close() {},
  };
}

async function setup(env?: {
  appsDir: string;
  dataDir: string;
  libDir: string;
  extra?: Partial<Parameters<typeof createOps>[0]>;
}) {
  datasetCalls = [];
  datasetErrors = [];
  const root = await mkdtemp(join(tmpdir(), "magic-core-"));
  const p = env ?? { appsDir: join(root, "apps"), dataDir: join(root, "data"), libDir: join(root, "lib") };
  await mkdir(p.libDir, { recursive: true });
  await Bun.write(join(p.libDir, "preact.js"), "export const marker = 1;\n");
  const events: CoreEvent[] = [];
  const runtimes: FakeRuntime[] = [];
  let autoRuntime = false;
  let core!: Core;
  core = createOps({
    paths: {
      ...p,
      registry: join(p.dataDir, "registry.json"),
      socket: join(p.dataDir, "core.sock"),
      grants: join(p.dataDir, "grants.db"),
      token: join(p.dataDir, "core.token"),
      trashDir: join(p.dataDir, "..", "trash"),
    },
    emit: (e) => {
      events.push(e);
      if (e.event === "window.open" && autoRuntime && !e.app.open)
        runtimes.push(new FakeRuntime(e.app.port, undefined, true));
    },
    readyTimeoutMs: 600,
    snapshotTimeoutMs: 600,
    shadowTimeoutMs: 400,
    evalTimeoutMs: 400,
    confirmTimeoutMs: 300,
    openUserData: (dir) => fakeData(dir),
    checkDatasets: async (_read, changed) => {
      datasetCalls.push(changed);
      return datasetErrors;
    },
    ...(env?.extra ?? {}),
  });
  await core.start();
  cleanup.push(async () => {
    for (const r of runtimes) r.close();
    await core.stop();
    if (!env) await rm(root, { recursive: true, force: true });
  });
  return {
    core,
    p,
    root,
    events,
    runtimes,
    autoRuntime: (on: boolean) => {
      autoRuntime = on;
    },
    async connect(name: string) {
      const port = (await core.list()).find((a) => a.name === name)?.port as number;
      const rt = new FakeRuntime(port);
      await rt.opened;
      runtimes.push(rt);
      return rt;
    },
    dir: (name: string) => join(p.appsDir, name),
    url: async (name: string, path = "/") =>
      `http://127.0.0.1:${(await core.list()).find((a) => a.name === name)?.port}${path}`,
  };
}

const commits = async (dir: string) => git.log({ fs, dir });
const snapshotDisk = async (core: Core, name: string) =>
  JSON.stringify(
    await Promise.all(
      (await core.app_read({ name })).files.map(async (f) => [
        f.path,
        (await core.app_read({ name, paths: [f.path] })).files[0]?.content,
      ]),
    ),
  );

const GOOD = 'import { render } from "preact";\nrender(<p>hi</p>, document.body);\n';

describe("app store", () => {
  test("app_create makes app.json, files, one commit and a registry port", async () => {
    const s = await setup();
    const r = await s.core.app_create({
      name: "demo",
      title: "Demo",
      files: [{ path: "main.tsx", content: GOOD }],
      open: false,
    });
    expect(r.open).toBe(false);
    const dir = s.dir("demo");
    expect(JSON.parse(await Bun.file(join(dir, "app.json")).text())).toMatchObject({
      name: "demo",
      title: "Demo",
    });
    expect(await Bun.file(join(dir, "main.tsx")).text()).toBe(GOOD);
    const log = await commits(dir);
    expect(log).toHaveLength(1);
    expect(log[0]?.commit.author).toMatchObject({ name: "Magic", email: "magic@localhost" });
    expect(r.rev).toBe(log[0]?.oid.slice(0, 7) as string);
    const reg = JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text());
    expect(reg.apps.demo.port).toBeGreaterThanOrEqual(PORT_RANGE.from);
    expect(reg.apps.demo.port).toBeLessThanOrEqual(PORT_RANGE.to);
    expect(s.events.some((e) => e.event === "apps.changed")).toBe(true);
  });

  test("app_create without files writes a hello-world main.tsx; bad and duplicate names are ToolErrors", async () => {
    const s = await setup();
    await s.core.app_create({ name: "hello", title: "Hello", open: false });
    expect((await s.core.app_read({ name: "hello", paths: ["main.tsx"] })).files[0]?.content).toContain(
      "preact",
    );
    await expect(s.core.app_create({ name: "hello", title: "x", open: false })).rejects.toBeInstanceOf(
      ToolError,
    );
    await expect(s.core.app_create({ name: "../x", title: "x" })).rejects.toBeInstanceOf(ToolError);
    await expect(
      s.core.app_create({
        name: "broken",
        title: "x",
        files: [{ path: "main.tsx", content: "const = ;" }],
        open: false,
      }),
    ).rejects.toBeInstanceOf(ToolError);
    expect(fs.existsSync(s.dir("broken"))).toBe(false);
  });

  test("app_write is one commit; patches apply in order against pending content", async () => {
    const s = await setup();
    await s.core.app_create({
      name: "demo",
      title: "Demo",
      files: [{ path: "main.tsx", content: GOOD }],
      open: false,
    });
    const r = await s.core.app_write({
      name: "demo",
      files: [{ path: "src/a.ts", content: "export const a = 1;\n" }],
      patches: [
        { path: "src/a.ts", old: "a = 1", new: "a = 2" },
        { path: "src/a.ts", old: "a = 2", new: "a = 3" },
      ],
      delete: ["main.tsx"],
    });
    expect(r.saved).toBe(true);
    expect(r.open).toBe(false);
    expect(r.snapshot).toBeUndefined();
    expect(await commits(s.dir("demo"))).toHaveLength(2);
    expect(await Bun.file(join(s.dir("demo"), "src/a.ts")).text()).toBe("export const a = 3;\n");
    expect(fs.existsSync(join(s.dir("demo"), "main.tsx"))).toBe(false);
  });

  const rejected: [
    string,
    (s: Awaited<ReturnType<typeof setup>>) => Parameters<Core["app_write"]>[0],
    WriteError["kind"],
  ][] = [
    [
      "a transpile error",
      () => ({
        name: "demo",
        files: [
          { path: "ok.ts", content: "export const x = 1;\n" },
          { path: "bad.tsx", content: "const a = 1;\nconst = ;\n" },
        ],
      }),
      "transpile",
    ],
    [
      "a patch whose old matches 0 times",
      () => ({
        name: "demo",
        files: [{ path: "ok.ts", content: "export const x = 1;\n" }],
        patches: [{ path: "main.tsx", old: "nope", new: "x" }],
      }),
      "patch",
    ],
    [
      "a patch whose old matches 2 times",
      () => ({
        name: "demo",
        files: [{ path: "ok.ts", content: "export const x = 1;\n" }],
        patches: [
          { path: "main.tsx", old: "document", new: "x" },
          { path: "main.tsx", old: "r", new: "x" },
        ],
      }),
      "patch",
    ],
    [
      "a bad path",
      () => ({
        name: "demo",
        files: [
          { path: "ok.ts", content: "export const x = 1;\n" },
          { path: "../evil.ts", content: "x" },
        ],
      }),
      "path",
    ],
    ["a reserved path", () => ({ name: "demo", files: [{ path: "lib/x.js", content: "x" }] }), "path"],
    [
      "an oversized file",
      () => ({
        name: "demo",
        files: [
          { path: "ok.ts", content: "export const x = 1;\n" },
          { path: "big.txt", content: "x".repeat(MAX_FILE_BYTES + 1) },
        ],
      }),
      "path",
    ],
    [
      "deleting a missing file",
      () => ({
        name: "demo",
        files: [{ path: "ok.ts", content: "export const x = 1;\n" }],
        delete: ["ghost.ts"],
      }),
      "path",
    ],
  ];
  for (const [what, req, kind] of rejected) {
    test(`${what} saves nothing`, async () => {
      const s = await setup();
      await s.core.app_create({
        name: "demo",
        title: "Demo",
        files: [{ path: "main.tsx", content: GOOD }],
        open: false,
      });
      const before = {
        disk: await snapshotDisk(s.core, "demo"),
        head: (await commits(s.dir("demo")))[0]?.oid,
      };
      const r = await s.core.app_write(req(s));
      expect(r.saved).toBe(false);
      expect(r.errors[0]?.kind).toBe(kind);
      expect(await snapshotDisk(s.core, "demo")).toBe(before.disk);
      expect((await commits(s.dir("demo")))[0]?.oid).toBe(before.head);
      expect(fs.existsSync(join(s.dir("demo"), "ok.ts"))).toBe(false);
    });
  }

  test("a transpile error reports path, line and column", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const r = await s.core.app_write({
      name: "demo",
      files: [{ path: "bad.ts", content: "const a = 1;\n  let b = ;\n" }],
    });
    expect(r.errors[0]).toMatchObject({ kind: "transpile", path: "bad.ts", line: 2, column: 11 });
  });

  test("app_revert makes a new commit whose tree equals the old rev, deleted files included", async () => {
    const s = await setup();
    const c = await s.core.app_create({
      name: "demo",
      title: "Demo",
      files: [
        { path: "main.tsx", content: GOOD },
        { path: "keep.txt", content: "v1" },
      ],
      open: false,
    });
    await s.core.app_write({
      name: "demo",
      files: [
        { path: "extra.ts", content: "export {};\n" },
        { path: "main.tsx", content: "export {};\n" },
      ],
      delete: ["keep.txt"],
    });
    const r = await s.core.app_revert({ name: "demo", rev: c.rev });
    const dir = s.dir("demo");
    const log = await commits(dir);
    expect(log).toHaveLength(3);
    expect(r.rev).toBe(log[0]?.oid.slice(0, 7) as string);
    expect(log[0]?.commit.tree).toBe(log[2]?.commit.tree);
    expect(await Bun.file(join(dir, "keep.txt")).text()).toBe("v1");
    expect(await Bun.file(join(dir, "main.tsx")).text()).toBe(GOOD);
    expect(fs.existsSync(join(dir, "extra.ts"))).toBe(false);
    const head1 = await s.core.app_revert({ name: "demo", rev: "HEAD~1" });
    expect(head1.rev).not.toBe(r.rev);
    await expect(s.core.app_revert({ name: "demo", rev: "main" })).rejects.toBeInstanceOf(ToolError);
    await expect(s.core.app_revert({ name: "demo", rev: "deadbeef" })).rejects.toBeInstanceOf(ToolError);
  });
});

describe("serving", () => {
  test("a port serves index.html, transpiled tsx, extensionless imports and /lib/", async () => {
    const s = await setup();
    await s.core.app_create({
      name: "demo",
      title: "Demo & <Co>",
      files: [
        { path: "main.tsx", content: 'import { Timer } from "./timer";\nexport const x = <Timer />;\n' },
        { path: "timer.tsx", content: "export const Timer = () => <b>t</b>;\n" },
        { path: "style.css", content: "body{}" },
      ],
      open: false,
    });
    const index = await fetch(await s.url("demo"));
    expect(index.headers.get("cache-control")).toBe("no-store");
    expect(index.headers.get("content-type")).toContain("text/html");
    const html = await index.text();
    expect(html).toContain("Demo &#38; &#60;Co&#62;");
    expect(html).toContain('src="/main.tsx"');
    const tsx = await fetch(await s.url("demo", "/main.tsx"));
    expect(tsx.headers.get("content-type")).toContain("javascript");
    const js = await tsx.text();
    expect(js).toContain('"preact/jsx-runtime"');
    expect(js).not.toMatch(/"react\/jsx/);
    expect(js).not.toContain("jsxDEV");
    expect(js).not.toContain("<Timer");
    expect(await (await fetch(await s.url("demo", "/timer"))).text()).toContain("preact/jsx-runtime");
    expect((await fetch(await s.url("demo", "/style.css"))).headers.get("content-type")).toContain(
      "text/css",
    );
    const lib = await fetch(await s.url("demo", "/lib/preact.js"));
    expect(await lib.text()).toBe("export const marker = 1;\n");
    expect((await fetch(await s.url("demo", "/lib/missing.js"))).status).toBe(404);
  });

  test("404s traversal, .git and other apps' files", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    await s.core.app_create({
      name: "other",
      title: "Other",
      files: [{ path: "other.txt", content: "secret" }],
      open: false,
    });
    await Bun.write(join(s.p.appsDir, "outside.txt"), "outside");
    await Bun.write(join(s.p.libDir, "..", "outside-lib.txt"), "outside");
    for (const path of [
      "/..%2foutside.txt",
      "/%2e%2e/outside.txt",
      "/.git/config",
      "/.git/HEAD",
      "/other.txt",
      "/..%2fother%2fother.txt",
      "/lib/..%2foutside-lib.txt",
      "/lib/../outside-lib.txt",
      "/__magic/other",
      "/app.json/..%2f..%2foutside.txt",
    ]) {
      const res = await fetch(await s.url("demo", path));
      expect([path, res.status]).toEqual([path, 404]);
    }
    expect((await fetch(await s.url("other", "/other.txt"))).status).toBe(200);
  });

  test("a restarted core gives an app the same port", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const port = (await s.core.list())[0]?.port;
    await s.core.stop();
    const s2 = await setup(s.p);
    expect((await s2.core.list())[0]?.port).toBe(port);
    expect((await fetch(await s2.url("demo"))).status).toBe(200);
  });

  test("a busy saved port is replaced and saved", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const port = (await s.core.list())[0]?.port as number;
    await s.core.stop();
    const blocker = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("x") });
    cleanup.push(() => void blocker.stop(true));
    const s2 = await setup(s.p);
    const now = (await s2.core.list())[0]?.port;
    expect(now).not.toBe(port);
    expect(JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text()).apps.demo.port).toBe(now);
  });

  test("the WebSocket refuses a foreign or missing Origin", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const port = (await s.core.list())[0]?.port as number;
    const foreign = new FakeRuntime(port, "http://127.0.0.1:1");
    await expect(foreign.opened).rejects.toThrow();
    const raw = await fetch(`http://127.0.0.1:${port}${RUNTIME_WS_PATH}`, {
      headers: { Upgrade: "websocket", Connection: "Upgrade" },
    });
    expect(raw.status).toBe(403);
    const ok = new FakeRuntime(port);
    await ok.opened;
    s.runtimes.push(ok);
    expect((await s.core.list())[0]?.open).toBe(true);
  });
});

describe("runtime hub and loading", () => {
  test("app_write with a runtime connected swaps it and returns its errors and snapshot", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const rt = await s.connect("demo");
    rt.errorsOnReload = ["boom"];
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r.saved).toBe(true);
    expect(r.verified).toBe(true);
    expect(r.open).toBe(true);
    expect(r.snapshot).toBe('heading "Hi"');
    expect(r.errors).toEqual([{ kind: "render", message: "boom" }]);
    expect(rt.received.find((m) => m.t === "swap")).toEqual({ t: "swap", rev: r.rev, entry: "main.tsx" });
    // errors from before the reload are not repeated
    rt.errorsOnReload = [];
    expect(
      (await s.core.app_write({ name: "demo", files: [{ path: "b.ts", content: "export {};\n" }] })).errors,
    ).toEqual([]);
    // revert reloads too
    const rv = await s.core.app_revert({ name: "demo", rev: "HEAD~2" });
    expect(rv.snapshot).toBe('heading "Hi"');
    expect(rt.received.filter((m) => m.t === "swap")).toHaveLength(3);
    expect(rt.received.filter((m) => m.t === "reload")).toHaveLength(0);
  });

  test("app_write with no runtime returns open false, no snapshot, and opens no window", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const before = s.events.filter((e) => e.event === "window.open").length;
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r).toMatchObject({ saved: true, open: false, errors: [] });
    expect(r.snapshot).toBeUndefined();
    expect(s.events.filter((e) => e.event === "window.open")).toHaveLength(before);
  });

  test("app_create and app_open ask the host for a window and wait for the runtime", async () => {
    const s = await setup();
    s.autoRuntime(true);
    const r = await s.core.app_create({ name: "demo", title: "Demo" });
    expect(r.open).toBe(true);
    expect(r.snapshot).toBe('heading "Hi"');
    const opens = s.events.filter((e) => e.event === "window.open");
    expect(opens).toHaveLength(1);
    // closing the runtime changes the open state and tells the host
    s.runtimes[0]?.close();
    await Bun.sleep(100);
    const last = [...s.events].reverse().find((e) => e.event === "apps.changed");
    expect(last?.event === "apps.changed" && last.apps[0]?.open).toBe(false);
    // reopening works
    const again = await s.core.app_open({ name: "demo" });
    expect(again.open).toBe(true);
    expect(s.events.filter((e) => e.event === "window.open")).toHaveLength(2);
  });

  test("app_open without a window coming up returns open false after the ready timeout", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const r = await s.core.app_open({ name: "demo" });
    expect(r).toMatchObject({ open: false, errors: [] });
    expect(s.events.some((e) => e.event === "window.open")).toBe(true);
  });

  test("logs: increasing seq, errors logged at level error, ring buffer of LOG_BUFFER", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const rt = await s.connect("demo");
    rt.send({ t: "log", level: "info", text: "one", ts: 1 });
    rt.send({ t: "error", source: "window", message: "bad", ts: 2 });
    await Bun.sleep(100);
    const { entries } = await s.core.app_logs({ name: "demo" });
    expect(entries.map((e) => [e.level, e.text.includes("bad") || e.text === "one"])).toEqual([
      ["info", true],
      ["error", true],
    ]);
    expect(entries[1]?.seq).toBeGreaterThan(entries[0]?.seq as number);
    expect((await s.core.app_logs({ name: "demo", after: entries[0]?.seq })).entries).toHaveLength(1);
    for (let i = 0; i < LOG_BUFFER + 20; i++) rt.send({ t: "log", level: "log", text: `n${i}`, ts: i });
    await Bun.sleep(300);
    const all = (await s.core.app_logs({ name: "demo", limit: 10_000 })).entries;
    expect(all).toHaveLength(LOG_BUFFER);
    expect(all.at(-1)?.text).toBe(`n${LOG_BUFFER + 19}`);
    expect((await s.core.app_logs({ name: "demo", limit: 3 })).entries).toHaveLength(3);
  });

  test("unknown apps are ToolErrors", async () => {
    const s = await setup();
    for (const call of [
      s.core.app_read({ name: "nope" }),
      s.core.app_write({ name: "nope" }),
      s.core.app_snapshot({ name: "nope" }),
      s.core.app_logs({ name: "nope" }),
      s.core.app_open({ name: "nope" }),
      s.core.app_revert({ name: "nope", rev: "HEAD" }),
    ])
      await expect(call).rejects.toBeInstanceOf(ToolError);
  });
});

describe("registry follows the apps dir", () => {
  const seed = async (apps: string, name: string, extra: Record<string, string> = {}) => {
    await mkdir(join(apps, name), { recursive: true });
    await Bun.write(join(apps, name, "app.json"), JSON.stringify({ name, title: `T ${name}` }));
    await Bun.write(join(apps, name, "main.tsx"), GOOD);
    for (const [k, v] of Object.entries(extra)) await Bun.write(join(apps, name, k), v);
  };

  test("copied-in apps (with and without .git) are adopted, served and writable; invalid ones skipped; deleted ones dropped", async () => {
    const s = await setup();
    await s.core.stop();
    await seed(s.p.appsDir, "plain");
    await seed(s.p.appsDir, "withgit");
    const g = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: join(s.p.appsDir, "withgit") });
    g("init", "-q");
    g("add", ".");
    g("-c", "user.name=x", "-c", "user.email=x@x", "commit", "-qm", "seed");
    await mkdir(join(s.p.appsDir, "junk"), { recursive: true });
    await Bun.write(join(s.p.appsDir, "junk", "app.json"), "{nope");
    await seed(s.p.appsDir, "wrongname");
    await Bun.write(
      join(s.p.appsDir, "wrongname", "app.json"),
      JSON.stringify({ name: "other", title: "x" }),
    );

    const s2 = await setup(s.p);
    const apps = await s2.core.list();
    expect(apps.map((a) => a.name)).toEqual(["plain", "withgit"]);
    for (const a of apps) {
      expect(a.port).toBeGreaterThanOrEqual(PORT_RANGE.from);
      expect((await fetch(a.url)).status).toBe(200);
      const before = (await commits(s2.dir(a.name))).length;
      expect(before).toBe(1);
      const r = await s2.core.app_write({ name: a.name, files: [{ path: "x.ts", content: "export {};\n" }] });
      expect(r.saved).toBe(true);
      expect(await commits(s2.dir(a.name))).toHaveLength(2);
    }

    await s2.core.stop();
    await rm(s2.dir("plain"), { recursive: true });
    const s3 = await setup(s.p);
    expect((await s3.core.list()).map((a) => a.name)).toEqual(["withgit"]);
    const reg = JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text());
    expect(Object.keys(reg.apps)).toEqual(["withgit"]);
  });
});

const types = (rt: FakeRuntime) => rt.received.map((m) => m.t);
const open = async (s: Awaited<ReturnType<typeof setup>>, files = [{ path: "main.tsx", content: GOOD }]) => {
  await s.core.app_create({ name: "demo", title: "Demo", files, open: false });
  return s.connect("demo");
};

describe("the live loop", () => {
  test("a passing write is tried in a shadow, committed, then swapped, with checks verified", async () => {
    const s = await setup();
    const rt = await open(s, [
      { path: "main.tsx", content: GOOD },
      { path: "checks.ts", content: "export default {};\n" },
    ]);
    rt.attempt = { ok: true, errors: [], checks: [{ name: "adds", ok: true, ms: 3 }] };
    const r = await s.core.app_write({
      name: "demo",
      files: [{ path: "a.ts", content: "export {};\n" }],
      message: "Add a",
    });
    expect(r).toMatchObject({ saved: true, verified: true, open: true, errors: [] });
    expect(r.checks).toEqual([{ name: "adds", ok: true, ms: 3 }]);
    expect(types(rt).filter((t) => t === "try" || t === "swap")).toEqual(["try", "swap"]);
    const tried = rt.received.find((m) => m.t === "try") as Msg;
    expect(tried).toMatchObject({ entry: "main.tsx", checks: true });
    expect(String(tried.v)).toMatch(/^c[0-9]+$/);
    const log = await commits(s.dir("demo"));
    expect(log[0]?.commit.message.trim()).toBe("Add a");
    expect(r.rev).toBe(log[0]?.oid.slice(0, 7) as string);
  });

  const failures: [string, (rt: FakeRuntime) => void, WriteError["kind"], boolean][] = [
    [
      "a load error",
      (rt) => {
        rt.attempt = { ok: false, errors: [{ source: "load", message: "no such export" }], checks: [] };
      },
      "load",
      true,
    ],
    [
      "a failing check",
      (rt) => {
        rt.attempt = {
          ok: false,
          errors: [],
          checks: [{ name: "adds", ok: false, message: "wanted 3", ms: 1 }],
          snapshot: 'heading "Broken"',
        };
      },
      "check",
      true,
    ],
    [
      "a shadow that never answers",
      (rt) => {
        rt.attempt = "silent";
      },
      "timeout",
      false,
    ],
    [
      "the window closing mid-attempt",
      (rt) => {
        rt.attempt = "close";
      },
      "timeout",
      false,
    ],
  ];
  for (const [what, arrange, kind, verified] of failures) {
    test(`${what} keeps the tree, HEAD and the live page, and sends no swap`, async () => {
      const s = await setup();
      const rt = await open(s);
      const before = {
        disk: await snapshotDisk(s.core, "demo"),
        head: (await commits(s.dir("demo")))[0]?.oid,
      };
      arrange(rt);
      const r = await s.core.app_write({
        name: "demo",
        files: [
          { path: "main.tsx", content: "export {};\n" },
          { path: "deep/new/added.ts", content: "export {};\n" },
        ],
        delete: [],
      });
      expect(r.saved).toBe(false);
      expect(r.verified).toBe(verified);
      expect(r.errors.map((e) => e.kind)).toContain(kind);
      expect(await snapshotDisk(s.core, "demo")).toBe(before.disk);
      expect(fs.existsSync(join(s.dir("demo"), "deep"))).toBe(false);
      expect((await commits(s.dir("demo")))[0]?.oid).toBe(before.head);
      expect(types(rt)).not.toContain("swap");
      expect(types(rt)).not.toContain("reload");
      const { entries } = await s.core.app_logs({ name: "demo" });
      expect(entries.some((e) => e.level === "warn" && e.text.includes("not saved"))).toBe(true);
    });
  }

  test("a failing check reports the check and the shadow's snapshot", async () => {
    const s = await setup();
    const rt = await open(s);
    rt.attempt = {
      ok: false,
      errors: [],
      checks: [{ name: "adds", ok: false, message: "wanted 3", ms: 1 }],
      snapshot: 'heading "Broken"',
    };
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r.errors).toEqual([{ kind: "check", message: "adds: wanted 3" }]);
    expect(r.snapshot).toBe('heading "Broken"');
    expect(r.checks[0]?.ok).toBe(false);
  });

  test("a static failure never reaches the shadow and leaves everything as it was", async () => {
    const s = await setup();
    const rt = await open(s);
    const head = (await commits(s.dir("demo")))[0]?.oid;
    const r = await s.core.app_write({ name: "demo", files: [{ path: "bad.ts", content: "const = ;" }] });
    expect(r).toMatchObject({ saved: false, verified: false });
    expect(types(rt)).not.toContain("try");
    expect(fs.existsSync(join(s.dir("demo"), "bad.ts"))).toBe(false);
    expect((await commits(s.dir("demo")))[0]?.oid).toBe(head);
  });

  test("with no window the write is committed after static checks, unverified", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r).toMatchObject({ saved: true, verified: false, open: false, checks: [] });
    expect(await commits(s.dir("demo"))).toHaveLength(2);
  });

  test("an app.json change reloads instead of swapping and tells the host", async () => {
    const s = await setup();
    const rt = await open(s);
    const before = s.events.filter((e) => e.event === "apps.changed").length;
    const r = await s.core.app_write({
      name: "demo",
      patches: [{ path: "app.json", old: '"title": "Demo"', new: '"title": "Renamed"' }],
    });
    expect(r.saved).toBe(true);
    expect(types(rt).filter((t) => t === "try" || t === "swap" || t === "reload")).toEqual(["try", "reload"]);
    expect(s.events.filter((e) => e.event === "apps.changed").length).toBeGreaterThan(before);
    expect((await s.core.list())[0]?.title).toBe("Renamed");
  });

  test("a swap the page reports failed is reported, and the page reloaded", async () => {
    const s = await setup();
    const rt = await open(s);
    rt.swapOk = false;
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r.saved).toBe(true);
    expect(r.errors).toEqual([{ kind: "load", message: "import failed" }]);
  });

  test("app_revert goes through the shadow; a failed revert changes nothing", async () => {
    const s = await setup();
    const rt = await open(s);
    const first = (await commits(s.dir("demo")))[0]?.oid.slice(0, 7) as string;
    await s.core.app_write({ name: "demo", files: [{ path: "x.ts", content: "export {};\n" }] });
    const r = await s.core.app_revert({ name: "demo", rev: first });
    expect(r).toMatchObject({ saved: true, verified: true });
    expect(fs.existsSync(join(s.dir("demo"), "x.ts"))).toBe(false);
    expect(types(rt).filter((t) => t === "try")).toHaveLength(2);
    const head = (await commits(s.dir("demo")))[0]?.oid;
    rt.attempt = { ok: false, errors: [{ source: "render", message: "bad" }], checks: [] };
    const back = await s.core.app_revert({ name: "demo", rev: "HEAD~1" });
    expect(back.saved).toBe(false);
    expect((await commits(s.dir("demo")))[0]?.oid).toBe(head);
    expect(fs.existsSync(join(s.dir("demo"), "x.ts"))).toBe(false);
  });

  test("app_history lists commits newest first with the limit", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    await s.core.app_write({
      name: "demo",
      files: [{ path: "a.ts", content: "export {};\n" }],
      message: "Add a",
    });
    const { entries } = await s.core.app_history({ name: "demo" });
    expect(entries.map((e) => e.message)).toEqual(["Add a", "Create demo"]);
    expect(entries[0]?.ts).toBeGreaterThan(Date.now() - 60_000);
    expect((await s.core.app_history({ name: "demo", limit: 1 })).entries).toHaveLength(1);
  });

  test("app_eval runs in the page; no window, a failure and a silent page are reported", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    expect(await s.core.app_eval({ name: "demo", js: "1" })).toEqual({ open: false, ok: false });
    const rt = await s.connect("demo");
    expect(await s.core.app_eval({ name: "demo", js: "1" })).toEqual({ open: true, ok: true, value: "42" });
    expect(rt.received.find((m) => m.t === "eval")).toMatchObject({ js: "1" });
    rt.evalReply = { ok: false, error: "ReferenceError: x" };
    expect(await s.core.app_eval({ name: "demo", js: "x" })).toEqual({
      open: true,
      ok: false,
      error: "ReferenceError: x",
    });
    rt.evalReply = { ok: true, value: "x".repeat(5000) };
    expect((await s.core.app_eval({ name: "demo", js: "x" })).value).toHaveLength(4000);
    rt.send = () => {};
    expect((await s.core.app_eval({ name: "demo", js: "x" })).error).toContain("did not answer");
  });
});

const until = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await Bun.sleep(10);
};

describe("user data routing", () => {
  test("data.write acks the writer, feeds every runtime, and data.sync answers a feed or a snapshot", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const a = await s.connect("demo");
    const b = await s.connect("demo");
    a.send({ t: "data.sync", since: 0 });
    await until(() => types(a).includes("data.snapshot"));
    expect(a.received.find((m) => m.t === "data.snapshot")).toEqual({ t: "data.snapshot", seq: 0, docs: [] });
    a.send({ t: "data.write", id: 7, ops: [{ op: "put", collection: "notes", id: "n1", doc: { x: 1 } }] });
    await until(() => types(a).includes("data.ack") && types(b).includes("data.feed"));
    expect(a.received.find((m) => m.t === "data.ack")).toEqual({ t: "data.ack", id: 7, seq: 1 });
    const feed = b.received.find((m) => m.t === "data.feed") as Msg;
    expect(feed.seq).toBe(1);
    expect(types(b)).not.toContain("data.ack");
    expect(types(a)).toContain("data.feed");
    b.send({ t: "data.sync", since: 0 });
    await until(() => types(b).includes("data.snapshot"));
    expect((b.received.find((m) => m.t === "data.snapshot") as Msg).docs).toEqual([
      { collection: "notes", id: "n1", doc: { x: 1 } },
    ]);
    b.send({ t: "data.sync", since: 1 });
    await until(() => b.received.filter((m) => m.t === "data.feed").length >= 2);
    expect(b.received.filter((m) => m.t === "data.feed").at(-1)).toEqual({
      t: "data.feed",
      seq: 1,
      changes: [],
    });
  });

  test("a refused write is rejected to the writer and fed to nobody", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const a = await s.connect("demo");
    const b = await s.connect("demo");
    a.send({ t: "data.write", id: 1, ops: [{ op: "put", collection: "n", id: "bad", doc: 1 }] });
    a.send({ t: "data.write", id: 2, ops: "nope" });
    await until(() => a.received.filter((m) => m.t === "data.reject").length === 2);
    expect(a.received.filter((m) => m.t === "data.reject")).toEqual([
      { t: "data.reject", id: 1, error: "bad id" },
      { t: "data.reject", id: 2, error: "ops must be an array" },
    ]);
    expect(types(b)).not.toContain("data.feed");
  });

  test("user data lives under the app's id, never under its name", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const id = (await s.core.list())[0]?.id as string;
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    // Data a name-keyed path would hold: it must neither be read nor written.
    const byName = join(s.p.dataDir, "apps", "demo");
    dataStores.set(byName, { seq: 5, docs: new Map([["n/old", 1]]), log: [] });
    const a = await s.connect("demo");
    a.send({ t: "data.sync", since: 0 });
    await until(() => types(a).includes("data.snapshot"));
    expect(a.received.find((m) => m.t === "data.snapshot")).toEqual({ t: "data.snapshot", seq: 0, docs: [] });
    a.send({ t: "data.write", id: 1, ops: [{ op: "put", collection: "n", id: "1", doc: 1 }] });
    await until(() => types(a).includes("data.ack"));
    expect(dataStores.get(join(s.p.dataDir, "apps", id))?.seq).toBe(1);
    expect(dataStores.get(byName)?.seq).toBe(5);
  });
});

describe("serving versions", () => {
  test("/?v= puts the version on the entry and relative imports carry it", async () => {
    const s = await setup();
    await s.core.app_create({
      name: "demo",
      title: "Demo",
      files: [
        {
          path: "main.tsx",
          content:
            'import { a } from "./a";\nimport "./side";\nexport { b } from "../b";\nexport const lazy = () => import("./lazy");\nimport { render } from "preact";\nconsole.log(a, render);\n',
        },
        { path: "a.ts", content: "export const a = 1;\n" },
      ],
      open: false,
    });
    expect(await (await fetch(await s.url("demo", "/?v=c5"))).text()).toContain('src="/main.tsx?v=c5"');
    expect(await (await fetch(await s.url("demo", "/"))).text()).toContain('src="/main.tsx"');
    const js = await (await fetch(await s.url("demo", "/main.tsx?v=abc1234"))).text();
    for (const spec of ["./a", "./side", "../b", "./lazy"]) expect(js).toContain(`"${spec}?v=abc1234"`);
    expect(js).toContain('"preact"');
    expect(js).not.toContain("preact?v");
    const plain = await (await fetch(await s.url("demo", "/main.tsx"))).text();
    expect(plain).not.toContain("?v=");
    expect((await fetch(await s.url("demo", "/a?v=abc1234"))).status).toBe(200);
  });
});

describe("data files and datasets", () => {
  test("base64 is accepted under data/ only; app_read gives no content for binary files", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80]);
    const ok = await s.core.app_write({
      name: "demo",
      files: [{ path: "data/blob/x.bin", content: bytes.toString("base64"), encoding: "base64" }],
    });
    expect(ok.saved).toBe(true);
    expect(new Uint8Array(await Bun.file(join(s.dir("demo"), "data/blob/x.bin")).arrayBuffer())).toEqual(
      new Uint8Array(bytes),
    );
    const read = await s.core.app_read({ name: "demo", paths: ["data/blob/x.bin", "main.tsx"] });
    expect(read.files[0]).toEqual({ path: "data/blob/x.bin", bytes: 4 });
    expect(read.files[1]?.content).toContain("preact");
    const bad = await s.core.app_write({
      name: "demo",
      files: [{ path: "x.bin", content: bytes.toString("base64"), encoding: "base64" }],
    });
    expect(bad).toMatchObject({ saved: false });
    expect(bad.errors[0]?.kind).toBe("path");
    const garbage = await s.core.app_write({
      name: "demo",
      files: [{ path: "data/y.bin", content: "not base64!", encoding: "base64" }],
    });
    expect(garbage.saved).toBe(false);
  });

  test("datasets are checked only when a write touches data/, and their errors refuse the write", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(datasetCalls).toEqual([]);
    datasetErrors = [{ kind: "dataset", path: "data/t/dataset.json", message: "id not unique" }];
    const r = await s.core.app_write({
      name: "demo",
      files: [{ path: "data/t/dataset.json", content: "{}" }],
    });
    expect(datasetCalls).toEqual([["data/t/dataset.json"]]);
    expect(r).toMatchObject({ saved: false, errors: datasetErrors });
    expect(fs.existsSync(join(s.dir("demo"), "data"))).toBe(false);
  });
});

describe("registry versions and pins", () => {
  test("a version 1 registry is upgraded: id is the name, default pins", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const port = (await s.core.list())[0]?.port;
    await s.core.stop();
    await Bun.write(
      s.p.dataDir ? join(s.p.dataDir, "registry.json") : "",
      JSON.stringify({ version: 1, apps: { demo: { port, createdAt: "2020-01-01T00:00:00.000Z" } } }),
    );
    const s2 = await setup(s.p);
    expect((await s2.core.list())[0]).toMatchObject({ id: "demo", port, pins: { spotlight: true } });
    expect(JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text()).version).toBe(2);
  });

  test("app.pin merges pins, an empty hotkey clears it, and apps.changed is sent", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    expect((await s.core.list())[0]?.pins).toEqual({ spotlight: true });
    const set = await s.core.pin("demo", { hotkey: "Ctrl+Alt+D" });
    expect(set.pins).toEqual({ spotlight: true, hotkey: "Ctrl+Alt+D" });
    const off = await s.core.pin("demo", { spotlight: false });
    expect(off.pins).toEqual({ spotlight: false, hotkey: "Ctrl+Alt+D" });
    const cleared = await s.core.pin("demo", { hotkey: "" });
    expect(cleared.pins).toEqual({ spotlight: false });
    expect("hotkey" in cleared.pins).toBe(false);
    const reg = JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text());
    expect(reg.apps.demo.pins).toEqual({ spotlight: false });
    const last = [...s.events].reverse().find((e) => e.event === "apps.changed");
    expect(last?.event === "apps.changed" && last.apps[0]?.pins).toEqual({ spotlight: false });
    await expect(s.core.pin("nope", {})).rejects.toBeInstanceOf(ToolError);
  });

  test("an app adopted from a copied-in folder gets a 16-hex id and default pins", async () => {
    const s = await setup();
    await s.core.stop();
    await mkdir(join(s.p.appsDir, "copied"), { recursive: true });
    await Bun.write(join(s.p.appsDir, "copied", "app.json"), JSON.stringify({ name: "copied", title: "C" }));
    await Bun.write(join(s.p.appsDir, "copied", "main.tsx"), GOOD);
    const s2 = await setup(s.p);
    const app = (await s2.core.list())[0];
    expect(app?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(app?.pins).toEqual({ spotlight: true });
  });
});

describe("deleting an app", () => {
  const confirmEvent = (s: Awaited<ReturnType<typeof setup>>) =>
    s.events.find((e) => e.event === "confirm") as Extract<CoreEvent, { event: "confirm" }> | undefined;
  const trash = (s: Awaited<ReturnType<typeof setup>>) => join(s.p.dataDir, "..", "trash");
  const withData = async (s: Awaited<ReturnType<typeof setup>>) => {
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const id = (await s.core.list())[0]?.id as string;
    await Bun.write(join(s.p.dataDir, "apps", id, "user.db"), "rows");
    return id;
  };
  /** A core whose questions wait long: for tests that answer them by hand, on a loaded machine. */
  const setupPatient = async () => {
    const root = await mkdtemp(join(tmpdir(), "magic-patient-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    return setup({
      appsDir: join(root, "apps"),
      dataDir: join(root, "data"),
      libDir: join(root, "lib"),
      extra: { confirmTimeoutMs: 30_000 },
    });
  };
  const answerWhenAsked = (s: Awaited<ReturnType<typeof setup>>, ok: boolean) =>
    (async () => {
      for (let i = 0; i < 200 && !confirmEvent(s); i++) await Bun.sleep(5);
      s.core.answerConfirm((confirmEvent(s) as { id: number }).id, ok);
    })();

  test("a refused confirm changes nothing", async () => {
    const s = await setup();
    const id = await withData(s);
    const ev = s.events.length;
    const [r] = await Promise.all([s.core.app_delete({ name: "demo" }), answerWhenAsked(s, false)]);
    expect(r).toEqual({ deleted: false });
    expect(confirmEvent(s)).toMatchObject({ event: "confirm", action: "Delete" });
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
    expect(fs.existsSync(join(s.p.dataDir, "apps", id, "user.db"))).toBe(true);
    expect((await s.core.list()).map((a) => a.name)).toEqual(["demo"]);
    expect(s.events.slice(ev).some((e) => e.event === "app.deleted")).toBe(false);
  });

  test("no answer in time is a no, and a late answer cannot confirm a later delete", async () => {
    const s = await setup();
    await withData(s);
    expect(await s.core.app_delete({ name: "demo" })).toEqual({ deleted: false });
    const first = confirmEvent(s) as { id: number };
    const second = s.core.app_delete({ name: "demo" });
    await Bun.sleep(20);
    s.core.answerConfirm(first.id, true); // late, for the first question
    let settled = false;
    second.then(() => {
      settled = true;
    });
    await Bun.sleep(50);
    expect(settled).toBe(false);
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
    const asked = s.events.filter((e) => e.event === "confirm");
    expect(asked).toHaveLength(2);
    s.core.answerConfirm((asked[1] as { id: number }).id, false);
    expect(await second).toEqual({ deleted: false });
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
  });

  test("only the first answer to a question counts", async () => {
    const s = await setupPatient();
    await withData(s);
    const del = s.core.app_delete({ name: "demo" });
    await Bun.sleep(20);
    const id = (confirmEvent(s) as { id: number }).id;
    s.core.answerConfirm(id, false);
    s.core.answerConfirm(id, true);
    expect(await del).toEqual({ deleted: false });
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
  });

  test("only a boolean true confirms", async () => {
    const s = await setupPatient();
    await withData(s);
    for (const bad of ["yes", 1, {}, null, "true"]) {
      const del = s.core.app_delete({ name: "demo" });
      await Bun.sleep(10);
      const id = s.events.filter((e) => e.event === "confirm").at(-1) as { id: number };
      s.core.answerConfirm(id.id, bad as never);
      expect(await del).toEqual({ deleted: false });
    }
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
  });

  test("stop() answers a waiting question no", async () => {
    const s = await setupPatient();
    await withData(s);
    const del = s.core.app_delete({ name: "demo" });
    await Bun.sleep(20);
    await s.core.stop();
    expect(await del).toEqual({ deleted: false });
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
  });

  test("two deletes in flight: each answer goes to its own question, the app goes once", async () => {
    const s = await setupPatient();
    await withData(s);
    await s.core.app_create({ name: "other", title: "Other", open: false });
    const d1 = s.core.app_delete({ name: "demo" });
    const d2 = s.core.app_delete({ name: "demo" });
    const d3 = s.core.app_delete({ name: "other" });
    await Bun.sleep(20);
    const asked = s.events.filter((e) => e.event === "confirm") as { id: number; title: string }[];
    expect(asked).toHaveLength(3);
    const demos = asked.filter((a) => a.title.includes("Demo"));
    const other = asked.find((a) => a.title.includes("Other"));
    expect(demos).toHaveLength(2);
    s.core.answerConfirm(other?.id as number, false); // other: no
    expect(await d3).toEqual({ deleted: false });
    expect(fs.existsSync(s.dir("other"))).toBe(true);
    for (const d of demos) s.core.answerConfirm(d.id, true);
    expect((await Promise.all([d1, d2])).map((r) => r.deleted).sort()).toEqual([false, true]);
    expect(fs.existsSync(s.dir("demo"))).toBe(false);
    expect(fs.readdirSync(trash(s))).toHaveLength(1);
  });

  test("a yes for an app that was deleted and recreated meanwhile does not touch the new app", async () => {
    const s = await setupPatient();
    const oldId = await withData(s);
    const del = s.core.app_delete({ name: "demo" });
    await Bun.sleep(20);
    await s.core.deleteApp("demo");
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const newId = (await s.core.list())[0]?.id as string;
    expect(newId).not.toBe(oldId);
    s.core.answerConfirm((confirmEvent(s) as { id: number }).id, true);
    expect(await del).toEqual({ deleted: false });
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
    expect((await s.core.list())[0]?.id).toBe(newId);
  });

  test("a failed move to the Trash puts everything back: folder, data, registry, port", async () => {
    for (const failing of ["data", "app"]) {
      const root = await mkdtemp(join(tmpdir(), "magic-trashfail-"));
      cleanup.push(() => rm(root, { recursive: true, force: true }));
      const p = { appsDir: join(root, "apps"), dataDir: join(root, "data"), libDir: join(root, "lib") };
      let broken = false;
      const s = await setup({
        ...p,
        extra: {
          rename: async (from, to) => {
            if (broken && to.endsWith(`/${failing}`)) throw new Error("disk full");
            fs.renameSync(from, to);
          },
        },
      });
      const id = await withData(s);
      broken = true;
      const del = s.core.deleteApp("demo");
      await expect(del).rejects.toBeInstanceOf(ToolError);
      expect(fs.existsSync(join(s.dir("demo"), "app.json"))).toBe(true);
      expect(await Bun.file(join(p.dataDir, "apps", id, "user.db")).text()).toBe("rows");
      expect(fs.existsSync(join(root, "trash")) ? fs.readdirSync(join(root, "trash")) : []).toEqual([]);
      expect((await s.core.list()).map((a) => a.name)).toEqual(["demo"]);
      expect(Object.keys(JSON.parse(await Bun.file(join(p.dataDir, "registry.json")).text()).apps)).toEqual([
        "demo",
      ]);
      expect((await fetch(await s.url("demo"))).status).toBe(200);
      expect(s.events.some((e) => e.event === "app.deleted")).toBe(false);
    }
  });

  test("a confirmed delete trashes folder and data, drops registry, port and hub state, and tells the host", async () => {
    const s = await setup();
    const id = await withData(s);
    const rt = await s.connect("demo");
    const port = (await s.core.list())[0]?.port as number;
    rt.send({ t: "log", level: "info", text: "old", ts: 1 });
    const [r] = await Promise.all([s.core.app_delete({ name: "demo" }), answerWhenAsked(s, true)]);
    expect(r).toEqual({ deleted: true });
    const [folder] = fs.readdirSync(trash(s));
    expect(folder).toMatch(/^demo \(Magic app, deleted \d{4}-\d{2}-\d{2}\)$/);
    expect(fs.existsSync(join(trash(s), folder as string, "app", "app.json"))).toBe(true);
    expect(fs.existsSync(join(trash(s), folder as string, "app", ".git"))).toBe(true);
    expect(await Bun.file(join(trash(s), folder as string, "data", "user.db")).text()).toBe("rows");
    expect(fs.existsSync(s.dir("demo"))).toBe(false);
    expect(fs.existsSync(join(s.p.dataDir, "apps", id))).toBe(false);
    expect(JSON.parse(await Bun.file(join(s.p.dataDir, "registry.json")).text()).apps).toEqual({});
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    expect(s.events.some((e) => e.event === "window.close" && e.name === "demo")).toBe(true);
    const tail = s.events.filter((e) => e.event === "app.deleted" || e.event === "apps.changed").slice(-2);
    expect(tail[0]).toEqual({ event: "app.deleted", name: "demo", id });
    expect(tail[1]).toEqual({ event: "apps.changed", apps: [] });
    await expect(s.core.app_read({ name: "demo" })).rejects.toBeInstanceOf(ToolError);
    await expect(s.core.app_logs({ name: "demo" })).rejects.toBeInstanceOf(ToolError);
    await until(() => rt.ws.readyState === WebSocket.CLOSED);
    expect(rt.ws.readyState).toBe(WebSocket.CLOSED);
    // Nothing of the old app is left: a new app under the name is closed and has no logs.
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    expect((await s.core.list())[0]?.open).toBe(false);
    expect((await s.core.app_logs({ name: "demo" })).entries).toEqual([]);
  });

  test("deleting while a write is in flight waits for the write", async () => {
    const s = await setup();
    const rt = await open(s);
    rt.attempt = "silent";
    let release = () => {};
    rt.onTry = (id) => {
      release = () => rt.send({ t: "attempt", id, ok: true, errors: [], checks: [] });
    };
    const write = s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    await Bun.sleep(100);
    const del = s.core.deleteApp("demo");
    await Bun.sleep(100);
    expect(fs.existsSync(s.dir("demo"))).toBe(true);
    release();
    const w = await write;
    await del;
    expect(w.saved).toBe(true);
    expect(fs.existsSync(s.dir("demo"))).toBe(false);
    const [folder] = fs.readdirSync(trash(s));
    expect(fs.existsSync(join(trash(s), folder as string, "app", "a.ts"))).toBe(true);
  });

  test("recreating the name gives a new id and empty data; a second trashing of the name gets a suffix", async () => {
    const s = await setup();
    const id1 = await withData(s);
    await s.core.deleteApp("demo");
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const id2 = (await s.core.list())[0]?.id as string;
    expect(id2).not.toBe(id1);
    expect(fs.existsSync(join(s.p.dataDir, "apps", id2))).toBe(false);
    // Data a name-keyed path would hold: the new app must not see it.
    dataStores.set(join(s.p.dataDir, "apps", "demo"), { seq: 9, docs: new Map([["n/old", 1]]), log: [] });
    const a = await s.connect("demo");
    a.send({ t: "data.sync", since: 0 });
    await Bun.sleep(100);
    expect(a.received.find((m) => m.t === "data.snapshot")).toEqual({ t: "data.snapshot", seq: 0, docs: [] });
    await s.core.deleteApp("demo");
    expect(fs.readdirSync(trash(s)).sort()).toHaveLength(2);
    expect(fs.readdirSync(trash(s)).some((f) => f.endsWith(" 2"))).toBe(true);
  });

  test("an app folder removed by hand is dropped at start and its data goes to the trash", async () => {
    const s = await setup();
    const id = await withData(s);
    await s.core.stop();
    await rm(s.dir("demo"), { recursive: true });
    const s2 = await setup(s.p);
    expect(await s2.core.list()).toEqual([]);
    const [folder] = fs.readdirSync(trash(s));
    expect(await Bun.file(join(trash(s), folder as string, "data", "user.db")).text()).toBe("rows");
    expect(fs.existsSync(join(trash(s), folder as string, "app"))).toBe(false);
    expect(fs.existsSync(join(s.p.dataDir, "apps", id))).toBe(false);
  });

  test("moving across devices falls back to copy and remove", async () => {
    const s = await setup(undefined);
    await s.core.stop();
    const root = await mkdtemp(join(tmpdir(), "magic-xdev-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const p = { appsDir: join(root, "apps"), dataDir: join(root, "data"), libDir: s.p.libDir };
    const calls: string[] = [];
    const s2 = await setup({
      ...p,
      extra: {
        rename: async (from: string) => {
          calls.push(from);
          throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
        },
      },
    });
    await s2.core.app_create({ name: "demo", title: "Demo", open: false });
    await s2.core.deleteApp("demo");
    expect(calls).toHaveLength(1);
    expect(fs.existsSync(s2.dir("demo"))).toBe(false);
    const t = join(root, "trash");
    const [folder] = fs.readdirSync(t);
    expect(fs.existsSync(join(t, folder as string, "app", "app.json"))).toBe(true);
  });
});
