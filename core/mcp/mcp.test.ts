import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type CoreOps, MCP_SERVER, type Paths, TOOLS, ToolError } from "../contracts.ts";
import { startBridge } from "./index.ts";

const CLI = join(import.meta.dir, "../../cli/magic.ts");
let dir: string;
let p: Paths;
const open: { close(): Promise<void> }[] = [];

const load = {
  rev: "abc123",
  open: true,
  errors: [],
  snapshot: 'button "Go"',
  saved: true,
  verified: true,
  checks: [],
};
function fakeOps(): CoreOps & { calls: unknown[] } {
  const calls: unknown[] = [];
  const unused = async () => {
    throw new Error("unused");
  };
  return {
    calls,
    app_list: async () => ({ apps: [{ name: "pomo", title: "Pomodoro", open: true, rev: "abc123" }] }),
    app_create: async (i) => {
      calls.push(i);
      if (i.name === "taken") throw new ToolError("app exists: taken");
      if (i.name === "boom") throw new Error("kaput");
      return load;
    },
    app_read: unused,
    app_write: async (i) => {
      calls.push(i);
      return {
        ...load,
        saved: true,
        errors: [{ kind: "render", path: "main.tsx", line: 3, column: 4, message: "bad" }],
      };
    },
    app_snapshot: unused,
    app_logs: unused,
    app_open: unused,
    app_revert: unused,
    app_history: unused,
    app_eval: unused,
    app_delete: unused,
    grant_request: async (i) => {
      calls.push(i);
      return {
        asked: true,
        items: [
          {
            driver: "net",
            item: "api.example.com",
            text: "Reach api.example.com",
            sensitive: false,
            state: "allowed",
          },
          {
            driver: "notifications",
            item: "notifications",
            text: "Notify",
            sensitive: false,
            state: "pending",
          },
        ],
      };
    },
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "magic-mcp-"));
  p = {
    appsDir: join(dir, "apps"),
    dataDir: join(dir, "data"),
    registry: join(dir, "data/registry.json"),
    socket: join(dir, "data/core.sock"),
    token: join(dir, "data/core.token"),
    grants: join(dir, "data/grants.db"),
    libDir: join(dir, "lib"),
    trashDir: join(dir, "trash"),
  };
});
afterEach(async () => {
  for (const b of open.splice(0)) await b.close();
  rmSync(dir, { recursive: true, force: true });
});

const start = async (ops: CoreOps = fakeOps()) => {
  const b = await startBridge({ ops, paths: p, version: "9.9.9" });
  open.push(b);
  return b;
};

async function client(env: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: "bun",
    args: [CLI, "mcp"],
    env: { ...(process.env as Record<string, string>), MAGIC_DATA_DIR: p.dataDir, ...env },
    stderr: "pipe",
  });
  const c = new Client({ name: "test", version: "1" });
  await c.connect(transport);
  return c;
}

const hello = (line: string) =>
  new Promise<string>((resolve) => {
    const s = connect(p.socket);
    let got = "";
    s.on("connect", () => s.write(line));
    s.on("data", (d) => {
      got += d;
      if (got.includes("\n") && JSON.parse(got.split("\n")[0] as string).ok) s.destroy();
    });
    s.on("close", () => resolve(got));
  });

describe("bridge", () => {
  test("tools/list is exactly TOOLS, a call reaches the op and is rendered", async () => {
    const ops = fakeOps();
    await start(ops);
    const c = await client();
    try {
      expect(c.getInstructions()).toBe(MCP_SERVER.instructions);
      const { tools } = await c.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOLS).sort());
      for (const t of tools) {
        const want = TOOLS[t.name as keyof typeof TOOLS];
        expect(t.description).toBe(want.description);
        expect(t.inputSchema).toEqual(want.inputSchema as typeof t.inputSchema);
      }
      const r = await c.callTool({ name: "app_create", arguments: { name: "pomo", title: "Pomodoro" } });
      expect(ops.calls).toEqual([{ name: "pomo", title: "Pomodoro" }]);
      expect(r.isError).toBeFalsy();
      expect(r.structuredContent).toEqual(load);
      expect((r.content as { text: string }[])[0]?.text).toBe(
        `saved and swapped in\nrev abc123 · open\nsnapshot:\nbutton "Go"`,
      );
      const l = await c.callTool({ name: "app_list", arguments: {} });
      expect((l.content as { text: string }[])[0]?.text).toBe("pomo — Pomodoro (open, abc123)");
      const w = await c.callTool({ name: "app_write", arguments: { name: "pomo" } });
      expect((w.content as { text: string }[])[0]?.text).toContain("errors:\n- [render] main.tsx:3:4 bad");
    } finally {
      await c.close();
    }
  });

  test("grant_request and a change's pending grants render one line per item", async () => {
    const ops = fakeOps();
    ops.app_revert = async () => ({
      ...load,
      grants: {
        pending: [{ driver: "net", item: "a.test", text: "Reach a.test", sensitive: false }],
        denied: [{ driver: "net", item: "b.test", text: "Reach b.test", sensitive: false }],
      },
    });
    await start(ops);
    const c = await client();
    try {
      const g = await c.callTool({ name: "grant_request", arguments: { name: "pomo" } });
      expect((g.content as { text: string }[])[0]?.text).toBe(
        "asked the user; their answer:\n- allowed: Reach api.example.com (net api.example.com)\n- pending: Notify (notifications notifications)",
      );
      const r = await c.callTool({ name: "app_revert", arguments: { name: "pomo", rev: "HEAD~1" } });
      const text = (r.content as { text: string }[])[0]?.text ?? "";
      expect(text).toContain("pending (the user must allow them; call grant_request): Reach a.test");
      expect(text).toContain("denied by the user: Reach b.test");
    } finally {
      await c.close();
    }
  });

  test("ToolError, internal errors and invalid input come back as isError", async () => {
    const ops = fakeOps();
    await start(ops);
    const c = await client();
    try {
      const text = (r: unknown) =>
        ((r as { content: { text: string }[] }).content[0] as { text: string }).text;
      const a = await c.callTool({ name: "app_create", arguments: { name: "taken", title: "t" } });
      expect(a.isError).toBe(true);
      expect(text(a)).toBe("app exists: taken");
      const b = await c.callTool({ name: "app_create", arguments: { name: "boom", title: "t" } });
      expect(b.isError).toBe(true);
      expect(text(b)).toBe("internal error: kaput");
      const bad = await c.callTool({ name: "app_create", arguments: { name: 5 } });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toContain("invalid input");
      expect(ops.calls.length).toBe(2);
    } finally {
      await c.close();
    }
  });

  test("a wrong token or bad magic gets ok false and no MCP", async () => {
    await start();
    const token = readFileSync(p.token, "utf8");
    const wrong = await hello(`${JSON.stringify({ magic: "bridge/1", token: "nope" })}\n`);
    expect(JSON.parse(wrong)).toMatchObject({ ok: false });
    const badMagic = await hello(`${JSON.stringify({ magic: "x", token })}\n`);
    expect(JSON.parse(badMagic)).toMatchObject({ ok: false });
    const good = await hello(`${JSON.stringify({ magic: "bridge/1", token })}\n`);
    expect(JSON.parse(good.split("\n")[0] as string)).toEqual({ ok: true, version: "9.9.9" });
  });

  test("token is 0600 hex and reused; socket is 0600", async () => {
    const b = await start();
    const t1 = readFileSync(p.token, "utf8");
    expect(t1).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(p.token).mode & 0o777).toBe(0o600);
    expect(statSync(p.socket).mode & 0o777).toBe(0o600);
    await b.close();
    open.length = 0;
    await start();
    expect(readFileSync(p.token, "utf8")).toBe(t1);
  });

  test("a stale socket file is replaced and close removes the socket", async () => {
    await startBridge({ ops: fakeOps(), paths: p, version: "1" }).then(async (b) => b.close());
    writeFileSync(p.socket, "stale");
    const b = await start();
    await b.close();
    open.length = 0;
    expect(Bun.file(p.socket).size).toBe(0);
    expect(await Bun.file(p.socket).exists()).toBe(false);
  });

  test("magic://sdk returns the lib dir's REFERENCE.md", async () => {
    await start();
    require("node:fs").mkdirSync(p.libDir, { recursive: true });
    writeFileSync(join(p.libDir, "REFERENCE.md"), "# Reference\nhello");
    const c = await client();
    try {
      const { resources } = await c.listResources();
      expect(resources.map((r) => r.uri)).toEqual([MCP_SERVER.resourceSdk]);
      const r = await c.readResource({ uri: MCP_SERVER.resourceSdk });
      expect(r.contents[0]).toMatchObject({ mimeType: "text/markdown", text: "# Reference\nhello" });
    } finally {
      await c.close();
    }
  });
});

describe("magic mcp launch", () => {
  test("with the socket down it runs MAGIC_LAUNCH, then the client succeeds", async () => {
    const starter = join(dir, "starter.ts");
    writeFileSync(
      starter,
      `import { startBridge } from ${JSON.stringify(join(import.meta.dir, "index.ts"))};
const ok = async () => ({ apps: [] });
await startBridge({ ops: { app_list: ok } as never, paths: ${JSON.stringify(p)}, version: "1" });
setTimeout(() => process.exit(0), 15000);
`,
    );
    const c = await client({ MAGIC_LAUNCH: `bun ${starter}`, MAGIC_LAUNCH_TIMEOUT_MS: "10000" });
    try {
      const r = await c.callTool({ name: "app_list", arguments: {} });
      expect(r.structuredContent).toEqual({ apps: [] });
    } finally {
      await c.close();
    }
  }, 20000);

  test("with no launch success it exits 1 within the timeout", async () => {
    const t0 = Date.now();
    const proc = Bun.spawn(["bun", CLI, "mcp"], {
      env: {
        ...process.env,
        MAGIC_DATA_DIR: p.dataDir,
        MAGIC_LAUNCH: "true",
        MAGIC_LAUNCH_TIMEOUT_MS: "600",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(1);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await new Response(proc.stdout).text()).toBe("");
    expect((await new Response(proc.stderr).text()).trim().split("\n").length).toBe(1);
  });

  test("an unknown command prints usage and exits 2", async () => {
    const proc = Bun.spawn(["bun", CLI, "nope"], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain("usage");
  });
});
