import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CapError,
  type CapTransport,
  type GrantStatus,
  type Json,
  type RuntimeGlobal,
} from "../../core/contracts.ts";
import { memoryTransport, resetHub } from "./hub.ts";
import { collection, query } from "./index.ts";
import { linkedErrors } from "./linked.ts";
import { sqlOptions } from "./sql.ts";

const ROOT = join(import.meta.dir, "..", "..");
const g = globalThis as Record<string, unknown>;
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until<T>(fn: () => T): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 400; i++) {
    try {
      return fn();
    } catch (e) {
      last = e;
      await tick();
    }
  }
  throw last;
}
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString("base64");

/** A fake core: serves `files` by path, records watch subscriptions, can push events and status changes. */
function fakeCaps(initial: Record<string, Uint8Array | string>) {
  const fs = new Map(Object.entries(initial));
  const denied = new Set<string>();
  const reads: string[] = [];
  const subs: { path: string; onEvent: (d: Json) => void; closed: boolean }[] = [];
  const statusFns = new Set<(g: GrantStatus[]) => void>();
  const t: CapTransport = {
    async call(driver, method, args) {
      const { path } = args as { path: string };
      if (driver !== "files" || method !== "read") throw new CapError("invalid", "unexpected call");
      reads.push(path);
      if (denied.has(path)) throw new CapError("not-granted", `files: ${path} is not granted`);
      const v = fs.get(path);
      if (v === undefined) throw new CapError("failed", `files: ${path}: no such file`);
      return { base64: b64(v) };
    },
    subscribe(_d, _m, args, onEvent) {
      const sub = { path: (args as { path: string }).path, onEvent, closed: false };
      subs.push(sub);
      return {
        ready: denied.has(sub.path)
          ? Promise.reject(new CapError("not-granted", "not granted"))
          : Promise.resolve({} as Json),
        close: () => {
          sub.closed = true;
        },
      };
    },
    status: () => [],
    onStatus(fn) {
      statusFns.add(fn);
      return () => void statusFns.delete(fn);
    },
  };
  return {
    t,
    fs,
    denied,
    reads,
    subs,
    changed: () => {
      for (const fn of [...statusFns]) fn([]);
    },
    touch(path: string, content: Uint8Array | string) {
      fs.set(path, content);
      for (const s of subs) if (s.path === path && !s.closed) s.onEvent({ path, kind: "change" });
    },
  };
}

type Entry = { path: string; as: string; watch?: boolean };
function install(caps: CapTransport, files: Entry[]) {
  g.fetch = (url: string | URL | Request) =>
    Promise.resolve(
      String(url).split("?")[0] === "/app.json"
        ? Response.json({ name: "x", title: "X", capabilities: { files } })
        : new Response("nope", { status: 404 }),
    );
  g.__magic = {
    reportError() {},
    state: { get: () => undefined, set() {} },
    data: memoryTransport(),
    caps,
    shadow: false,
    onDispose() {},
  } satisfies RuntimeGlobal;
}

const savedFetch = globalThis.fetch;
const savedWarn = console.warn;
let warnings: string[];
beforeAll(() => {
  sqlOptions({
    wasmBinary: readFileSync(join(ROOT, "node_modules", "sql.js", "dist", "sql-wasm-browser.wasm")),
  });
});
beforeEach(() => {
  resetHub();
  warnings = [];
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
});
afterEach(() => {
  g.fetch = savedFetch;
  console.warn = savedWarn;
  delete g.__magic;
  resetHub();
});

const parquet = (v: 1 | 2) =>
  new Uint8Array(readFileSync(join(ROOT, "fixtures", "datasets", "results", `v${v}`, "results.parquet")));

async function sqliteFile(): Promise<Uint8Array> {
  const SQL = await (await import("./sql.ts")).loadSql();
  const db = new SQL.Database();
  db.run(
    "CREATE TABLE cities (code TEXT, pop INTEGER); INSERT INTO cities VALUES ('PAR', 2100), ('ROM', 2800)",
  );
  const out = db.export();
  db.close();
  return out;
}

describe("linked sources", () => {
  test("a CSV file is a table in query()", async () => {
    const c = fakeCaps({ "~/w/t.csv": "code,pop\nPAR,2100\nROM,2800.5\n" });
    install(c.t, [{ path: "~/w/t.csv", as: "towns" }]);
    const rows = query<{ code: string; pop: number }>("SELECT code, pop FROM towns ORDER BY pop");
    await until(() =>
      expect(rows.value).toEqual([
        { code: "PAR", pop: 2100 },
        { code: "ROM", pop: 2800.5 },
      ]),
    );
    expect(c.reads).toEqual(["~/w/t.csv"]);
  });

  test("a JSON file is a table", async () => {
    const c = fakeCaps({
      "/d/t.json": JSON.stringify([
        { a: 1, b: "x" },
        { a: 2, b: "y" },
      ]),
    });
    install(c.t, [{ path: "/d/t.json", as: "tj" }]);
    const rows = query("SELECT a, b FROM tj ORDER BY a");
    await until(() =>
      expect(rows.value).toEqual([
        { a: 1, b: "x" },
        { a: 2, b: "y" },
      ]),
    );
  });

  test("a SQLite file is a table (its only table, whatever its name)", async () => {
    const c = fakeCaps({ "/d/t.sqlite": await sqliteFile() });
    install(c.t, [{ path: "/d/t.sqlite", as: "ts" }]);
    const rows = query("SELECT code, pop FROM ts ORDER BY pop");
    await until(() =>
      expect(rows.value).toEqual([
        { code: "PAR", pop: 2100 },
        { code: "ROM", pop: 2800 },
      ]),
    );
  });

  test("a Parquet file is a table with its columns and types", async () => {
    const c = fakeCaps({ "~/work/results.parquet": parquet(1) });
    install(c.t, [{ path: "~/work/results.parquet", as: "results" }]);
    const rows = query<{ n: number; best: number }>("SELECT count(*) AS n, max(score) AS best FROM results");
    await until(() => expect(rows.value[0]?.n).toBe(1000));
    expect(rows.value[0]?.best).toBeGreaterThan(0.9);
    const one = query<{ run_id: string; latency_ms: number }>(
      "SELECT run_id, latency_ms FROM results ORDER BY run_id LIMIT 1",
    );
    await until(() => expect(one.value[0]?.run_id).toBe("run-0001"));
    expect(typeof one.value[0]?.latency_ms).toBe("number");
  });

  test("a linked table joins with a collection", async () => {
    const c = fakeCaps({ "/d/t.csv": "code,name\nPAR,Paris\nROM,Rome\n" });
    install(c.t, [{ path: "/d/t.csv", as: "towns" }]);
    const visits = collection<{ code: string }>("visits");
    await visits.put("v1", { code: "ROM" });
    const rows = query<{ name: string }>(
      "SELECT t.name AS name FROM visits v JOIN towns t ON t.code = json_extract(v.doc, '$.code')",
    );
    await until(() => expect(rows.value).toEqual([{ name: "Rome" }]));
    await visits.put("v2", { code: "PAR" });
    await until(() => expect(rows.value.map((r) => r.name).sort()).toEqual(["Paris", "Rome"]));
  });

  test("a watch event reloads the table and the query re-runs (Parquet v1 to v2)", async () => {
    const path = "~/work/results.parquet";
    const c = fakeCaps({ [path]: parquet(1) });
    install(c.t, [{ path, as: "results", watch: true }]);
    const rows = query<{ s: number }>("SELECT round(sum(score), 4) AS s FROM results");
    const seen: number[] = [];
    await until(() => {
      if (!rows.value[0]) throw new Error("not yet");
      seen.push(rows.value[0].s);
    });
    expect(c.subs.map((s) => s.path)).toEqual([path]);
    const before = rows.value[0]?.s;
    c.touch(path, parquet(2));
    await until(() => expect(rows.value[0]?.s).not.toBe(before));
    expect(c.reads).toHaveLength(2);
  });

  test("without watch nothing is subscribed", async () => {
    const c = fakeCaps({ "/d/t.csv": "a\n1\n" });
    install(c.t, [{ path: "/d/t.csv", as: "once" }]);
    const rows = query("SELECT a FROM once");
    await until(() => expect(rows.value).toEqual([{ a: 1 }]));
    expect(c.subs).toHaveLength(0);
  });

  test("an ungranted file gives an error row naming the source, a warning, and no crash; granting later loads it", async () => {
    const c = fakeCaps({ "/d/t.csv": "a\n7\n" });
    c.denied.add("/d/t.csv");
    install(c.t, [{ path: "/d/t.csv", as: "secret", watch: true }]);
    const rows = query<{ error?: string; a?: number }>("SELECT a FROM secret");
    await until(() => expect(rows.value[0]?.error).toContain("secret"));
    expect(rows.value[0]?.error).toContain("not granted");
    expect(linkedErrors.value.secret).toContain("not granted");
    expect(warnings.some((w) => w.includes("secret"))).toBe(true);
    c.denied.delete("/d/t.csv");
    c.changed();
    await until(() => expect(rows.value).toEqual([{ a: 7 }]));
    expect(linkedErrors.value).toEqual({});
    expect(c.subs.some((s) => s.path === "/d/t.csv")).toBe(true);
  });

  test("a file that does not parse leaves an error row, not a crash", async () => {
    const c = fakeCaps({ "/d/t.json": '{"not":"an array"}', "/d/t.txt": "hi" });
    install(c.t, [
      { path: "/d/t.json", as: "bad" },
      { path: "/d/t.txt", as: "odd" },
    ]);
    const bad = query<{ error: string }>("SELECT * FROM bad");
    const odd = query<{ error: string }>("SELECT * FROM odd");
    await until(() => expect(bad.value[0]?.error).toContain("bad"));
    await until(() => expect(odd.value[0]?.error).toContain("CSV, JSON, SQLite or Parquet"));
  });

  test("a deleted watched file becomes an error row; its return loads again", async () => {
    const c = fakeCaps({ "/d/t.csv": "a\n1\n" });
    install(c.t, [{ path: "/d/t.csv", as: "live", watch: true }]);
    const rows = query<{ a?: number; error?: string }>("SELECT a FROM live");
    await until(() => expect(rows.value).toEqual([{ a: 1 }]));
    c.fs.delete("/d/t.csv");
    c.subs[0]?.onEvent({ path: "/d/t.csv", kind: "delete" });
    await until(() => expect(rows.value[0]?.error).toContain("live"));
    c.touch("/d/t.csv", "a\n2\n");
    await until(() => expect(rows.value).toEqual([{ a: 2 }]));
  });
});
