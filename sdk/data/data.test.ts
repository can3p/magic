import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effect } from "@preact/signals";
import { Window } from "happy-dom";
import { h } from "preact";
import type { Change, DataOp, DataTransport, Json, RuntimeGlobal, StoredDoc } from "../../core/contracts.ts";
import { unavailableCaps } from "../../runtime/caps.ts";
import { build } from "../build.ts";
import { render } from "../index.tsx";
import { memoryTransport, resetHub } from "./hub.ts";
import { collection, dataset, datasetReady, query } from "./index.ts";
import { parseCsv } from "./rows.ts";
import { sqlOptions } from "./sql.ts";

const WASM = join(import.meta.dir, "..", "..", "node_modules", "sql.js", "dist", "sql-wasm-browser.wasm");
const g = globalThis as Record<string, unknown>;
const tick = () => new Promise((r) => setTimeout(r, 5));
/** Waits until `fn` stops throwing (the wasm and a fake fetch resolve on later turns). */
async function until<T>(fn: () => T): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 200; i++) {
    try {
      return fn();
    } catch (e) {
      last = e;
      await tick();
    }
  }
  throw last;
}
const ok = (v: unknown) => {
  if (!v) throw new Error("not yet");
};

// ── fakes ──

const PLACES_V1 = [
  { id: "p1", name: "Louvre", city: "Paris", rating: 5 },
  { id: "p2", name: "Colosseum", city: "Rome", rating: 4 },
  { id: "p3", name: "Eiffel Tower", city: "Paris", rating: 4 },
];
const PLACES_V2 = PLACES_V1.filter((p) => p.id !== "p2"); // p2 dropped
let places: { version: number; rows: unknown[] };
let fetched: string[];

function fakeFetch(url: string | URL | Request): Promise<Response> {
  const u = String(url);
  fetched.push(u);
  const path = u.split("?")[0];
  if (path === "/data/places/dataset.json") {
    return Promise.resolve(
      Response.json({
        name: "places",
        file: "places.json",
        format: "json",
        id: "id",
        version: places.version,
      }),
    );
  }
  if (path === "/data/places/places.json") return Promise.resolve(Response.json(places.rows));
  if (path === "/data/cities/dataset.json") {
    return Promise.resolve(
      Response.json({ name: "cities", file: "cities.csv", format: "csv", id: "code", version: 1 }),
    );
  }
  if (path === "/data/cities/cities.csv") {
    return Promise.resolve(new Response('code,name,pop\nPAR,"Paris, FR",2100000\nROM,Rome,2800000.5\n'));
  }
  return Promise.resolve(new Response("nope", { status: 404 }));
}

/** A runtime data transport that starts with `docs` and records writes. */
function fakeTransport(docs: StoredDoc[] = []): DataTransport & { writes: DataOp[][] } {
  const inner = memoryTransport();
  const writes: DataOp[][] = [];
  const t = {
    ...inner,
    writes,
    current: () => {
      const cur = inner.current();
      return { seq: cur.seq, docs: [...docs, ...cur.docs] };
    },
    write: (ops: DataOp[]) => {
      writes.push(ops);
      return inner.write(ops);
    },
  };
  return t;
}

const savedFetch = globalThis.fetch;
beforeAll(() => {
  sqlOptions({ wasmBinary: readFileSync(WASM) });
});
beforeEach(() => {
  resetHub();
  delete g.__magic;
  places = { version: 1, rows: PLACES_V1 };
  fetched = [];
  g.fetch = fakeFetch;
});
afterEach(() => {
  g.fetch = savedFetch;
  delete g.__magic;
  resetHub();
});

const installRuntime = (data: DataTransport) => {
  const disposers: (() => void)[] = [];
  const rt = {
    reportError() {},
    state: { get: () => undefined, set() {} },
    data,
    caps: unavailableCaps(),
    shadow: false,
    onDispose: (fn: () => void) => disposers.push(fn),
  } satisfies RuntimeGlobal;
  g.__magic = rt;
  return disposers;
};

type Note = { text: string; done?: boolean };

describe("collection", () => {
  test("add, get, put, update, remove; the same name is the same object", async () => {
    const notes = collection<Note>("notes");
    expect(collection("notes")).toBe(notes);
    const id = notes.add({ text: "a" });
    await tick();
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    expect(notes.all.value).toEqual([{ id, text: "a" }]);
    await notes.update(id, { done: true });
    expect(notes.get(id)).toEqual({ id, text: "a", done: true });
    await notes.put(id, { text: "b" });
    expect(notes.get(id)).toEqual({ id, text: "b" });
    await notes.remove(id);
    expect(notes.all.value).toEqual([]);
    expect(notes.get(id)).toBeUndefined();
    await expect(notes.update("nope", { text: "x" })).rejects.toThrow("no document");
  });

  test("an effect on all re-runs when documents change", async () => {
    const notes = collection<Note>("notes");
    const seen: number[] = [];
    const stop = effect(() => void seen.push(notes.all.value.length));
    await notes.put("a", { text: "x" });
    await notes.put("b", { text: "y" });
    stop();
    expect(seen).toEqual([0, 1, 2]);
  });

  test("writes go through __magic.data and its documents show up", async () => {
    const t = fakeTransport([{ collection: "notes", id: "old", doc: { text: "from the core" } }]);
    installRuntime(t);
    const notes = collection<Note>("notes");
    expect(notes.get("old")).toEqual({ id: "old", text: "from the core" });
    notes.add({ text: "new" });
    await tick();
    expect(t.writes).toHaveLength(1);
    expect(t.writes[0]?.[0]).toMatchObject({ op: "put", collection: "notes", doc: { text: "new" } });
    expect(notes.all.value.map((d) => d.text)).toEqual(["from the core", "new"]);
  });

  test("version stamps _v on write and migrate runs on read for older documents", async () => {
    const t = fakeTransport([
      { collection: "todos", id: "v0", doc: { title: "legacy" } },
      { collection: "todos", id: "v1", doc: { title: "mid", _v: 1 } },
      { collection: "todos", id: "v2", doc: { text: "current", _v: 2 } },
    ]);
    installRuntime(t);
    const froms: number[] = [];
    const todos = collection<{ text: string }>("todos", {
      version: 2,
      migrate(doc, from) {
        froms.push(from);
        const { title, ...rest } = doc;
        return { ...rest, text: `${title}!` };
      },
    });
    expect(todos.all.value).toEqual([
      { id: "v0", text: "legacy!" },
      { id: "v1", text: "mid!" },
      { id: "v2", text: "current" },
    ]);
    expect(froms.sort()).toEqual([0, 1]);
    const id = todos.add({ text: "fresh" });
    await tick();
    expect(t.writes.at(-1)?.[0]).toMatchObject({ id, doc: { text: "fresh", _v: 2 } });
    expect(todos.get(id)).toEqual({ id, text: "fresh" });
  });

  test("a name that is not a table name is refused", () => {
    expect(() => collection("My Notes")).toThrow("SQL table name");
  });
});

describe("query", () => {
  test("joins a dataset with an overlay collection and re-runs when the collection changes", async () => {
    const visited = collection<{ visited: boolean }>("visits", { of: "places" });
    await dataset("places");
    expect(datasetReady("places").value).toBe(true);
    const rows = query<{ name: string; visited: number | null }>(
      `SELECT p.name, json_extract(v.doc, '$.visited') AS visited
       FROM places p LEFT JOIN visits v ON v.id = p.id WHERE p.city = ? ORDER BY p.name`,
      ["Paris"],
    );
    await until(() => ok(rows.value.length));
    expect(rows.value).toEqual([
      { name: "Eiffel Tower", visited: null },
      { name: "Louvre", visited: null },
    ]);
    const runs: unknown[] = [];
    const stop = effect(() => void runs.push(rows.value.map((r) => r.visited)));
    await visited.put("p1", { visited: true });
    stop();
    expect(runs.at(-1)).toEqual([null, 1]);
    expect(runs.length).toBeGreaterThan(1);
    expect(rows.value[1]).toEqual({ name: "Louvre", visited: 1 });
  });

  test("a collection table is (id, doc) and holds the migrated document", async () => {
    const t = fakeTransport([{ collection: "todos", id: "a", doc: { title: "old" } }]);
    installRuntime(t);
    collection("todos", {
      version: 1,
      migrate: (d) => ({ text: d.title }),
    });
    const rows = query<{ id: string; text: string }>(
      "select id, json_extract(doc, '$.text') as text from todos",
    );
    await until(() => ok(rows.value.length));
    const found = rows.value;
    expect(found).toEqual([{ id: "a", text: "old" }]);
  });

  test("numbers in CSV datasets are numeric columns; quoted commas survive", async () => {
    await dataset("cities");
    const rows = query<{ name: string; pop: number }>("select name, pop from cities order by pop desc");
    await until(() => ok(rows.value.length));
    expect(rows.value).toEqual([
      { name: "Rome", pop: 2800000.5 },
      { name: "Paris, FR", pop: 2100000 },
    ]);
    expect(parseCsv('a,b\n"x ""q"" \n y",2\r\n')).toEqual([
      ["a", "b"],
      ['x "q" \n y', "2"],
    ]);
  });

  test("rejects anything but a single SELECT or WITH statement", async () => {
    for (const bad of [
      "DELETE FROM places",
      "insert into notes values ('a', '{}')",
      "DROP TABLE places",
      "PRAGMA query_only = OFF",
      "ATTACH DATABASE 'x' AS y",
      "select 1; delete from places",
      "-- sneaky\nupdate places set name = 'x'",
      "",
    ]) {
      expect(() => query(bad)).toThrow();
    }
    // Quoted text and comments are not statements.
    expect(() => query("select ';' as semi, 'delete' as word -- trailing; comment\n;")).not.toThrow();
  });

  test("a WITH statement that writes fails inside SQLite (query_only), leaving the data alone", async () => {
    const notes = collection<Note>("notes");
    await notes.put("a", { text: "x" });
    const bad = query("WITH n AS (SELECT 1) DELETE FROM notes");
    await until(() => {
      try {
        bad.value;
      } catch {
        return;
      }
      throw new Error("not yet");
    });
    expect(notes.all.value).toHaveLength(1);
    const rows = query<{ n: number }>("select count(*) as n from notes");
    await until(() => ok(rows.value.length));
    expect(rows.value[0]?.n).toBe(1);
  });

  test("the same statement and parameters give the same signal", () => {
    expect(query("select 1 as x", [])).toBe(query("select 1 as x", []));
    expect(query("select 1 as x", [])).not.toBe(query("select 1 as x", [1]));
  });
});

describe("dataset overlays", () => {
  test("orphans lists the ids a new dataset version drops, and queries see the new rows", async () => {
    const marks = collection<{ star: boolean }>("marks", { of: "places" });
    await dataset("places");
    await marks.put("p1", { star: true });
    await marks.put("p2", { star: true });
    expect(marks.orphans.value).toEqual([]);

    places = { version: 2, rows: PLACES_V2 };
    await dataset("places");
    expect(marks.orphans.value).toEqual(["p2"]);
    const rows = query<{ n: number }>("select count(*) as n from places");
    await until(() => ok(rows.value.length));
    expect(rows.value[0]?.n).toBe(2);
    // Overlay documents are kept, not deleted, so a restored row would reattach.
    expect(marks.all.value.map((m) => m.id)).toEqual(["p1", "p2"]);
  });

  test("re-declaring a collection after a swap reloads its dataset and takes new options", async () => {
    const marks = collection<{ star: boolean }>("marks", { of: "places" });
    await until(() => ok(marks.orphans.value !== undefined && datasetReady("places").value));
    await marks.put("p2", { star: true });
    expect(marks.orphans.value).toEqual([]);

    // A swap re-runs the app's modules: the data changed, and the new code has a new migrate.
    places = { version: 2, rows: PLACES_V2 };
    const again = collection<{ star: boolean }>("marks", {
      of: "places",
      version: 1,
      migrate: (d) => ({ ...d, star: "m" }),
    });
    expect(again).toBe(marks);
    await until(() => ok(marks.orphans.value.length));
    expect(marks.orphans.value).toEqual(["p2"]);
    const rows = query<{ n: number }>("select count(*) as n from places");
    await until(() => ok(rows.value.length));
    expect(rows.value[0]?.n).toBe(2);
    expect(marks.get("p2") as unknown).toEqual({ id: "p2", star: "m" });
  });

  test("calling dataset again with the same version does not reload the file", async () => {
    await dataset("places");
    await dataset("places");
    expect(fetched.filter((u) => u.startsWith("/data/places/places.json"))).toHaveLength(1);
    expect(fetched.filter((u) => u.startsWith("/data/places/dataset.json"))).toHaveLength(2);
  });

  test("a dataset and a collection cannot share a name", async () => {
    collection("notes");
    expect(() => dataset("notes")).toThrow("is a collection");
    await dataset("places");
    expect(() => collection("places")).toThrow("is a dataset");
  });
});

describe("render", () => {
  const GLOBALS = ["window", "document", "Node", "Element", "HTMLElement", "Text", "Event"];
  const saved = new Map<string, unknown>();
  let win: Window;
  beforeAll(() => {
    for (const k of GLOBALS) saved.set(k, g[k]);
    win = new Window({ url: "http://127.0.0.1:41000/" });
    Object.assign(g, {
      window: win,
      document: win.document,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      Text: win.Text,
      Event: win.Event,
    });
  });
  afterAll(() => {
    for (const k of GLOBALS) g[k] = saved.get(k);
  });

  test("mounts, registers an unmount, and mounts again after a dispose", () => {
    const disposers = installRuntime(fakeTransport());
    const A = () => h("p", {}, "one");
    const B = () => h("p", {}, "two");
    render(A);
    expect(document.body.textContent).toContain("one");
    expect(disposers).toHaveLength(1);
    disposers[0]?.();
    expect(document.body.textContent).not.toContain("one");
    render(B);
    expect(document.body.textContent).toContain("two");
    expect(document.body.textContent).not.toContain("one");
    expect(disposers).toHaveLength(2);
  });
});

describe("build", () => {
  let out: string;
  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "magic-sdk-data-"));
    await build(out);
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  test("emits sql.js and its wasm next to the SDK, without node module requires", () => {
    expect(existsSync(join(out, "sql-wasm-browser.wasm"))).toBe(true);
    const chunk = readdirSync(out)
      .filter((f) => f.startsWith("chunk-"))
      .map((f) => readFileSync(join(out, f), "utf8"))
      .find((s) => s.includes("sqlite3_open") || s.includes("SQLite format"));
    expect(chunk).toBeDefined();
    expect(chunk).not.toMatch(/require\(["'](fs|path|crypto)["']\)/);
  });
});

void ({} as Change);
void ({} as Json);
