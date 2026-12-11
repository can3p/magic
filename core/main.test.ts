import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("bun core/main.ts prints ready first, answers apps.list and exits 0 on shutdown", async () => {
  const root = await mkdtemp(join(tmpdir(), "magic-main-"));
  const proc = Bun.spawn(["bun", `${import.meta.dir}/main.ts`], {
    env: {
      ...process.env,
      MAGIC_APPS_DIR: join(root, "apps"),
      MAGIC_DATA_DIR: join(root, "data"),
      MAGIC_LIB_DIR: join(root, "lib"),
      MAGIC_VERSION: "9.8.7",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    const lines: Record<string, unknown>[] = [];
    const reader = proc.stdout.getReader();
    let buf = "";
    const next = async (): Promise<Record<string, unknown>> => {
      while (lines.length === 0) {
        const { value, done } = await reader.read();
        if (done) throw new Error("core closed stdout");
        buf += new TextDecoder().decode(value);
        const parts = buf.split("\n");
        buf = parts.pop() ?? "";
        for (const l of parts) lines.push(JSON.parse(l));
      }
      return lines.shift() as Record<string, unknown>;
    };
    const ready = await next();
    expect(ready).toMatchObject({
      event: "ready",
      version: "9.8.7",
      socket: join(root, "data", "core.sock"),
    });
    proc.stdin.write(`${JSON.stringify({ id: 1, method: "apps.list", params: {} })}\n`);
    expect(await next()).toEqual({ id: 1, result: [] });
    proc.stdin.write(`${JSON.stringify({ id: 2, method: "nope", params: {} })}\n`);
    expect(await next()).toMatchObject({ id: 2, error: { message: expect.any(String) } });
    proc.stdin.write(
      `${JSON.stringify({ id: 4, method: "confirm.answer", params: { id: 99, ok: true } })}\n`,
    );
    expect(await next()).toEqual({ id: 4, result: null });
    for (const [id, method, params] of [
      [5, "app.pin", { name: "nope", pins: { spotlight: false } }],
      [6, "app.delete", { name: "nope" }],
    ] as const) {
      proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      expect(await next()).toMatchObject({ id, error: { message: expect.stringContaining("no app named") } });
    }
    // The grant requests are wired: lists answer, malformed decisions are errors.
    for (const [id, method, params, want] of [
      [7, "grants.list", {}, { id: 7, result: [] }],
      [8, "audit.list", {}, { id: 8, result: [] }],
      [9, "grant.answer", { id: "1", decisions: [] }, { id: 9, error: { message: expect.any(String) } }],
      [10, "grant.answer", { id: 1, decisions: [] }, { id: 10, result: null }],
      [11, "grant.set", { app: "nope", driver: "net", item: "a", state: "allowed" }, { id: 11, error: {} }],
      [12, "audit.list", { limit: -1 }, { id: 12, error: {} }],
    ] as const) {
      proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      expect(await next()).toMatchObject(want);
    }
    proc.stdin.write(`${JSON.stringify({ id: 3, method: "shutdown", params: {} })}\n`);
    expect(await next()).toEqual({ id: 3, result: null });
    expect(await proc.exited).toBe(0);
  } finally {
    proc.kill();
    await rm(root, { recursive: true, force: true });
  }
});

test("the core exits 0 when stdin closes", async () => {
  const root = await mkdtemp(join(tmpdir(), "magic-main-"));
  const proc = Bun.spawn(["bun", `${import.meta.dir}/main.ts`], {
    env: {
      ...process.env,
      MAGIC_APPS_DIR: join(root, "apps"),
      MAGIC_DATA_DIR: join(root, "data"),
      MAGIC_LIB_DIR: join(root, "lib"),
    },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
  });
  proc.stdin.end();
  expect(await proc.exited).toBe(0);
  await rm(root, { recursive: true, force: true });
});

/** A real core with a seeded app, the test playing the host (stdin/stdout) and an MCP client (the bridge socket). */
async function withCore(run: (c: Harness) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "magic-main-"));
  const appDir = join(root, "apps", "demo");
  await mkdir(appDir, { recursive: true });
  await Bun.write(join(appDir, "app.json"), JSON.stringify({ name: "demo", title: "Demo" }));
  await Bun.write(join(appDir, "main.tsx"), "export {};\n");
  const proc = Bun.spawn(["bun", `${import.meta.dir}/main.ts`], {
    env: {
      ...process.env,
      MAGIC_APPS_DIR: join(root, "apps"),
      MAGIC_DATA_DIR: join(root, "data"),
      MAGIC_LIB_DIR: join(root, "lib"),
      MAGIC_TRASH_DIR: join(root, "trash"),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const lines: Record<string, unknown>[] = [];
  const reader = proc.stdout.getReader();
  let buf = "";
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += new TextDecoder().decode(value);
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      for (const l of parts) lines.push(JSON.parse(l));
    }
  })();
  const waitLine = async (pred: (l: Record<string, unknown>) => boolean, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(5)) {
      const i = lines.findIndex(pred);
      if (i >= 0) return lines.splice(i, 1)[0] as Record<string, unknown>;
    }
    throw new Error("timed out waiting for a line from the core");
  };
  let n = 100;
  const request = (method: string, params: unknown) => {
    const id = ++n;
    proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    return waitLine((l) => l.id === id);
  };
  try {
    await waitLine((l) => l.event === "ready");
    // The MCP client: bridge hello, then JSON-RPC.
    const token = (await Bun.file(join(root, "data", "core.token")).text()).trim();
    const replies: Record<string, unknown>[] = [];
    const sock = await Bun.connect({
      unix: join(root, "data", "core.sock"),
      socket: {
        data(_s, d) {
          for (const l of new TextDecoder().decode(d).split("\n")) if (l.trim()) replies.push(JSON.parse(l));
        },
      },
    });
    sock.write(`${JSON.stringify({ magic: "bridge/1", token })}\n`);
    const rpc = async (id: number, method: string, params: unknown, wait = true) => {
      sock.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      if (!wait) return undefined;
      for (const end = Date.now() + 8000; Date.now() < end; await Bun.sleep(5)) {
        const i = replies.findIndex((r) => r.id === id);
        if (i >= 0) return replies.splice(i, 1)[0];
      }
      throw new Error(`no reply to ${method}`);
    };
    for (const end = Date.now() + 8000; replies.length === 0 && Date.now() < end; await Bun.sleep(5));
    expect(replies.shift()).toMatchObject({ ok: true });
    await rpc(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "0" },
    });
    sock.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    await run({
      request,
      waitLine,
      call: (id, name, args) => rpc(id, "tools/call", { name, arguments: args }, false),
      reply: async (id) => {
        for (const end = Date.now() + 8000; Date.now() < end; await Bun.sleep(5)) {
          const i = replies.findIndex((r) => r.id === id);
          if (i >= 0) return replies.splice(i, 1)[0] as Record<string, unknown>;
        }
        throw new Error("no tool reply");
      },
      root,
    });
    sock.end();
  } finally {
    proc.kill();
    await pump.catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}
type Harness = {
  request: (method: string, params: unknown) => Promise<Record<string, unknown>>;
  waitLine: (pred: (l: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>;
  call: (id: number, name: string, args: unknown) => Promise<unknown>;
  reply: (id: number) => Promise<Record<string, unknown>>;
  root: string;
};

test("confirm.answer: a wrong id or a non-boolean ok leaves the app; only its own id with true deletes it", async () => {
  await withCore(async (c) => {
    await c.call(10, "app_delete", { name: "demo" });
    const ask = (await c.waitLine((l) => l.event === "confirm")) as { id: number };
    const listed = async () => ((await c.request("apps.list", {})).result as unknown[]).length;
    expect(await c.request("confirm.answer", { id: ask.id + 100, ok: true })).toMatchObject({ result: null });
    expect(await c.request("confirm.answer", { id: ask.id, ok: "yes" })).toMatchObject({
      error: { message: expect.any(String) },
    });
    expect(await c.request("confirm.answer", { id: ask.id, ok: 1 })).toMatchObject({ error: {} });
    expect(await listed()).toBe(1);
    expect(existsSync(join(c.root, "apps", "demo"))).toBe(true);
    expect(await c.request("confirm.answer", { id: ask.id, ok: true })).toEqual({
      id: expect.any(Number),
      result: null,
    });
    expect(JSON.stringify(await c.reply(10))).toContain("deleted");
    expect(await listed()).toBe(0);
    expect(existsSync(join(c.root, "apps", "demo"))).toBe(false);
    expect(readdirSync(join(c.root, "trash"))).toHaveLength(1);
  });
});

test("a slow host request does not hold up the next one", async () => {
  await withCore(async (c) => {
    // app_open waits for a window that never comes, holding the app's lock; app.delete queues behind it.
    await c.call(20, "app_open", { name: "demo" });
    await c.waitLine((l) => l.event === "window.open");
    const slow = c.request("app.delete", { name: "demo" });
    let slowDone = false;
    slow.then(
      () => {
        slowDone = true;
      },
      () => {}, // the core is killed with this request still queued
    );
    const quick = await c.request("apps.list", {});
    expect((quick.result as unknown[]).length).toBe(1);
    expect(slowDone).toBe(false);
    expect(existsSync(join(c.root, "apps", "demo"))).toBe(true);
  });
}, 20000);
