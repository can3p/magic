import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { MAX_DATA_FILE_BYTES } from "./contracts.ts";
import { checkDatasets, parseCsv } from "./datasets.ts";

const enc = (s: string) => new TextEncoder().encode(s);

/** A candidate tree: path -> text or bytes. */
function tree(files: Record<string, string | Uint8Array>) {
  return {
    read: async (p: string) => {
      const v = files[p];
      return v === undefined ? undefined : typeof v === "string" ? enc(v) : v;
    },
    paths: Object.keys(files),
  };
}
const meta = (o: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "cities", file: "cities.csv", format: "csv", id: "id", version: 1, ...o });
const run = (files: Record<string, string | Uint8Array>, changed?: string[]) => {
  const t = tree(files);
  return checkDatasets(t.read, changed ?? t.paths);
};
const CSV = "id,name\nlis,Lisbon\nopo,Porto\n";

function sqliteBytes(rows: [string | null, string][], table = "cities") {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE ${table} (id TEXT, name TEXT)`);
  for (const r of rows) db.query(`INSERT INTO ${table} VALUES (?, ?)`).run(r[0], r[1]);
  const b = db.serialize();
  db.close();
  return b;
}

describe("checkDatasets", () => {
  test("a valid csv dataset passes, with rows and columns declared", async () => {
    const errs = await run({
      "data/cities/dataset.json": meta({
        rows: 2,
        columns: [{ name: "id" }, { name: "name", type: "text" }],
      }),
      "data/cities/cities.csv": CSV,
    });
    expect(errs).toEqual([]);
  });

  test("paths outside data/<name>/ are ignored; a fully deleted folder is fine", async () => {
    expect(await run({ "main.tsx": "x" })).toEqual([]);
    const t = tree({});
    expect(await checkDatasets(t.read, ["data/cities/dataset.json", "data/cities/cities.csv"])).toEqual([]);
  });

  test("files without dataset.json are rejected", async () => {
    const errs = await run({ "data/cities/cities.csv": CSV });
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ kind: "dataset", path: "data/cities/dataset.json" });
  });

  test("only touched datasets are checked", async () => {
    const files = { "data/cities/dataset.json": meta(), "data/cities/cities.csv": "id\na\na\n" };
    expect(await run(files, ["main.tsx"])).toEqual([]);
    expect(await run(files, ["data/cities/cities.csv"])).toHaveLength(1);
  });

  test("a duplicate id rejects (csv, json, sqlite)", async () => {
    const dup = await run({
      "data/cities/dataset.json": meta(),
      "data/cities/cities.csv": "id,n\na,1\nb,2\na,3\n",
    });
    expect(dup[0]?.message).toContain("not unique");
    const j = await run({
      "data/cities/dataset.json": meta({ file: "c.json", format: "json" }),
      "data/cities/c.json": JSON.stringify([{ id: 1 }, { id: 2 }, { id: 1 }]),
    });
    expect(j[0]?.message).toContain("not unique");
    const s = await run({
      "data/cities/dataset.json": meta({ file: "c.db", format: "sqlite" }),
      "data/cities/c.db": sqliteBytes([
        ["a", "x"],
        ["a", "y"],
      ]),
    });
    expect(s[0]?.message).toContain("not unique");
  });

  test("distinct ids pass in json and sqlite (named table or default)", async () => {
    expect(
      await run({
        "data/cities/dataset.json": meta({ file: "c.json", format: "json", rows: 2 }),
        "data/cities/c.json": JSON.stringify([
          { id: 1, a: "x" },
          { id: 2, a: null },
        ]),
      }),
    ).toEqual([]);
    const bytes = sqliteBytes(
      [
        ["a", "x"],
        ["b", "y"],
      ],
      "places",
    );
    expect(
      await run({
        "data/cities/dataset.json": meta({ file: "c.db", format: "sqlite", table: "places", rows: 2 }),
        "data/cities/c.db": bytes,
      }),
    ).toEqual([]);
    const wrong = await run({
      "data/cities/dataset.json": meta({ file: "c.db", format: "sqlite" }),
      "data/cities/c.db": bytes,
    });
    expect(wrong[0]?.message).toContain('no table "cities"');
  });

  test("missing, empty or null ids reject", async () => {
    const empty = await run({
      "data/cities/dataset.json": meta(),
      "data/cities/cities.csv": "id,n\na,1\n,2\n",
    });
    expect(empty[0]?.message).toContain("row 2");
    const nul = await run({
      "data/cities/dataset.json": meta({ file: "c.db", format: "sqlite" }),
      "data/cities/c.db": sqliteBytes([[null, "x"]]),
    });
    expect(nul[0]?.kind).toBe("dataset");
    const noCol = await run({
      "data/cities/dataset.json": meta({ id: "pk" }),
      "data/cities/cities.csv": CSV,
    });
    expect(noCol[0]?.message).toContain('"pk"');
  });

  test("invalid dataset.json shapes reject with a message naming the field", async () => {
    const files = (o: Record<string, unknown>) => ({
      "data/cities/dataset.json": meta(o),
      "data/cities/cities.csv": CSV,
    });
    const cases: [Record<string, unknown>, string][] = [
      [{ name: "towns" }, '"name"'],
      [{ format: "xml" }, '"format"'],
      [{ id: 3 }, '"id"'],
      [{ version: null }, '"version"'],
      [{ file: "../x.csv" }, '"file"'],
      [{ file: "sub/cities.csv" }, '"file"'],
      [{ file: "gone.csv" }, "does not exist"],
      [{ rows: 5 }, '"rows"'],
      [{ columns: [{ name: "nope" }] }, "nope"],
      [{ columns: [{ name: "id", type: "blob" }] }, '"columns"'],
      [{ source: 4 }, '"source"'],
    ];
    for (const [o, frag] of cases) {
      const errs = await run(files(o));
      expect(errs, JSON.stringify(o)).toHaveLength(1);
      expect(errs[0]).toMatchObject({ kind: "dataset", path: "data/cities/dataset.json" });
      expect(errs[0]?.message, JSON.stringify(o)).toContain(frag);
    }
    const notJson = await run({ "data/cities/dataset.json": "{nope", "data/cities/cities.csv": CSV });
    expect(notJson[0]?.message).toContain("not valid JSON");
    const arr = await run({ "data/cities/dataset.json": "[]", "data/cities/cities.csv": CSV });
    expect(arr[0]?.message).toContain("object");
  });

  test("folder name must match TABLE_NAME", async () => {
    const errs = await run({
      "data/City-Data/dataset.json": meta({ name: "City-Data" }),
      "data/City-Data/cities.csv": CSV,
    });
    expect(errs[0]?.message).toContain("must match");
  });

  test("malformed data files reject", async () => {
    const bad = (file: string, format: string, body: string | Uint8Array) =>
      run({ "data/cities/dataset.json": meta({ file, format }), [`data/cities/${file}`]: body });
    expect((await bad("c.csv", "csv", "id,n\na\n"))[0]?.message).toContain("fields");
    expect((await bad("c.csv", "csv", 'id\n"a\n'))[0]?.message).toContain("never closed");
    expect((await bad("c.csv", "csv", ""))[0]?.message).toContain("empty");
    expect((await bad("c.json", "json", "{}"))[0]?.message).toContain("array");
    expect((await bad("c.json", "json", "[1]"))[0]?.message).toContain("not an object");
    expect((await bad("c.json", "json", '[{"id":1,"x":{"y":1}}]'))[0]?.message).toContain("nested");
    expect((await bad("c.json", "json", "[{"))[0]?.message).toContain("does not parse");
    expect((await bad("c.db", "sqlite", enc("not a database at all")))[0]?.kind).toBe("dataset");
  });

  test("a file over MAX_DATA_FILE_BYTES rejects without parsing", async () => {
    const big = new Uint8Array(MAX_DATA_FILE_BYTES + 1);
    const errs = await run({ "data/cities/dataset.json": meta(), "data/cities/cities.csv": big });
    expect(errs[0]?.message).toContain("limit");
  });
});

describe("parseCsv", () => {
  test("RFC 4180 quoting, embedded commas, quotes and newlines, CRLF, BOM", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n"line1\nline2",\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
      ["line1\nline2", ""],
    ]);
  });
  test("no trailing newline, and blank lines are skipped", () => {
    expect(parseCsv("a\n\nb")).toEqual([["a"], ["b"]]);
  });
});
