// `magic open <name>` against a fake bridge: a Unix socket speaking the bridge handshake and enough MCP.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

type Handler = (tool: string, args: Record<string, unknown>) => unknown;

/** Starts a fake bridge in a fresh data dir; `handle` answers tools/call. Returns the dir and the calls seen. */
function fakeBridge(handle: Handler, token = "tok") {
  const dir = mkdtempSync(`${tmpdir()}/magic-open-`);
  writeFileSync(`${dir}/core.token`, `${token}\n`);
  const seen: string[] = [];
  const server: Server = createServer((s) => {
    let buf = "";
    let authed = false;
    s.on("data", (d) => {
      buf += d.toString();
      for (let i = buf.indexOf("\n"); i !== -1; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const m = JSON.parse(line);
        if (!authed) {
          authed = m.token === token;
          s.write(
            `${JSON.stringify(authed ? { ok: true, version: "t" } : { ok: false, error: "bad token" })}\n`,
          );
          continue;
        }
        seen.push(m.method);
        if (m.method === "initialize") {
          s.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "magic", version: "t" } } })}\n`,
          );
        } else if (m.method === "tools/call") {
          seen.push(`${m.params.name}:${JSON.stringify(m.params.arguments)}`);
          s.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: handle(m.params.name, m.params.arguments) })}\n`,
          );
        }
      }
    });
  });
  server.listen(`${dir}/core.sock`);
  cleanups.push(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, seen };
}

async function run(dir: string, ...args: string[]) {
  const p = Bun.spawn(["bun", `${import.meta.dir}/magic.ts`, ...args], {
    env: { ...process.env, MAGIC_DATA_DIR: dir, MAGIC_LAUNCH: "true", MAGIC_LAUNCH_TIMEOUT_MS: "1000" },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [out, err, code] = [
    await new Response(p.stdout).text(),
    await new Response(p.stderr).text(),
    await p.exited,
  ];
  return { out, err, code };
}

const text = (o: unknown, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(o) }],
  isError,
});

test("magic open calls app_open with the name and exits 0", async () => {
  const b = fakeBridge(() => text({ rev: "abc", open: true, errors: [] }));
  const r = await run(b.dir, "open", "clock");
  expect(r.code).toBe(0);
  expect(r.out).toContain("opened clock");
  expect(b.seen).toContain(`app_open:${JSON.stringify({ name: "clock" })}`);
});

test("a tool error is printed and exits 1", async () => {
  const b = fakeBridge(() => ({ content: [{ type: "text", text: "no app named clock" }], isError: true }));
  const r = await run(b.dir, "open", "clock");
  expect(r.code).toBe(1);
  expect(r.err).toContain("no app named clock");
  expect(r.out).toBe("");
});

test("an app that loads with errors, or shows no window, exits 1", async () => {
  const errs = fakeBridge(() => text({ rev: "a", open: true, errors: [{ message: "boom" }] }));
  const a = await run(errs.dir, "open", "clock");
  expect(a.code).toBe(1);
  expect(a.err).toContain("boom");
  const none = fakeBridge(() => text({ rev: "a", open: false, errors: [] }));
  expect((await run(none.dir, "open", "clock")).code).toBe(1);
});

test("a refused handshake, and a missing name, exit non-zero", async () => {
  const b = fakeBridge(() => text({}), "right");
  writeFileSync(`${b.dir}/core.token`, "wrong\n");
  const r = await run(b.dir, "open", "clock");
  expect(r.code).toBe(1);
  expect(r.err).toContain("bad token");
  const usage = await run(b.dir, "open");
  expect(usage.code).toBe(2);
});
