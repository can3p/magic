import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatasetJson } from "../../../core/contracts.ts";
import { CATEGORIES, CITIES, COLUMNS, generate } from "./make.ts";

const ROOT = import.meta.dir;
const VERSIONS = ["v1", "v2"] as const;
const FOLDERS = ["monuments", "monuments_json", "monuments_sqlite"] as const;
const FORMATS: Record<(typeof FOLDERS)[number], DatasetJson["format"]> = {
  monuments: "csv",
  monuments_json: "json",
  monuments_sqlite: "sqlite",
};
const COLUMN_NAMES = ["id", "name", "city", "category", "year", "lat", "lon"];
const RENAME_SUFFIX = " (verbouwd)";

type Row = {
  id: string;
  name: string;
  city: string;
  category: string;
  year: number;
  lat: number;
  lon: number;
};

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((p) => statSync(join(dir, p)).isFile())
    .sort();
}

/** RFC 4180: quoted fields, doubled quotes, CRLF or LF line ends. Enough for what make.ts writes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readMeta(v: string, folder: string): DatasetJson {
  return JSON.parse(readFileSync(join(ROOT, v, folder, "dataset.json"), "utf8")) as DatasetJson;
}

function readJson(v: string): Row[] {
  return JSON.parse(readFileSync(join(ROOT, v, "monuments_json", "monuments.json"), "utf8")) as Row[];
}

function readCsv(v: string): Row[] {
  const [header, ...lines] = parseCsv(readFileSync(join(ROOT, v, "monuments", "monuments.csv"), "utf8"));
  expect(header).toEqual(COLUMN_NAMES);
  return lines.map((c) => ({
    id: c[0] ?? "",
    name: c[1] ?? "",
    city: c[2] ?? "",
    category: c[3] ?? "",
    year: Number(c[4]),
    lat: Number(c[5]),
    lon: Number(c[6]),
  }));
}

function readSqlite(v: string): Row[] {
  const db = new Database(join(ROOT, v, "monuments_sqlite", "monuments.sqlite"), { readonly: true });
  try {
    return db
      .query<Row, []>("SELECT id, name, city, category, year, lat, lon FROM monuments ORDER BY id")
      .all();
  } finally {
    db.close();
  }
}

function dump(file: string): unknown {
  const db = new Database(file, { readonly: true });
  try {
    const schema = db.query("SELECT sql FROM sqlite_master ORDER BY name").all();
    return { schema, rows: db.query("SELECT * FROM monuments ORDER BY id").all() };
  } finally {
    db.close();
  }
}

test("committed v1/ and v2/ equal a fresh run of make.ts", () => {
  const tmp = mkdtempSync(join(tmpdir(), "monuments-"));
  try {
    generate(tmp);
    for (const v of VERSIONS) {
      const committed = files(join(ROOT, v));
      expect(files(join(tmp, v))).toEqual(committed);
      for (const f of committed) {
        // SQLite files are compared by content: their bytes change with the SQLite version.
        const same = f.endsWith(".sqlite")
          ? JSON.stringify(dump(join(tmp, v, f))) === JSON.stringify(dump(join(ROOT, v, f)))
          : readFileSync(join(tmp, v, f)).equals(readFileSync(join(ROOT, v, f)));
        if (!same) throw new Error(`${v}/${f} differs from a fresh run; regenerate with make.ts`);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ids are unique in every file, and each dataset.json describes its folder", () => {
  for (const [i, v] of VERSIONS.entries()) {
    const version = i + 1;
    for (const folder of FOLDERS) {
      const meta = readMeta(v, folder);
      const rows =
        folder === "monuments" ? readCsv(v) : folder === "monuments_json" ? readJson(v) : readSqlite(v);
      expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
      expect(meta).toMatchObject({
        name: folder,
        format: FORMATS[folder],
        id: "id",
        version,
        rows: rows.length,
        license: "CC0-1.0",
        recipe: "recipe/make.md",
      });
      expect(meta.columns?.map((c) => c.name)).toEqual(COLUMNS.map((c) => c.name));
      expect(readFileSync(join(ROOT, v, folder, "recipe", "make.md"), "utf8")).toContain("make.ts");
      expect(files(join(ROOT, v, folder))).toContain(meta.file);
    }
    expect(readMeta(v, "monuments_sqlite").table).toBe("monuments");
  }
});

test("all three formats hold the same rows", () => {
  for (const v of VERSIONS) {
    const json = readJson(v);
    expect(json.length).toBeGreaterThan(0);
    expect(readCsv(v)).toEqual(json);
    expect(readSqlite(v)).toEqual(json);
  }
});

test("rows are plausible: real Dutch places, known categories, integer years", () => {
  const cities = new Set(CITIES.map((c) => c.name));
  const categories = new Set<string>(CATEGORIES);
  for (const v of VERSIONS) {
    for (const r of readJson(v)) {
      expect(cities.has(r.city)).toBe(true);
      expect(categories.has(r.category)).toBe(true);
      expect(Number.isInteger(r.year)).toBe(true);
      expect(r.lat).toBeGreaterThan(50.7);
      expect(r.lat).toBeLessThan(53.7);
      expect(r.lon).toBeGreaterThan(3.3);
      expect(r.lon).toBeLessThan(7.3);
    }
  }
});

test("v1 has ids m0001 to m0200", () => {
  expect(readJson("v1").map((r) => r.id)).toEqual(
    Array.from({ length: 200 }, (_, i) => `m${String(i + 1).padStart(4, "0")}`),
  );
});

test("v2 differs from v1 exactly as described: 10 removed, 12 added, 6 renamed, nothing else", () => {
  const v1 = readJson("v1");
  const v2 = readJson("v2");
  const ids1 = new Set(v1.map((r) => r.id));
  const ids2 = new Set(v2.map((r) => r.id));

  const removed = v1.filter((r) => !ids2.has(r.id));
  expect(removed.length).toBe(10);

  const added = v2.filter((r) => !ids1.has(r.id));
  expect(added.map((r) => r.id)).toEqual(Array.from({ length: 12 }, (_, i) => `m0${201 + i}`));

  expect(v2.length).toBe(v1.length - 10 + 12);

  const byId2 = new Map(v2.map((r) => [r.id, r]));
  const kept = v1.filter((r) => ids2.has(r.id));
  const renamed = kept.filter((r) => byId2.get(r.id)?.name !== r.name);
  expect(renamed.length).toBe(6);
  for (const r of kept) {
    const expected = renamed.includes(r) ? { ...r, name: `${r.name}${RENAME_SUFFIX}` } : r;
    expect(byId2.get(r.id)).toEqual(expected);
  }
});
