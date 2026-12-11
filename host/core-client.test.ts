import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreEvent, Frame } from "../core/contracts.ts";
import { CoreClient, type CoreClientOptions } from "./core-client.ts";

const fake = join(import.meta.dir, "fake-core.fixture.ts");
const frame: Frame = { x: 0, y: 0, width: 1, height: 1 };
const dirs: string[] = [];
const clients: CoreClient[] = [];

function make(extra: Partial<CoreClientOptions> = {}, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "magic-host-"));
  dirs.push(dir);
  const events: CoreEvent[] = [];
  const starts = join(dir, "starts");
  const c = new CoreClient({
    command: process.execPath,
    args: [fake],
    env: { ...process.env, FAKE_STARTS: starts, ...env },
    onEvent: (e) => events.push(e),
    requestTimeoutMs: 300,
    shutdownTimeoutMs: 300,
    ...extra,
  });
  clients.push(c);
  const startCount = () => {
    try {
      return readFileSync(starts, "utf8").trim().split("\n").length;
    } catch {
      return 0;
    }
  };
  return { c, events, startCount };
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.shutdown()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("CoreClient", () => {
  test("start resolves with the ready event, which is also dispatched", async () => {
    const { c, events } = make();
    const ready = await c.start();
    expect(ready.version).toBe("fake");
    expect(events[0]).toMatchObject({ event: "ready", socket: "/tmp/fake.sock" });
  });

  test("matches a response to its request, and an error response rejects", async () => {
    const { c } = make();
    await c.start();
    expect(await c.request("apps.list", {})).toEqual([]);
    await expect(c.request("window.frame", { name: "fail", frame })).rejects.toThrow("nope");
  });

  test("parses a response split across writes", async () => {
    const { c } = make();
    await c.start();
    expect(await c.request("window.frame", { name: "split", frame })).toBeNull();
  });

  test("parses events and a response joined in one write, in order", async () => {
    const { c, events } = make();
    await c.start();
    expect(await c.request("window.frame", { name: "joined", frame })).toBeNull();
    await Bun.sleep(30);
    const closes = events.filter((e) => e.event === "window.close").map((e) => (e as { name: string }).name);
    expect(closes).toEqual(["x", "y"]);
  });

  test("a request the core never answers times out", async () => {
    const { c } = make();
    await c.start();
    await expect(c.request("window.frame", { name: "silent", frame })).rejects.toThrow("timed out");
    // and the client still works
    expect(await c.request("apps.list", {})).toEqual([]);
  });

  test("restarts a crashed core once: pending request fails, onRestart fires, requests work again", async () => {
    let restarted = 0;
    let fatal = "";
    const { c, startCount } = make({ onRestart: () => restarted++, onFatal: (r) => (fatal = r) });
    await c.start();
    await expect(c.request("window.frame", { name: "crash", frame })).rejects.toThrow("exited");
    for (let i = 0; i < 100 && restarted === 0; i++) await Bun.sleep(20);
    expect(restarted).toBe(1);
    expect(startCount()).toBe(2);
    expect(await c.request("apps.list", {})).toEqual([]);

    // a second crash is not restarted
    await expect(c.request("window.frame", { name: "crash", frame })).rejects.toThrow("exited");
    for (let i = 0; i < 100 && fatal === ""; i++) await Bun.sleep(20);
    expect(fatal).toContain("exited");
    expect(startCount()).toBe(2);
    expect(restarted).toBe(1);
  });

  test("shutdown asks the core to exit and does not restart it", async () => {
    let fatal = "";
    const { c, startCount } = make({ onFatal: (r) => (fatal = r) });
    await c.start();
    const t = Date.now();
    await c.shutdown();
    expect(Date.now() - t).toBeLessThan(250); // exited on request, not killed after the 300 ms timeout
    await Bun.sleep(100);
    expect(startCount()).toBe(1);
    expect(fatal).toBe("");
    await expect(c.request("apps.list", {})).rejects.toThrow("not running");
  });

  test("shutdown kills a core that ignores the request", async () => {
    const { c } = make({}, { FAKE_IGNORE_SHUTDOWN: "1" });
    await c.start();
    const t = Date.now();
    await c.shutdown();
    expect(Date.now() - t).toBeGreaterThanOrEqual(250);
  });

  test("a core that exits before ready is fatal, not restarted", async () => {
    let fatal = "";
    const { c, startCount } = make({ args: ["-e", "process.exit(3)"], onFatal: (r) => (fatal = r) });
    await expect(c.start()).rejects.toThrow("before it was ready");
    await Bun.sleep(50);
    expect(fatal).toContain("exited");
    expect(startCount()).toBe(0);
  });
});
