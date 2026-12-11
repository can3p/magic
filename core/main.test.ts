import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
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
