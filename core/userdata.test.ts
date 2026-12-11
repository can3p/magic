import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DataOp, DOC_ID_MAX, DOC_MAX_BYTES } from "./contracts.ts";
import { DataError, openUserData, type UserData } from "./userdata.ts";

const dirs: string[] = [];
const open: UserData[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "magic-ud-"));
  dirs.push(d);
  return d;
};
const put = (collection: string, id: string, doc: unknown = { v: 1 }): DataOp =>
  ({ op: "put", collection, id, doc }) as DataOp;

afterEach(() => {
  for (const h of open.splice(0)) {
    try {
      h.close();
    } catch {}
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fresh = (dir = tmp()) => {
  const h = openUserData(dir);
  open.push(h);
  return { h, dir };
};

describe("userdata", () => {
  test("creates a missing dir and starts at seq 0 with an empty snapshot", () => {
    const { h } = fresh(join(tmp(), "a", "b"));
    expect(h.seq()).toBe(0);
    expect(h.since(0)).toEqual({ seq: 0, reset: true, docs: [] });
  });

  test("writes assign increasing seqs and stable ids survive a restart", () => {
    const { h, dir } = fresh();
    const r = h.write([put("tasks", "t1", { a: 1 }), put("tasks", "t2", { a: 2 })]);
    expect(r.changes.map((c) => c.seq)).toEqual([1, 2]);
    expect(r.seq).toBe(2);
    h.close();
    const h2 = openUserData(dir);
    open.push(h2);
    expect(h2.seq()).toBe(2);
    const snap = h2.since(0);
    expect("reset" in snap && snap.docs).toEqual([
      { collection: "tasks", id: "t1", doc: { a: 1 } },
      { collection: "tasks", id: "t2", doc: { a: 2 } },
    ]);
    expect(h2.write([put("tasks", "t3")]).changes[0]?.seq).toBe(3);
  });

  test("seq is never reused after a delete", () => {
    const { h } = fresh();
    h.write([put("c", "x")]);
    h.write([{ op: "delete", collection: "c", id: "x" }]);
    expect(h.seq()).toBe(2);
    expect(h.write([put("c", "y")]).changes[0]?.seq).toBe(3);
  });

  test("the feed replays in order from any since without rewriting seqs", () => {
    const { h } = fresh();
    h.write([put("c", "a", 1), put("c", "b", 2)]);
    h.write([put("c", "a", 3), { op: "delete", collection: "c", id: "b" }]);
    const all = h.since(1);
    expect("changes" in all).toBe(true);
    for (let s = 1; s <= 3; s++) {
      const r = h.since(s);
      if (!("changes" in r)) throw new Error("expected feed");
      expect(r.changes.map((c) => c.seq)).toEqual(Array.from({ length: 4 - s }, (_, i) => s + 1 + i));
      expect(r.seq).toBe(4);
    }
    const r1 = h.since(1);
    if (!("changes" in r1)) throw new Error("expected feed");
    expect(r1.changes.map((c) => [c.seq, c.op])).toEqual([
      [2, "put"],
      [3, "put"],
      [4, "delete"],
    ]);
    expect(h.since(4)).toEqual({ seq: 4, changes: [] });
  });

  test("since 0, a future seq or a bad value gets a full snapshot", () => {
    const { h } = fresh();
    h.write([put("c", "a", "x")]);
    for (const s of [0, 2, 99, -1, 1.5, Number.NaN]) {
      const r = h.since(s);
      expect("reset" in r && r.docs).toEqual([{ collection: "c", id: "a", doc: "x" }]);
      expect(r.seq).toBe(1);
    }
  });

  test("two handles on one dir see each other's writes", () => {
    const { h: a, dir } = fresh();
    const b = openUserData(dir);
    open.push(b);
    a.write([put("c", "from-a")]);
    b.write([put("c", "from-b")]);
    for (const h of [a, b]) {
      const r = h.since(0);
      expect("reset" in r && r.docs.map((d) => d.id)).toEqual(["from-a", "from-b"]);
      expect(h.seq()).toBe(2);
    }
    const r = a.since(1);
    expect("changes" in r && r.changes.map((c) => c.id)).toEqual(["from-b"]);
  });

  test("deleting a missing doc records no change; deleting an existing one does", () => {
    const { h } = fresh();
    expect(h.write([{ op: "delete", collection: "c", id: "nope" }])).toEqual({ seq: 0, changes: [] });
    h.write([put("c", "a")]);
    const r = h.write([{ op: "delete", collection: "c", id: "a" }]);
    expect(r.changes).toHaveLength(1);
    const snap = h.since(0);
    expect("reset" in snap && snap.docs).toEqual([]);
  });

  test("put replaces the doc", () => {
    const { h } = fresh();
    h.write([put("c", "a", { n: 1 })]);
    h.write([put("c", "a", { n: 2 })]);
    const snap = h.since(0);
    expect("reset" in snap && snap.docs).toEqual([{ collection: "c", id: "a", doc: { n: 2 } }]);
  });

  describe("validation rejects the whole batch and changes nothing", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const bad: [string, DataOp][] = [
      ["collection uppercase", put("Tasks", "a")],
      ["collection empty", put("", "a")],
      ["collection with dash", put("my-c", "a")],
      ["id empty", put("c", "")],
      ["id too long", put("c", "x".repeat(DOC_ID_MAX + 1))],
      ["id with control char", put("c", "a\nb")],
      ["delete with bad id", { op: "delete", collection: "c", id: "" }],
      ["doc too large", put("c", "a", "x".repeat(DOC_MAX_BYTES))],
      ["doc circular", put("c", "a", circular)],
      ["doc undefined", { op: "put", collection: "c", id: "a", doc: undefined } as unknown as DataOp],
      ["unknown op", { op: "patch", collection: "c", id: "a" } as unknown as DataOp],
    ];
    for (const [name, badOp] of bad) {
      test(name, () => {
        const { h } = fresh();
        expect(() => h.write([put("c", "good"), badOp])).toThrow(DataError);
        expect(h.seq()).toBe(0);
        expect(h.since(0)).toEqual({ seq: 0, reset: true, docs: [] });
      });
    }
    test("a max-length id and a doc at the limit are accepted", () => {
      const { h } = fresh();
      h.write([put("c", "x".repeat(DOC_ID_MAX), "y".repeat(DOC_MAX_BYTES - 2))]);
      expect(h.seq()).toBe(1);
    });
  });
});
