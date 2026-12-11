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

type Msg = Record<string, unknown>;

/** Plays the runtime of an app window: says hello, answers reload and snapshot. */
class FakeRuntime {
  ws: WebSocket;
  received: Msg[] = [];
  /** Errors sent before `ready` after each reload. */
  errorsOnReload: string[] = [];
  opened: Promise<void>;
  constructor(port: number, origin = appOrigin(port), readyOnHello = false) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${RUNTIME_WS_PATH}`, {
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
      } else if (m.t === "snapshot") this.send({ t: "snapshot", id: m.id, text: 'heading "Hi"' });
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

async function setup(env?: { appsDir: string; dataDir: string; libDir: string }) {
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
  test("app_write with a runtime connected reloads it and returns its errors and snapshot", async () => {
    const s = await setup();
    await s.core.app_create({ name: "demo", title: "Demo", open: false });
    const rt = await s.connect("demo");
    rt.errorsOnReload = ["boom"];
    const r = await s.core.app_write({ name: "demo", files: [{ path: "a.ts", content: "export {};\n" }] });
    expect(r.saved).toBe(true);
    expect(r.open).toBe(true);
    expect(r.snapshot).toBe('heading "Hi"');
    expect(r.errors).toEqual([{ kind: "render", message: "boom" }]);
    expect(rt.received.find((m) => m.t === "reload")).toEqual({ t: "reload", rev: r.rev });
    // errors from before the reload are not repeated
    rt.errorsOnReload = [];
    expect(
      (await s.core.app_write({ name: "demo", files: [{ path: "b.ts", content: "export {};\n" }] })).errors,
    ).toEqual([]);
    // revert reloads too
    const rv = await s.core.app_revert({ name: "demo", rev: "HEAD~2" });
    expect(rv.snapshot).toBe('heading "Hi"');
    expect(rt.received.filter((m) => m.t === "reload")).toHaveLength(3);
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
