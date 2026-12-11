// Turns a dataset file into rows: CSV (RFC 4180), JSON (array of flat objects) or a table of a SQLite file.

import type { DatasetJson } from "../../core/contracts.ts";

export type Cell = string | number | null;
export type Table = { columns: string[]; types: ("TEXT" | "INTEGER" | "REAL")[]; rows: Cell[][] };

/** RFC 4180: quoted fields may hold commas, newlines and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let any = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') {
      quoted = true;
      any = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
      any = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      if (any || field !== "") {
        row.push(field);
        out.push(row);
      }
      row = [];
      field = "";
      any = false;
    } else {
      field += c;
      any = true;
    }
  }
  if (any || field !== "") {
    row.push(field);
    out.push(row);
  }
  return out;
}

const NUM = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

function declared(meta: DatasetJson, name: string): "TEXT" | "INTEGER" | "REAL" | undefined {
  const t = meta.columns?.find((c) => c.name === name)?.type;
  return t === "integer" ? "INTEGER" : t === "real" ? "REAL" : t === "text" ? "TEXT" : undefined;
}

function infer(values: unknown[], isCsv: boolean): "TEXT" | "INTEGER" | "REAL" {
  let kind: "INTEGER" | "REAL" | null = null;
  for (const v of values) {
    if (v === null || v === undefined || (isCsv && v === "")) continue;
    const num =
      typeof v === "number" ? v : isCsv && typeof v === "string" && NUM.test(v) ? Number(v) : Number.NaN;
    if (Number.isNaN(num)) return "TEXT";
    kind = Number.isInteger(num) && kind !== "REAL" ? "INTEGER" : "REAL";
  }
  return kind ?? "TEXT";
}

function build(meta: DatasetJson, columns: string[], raw: unknown[][], isCsv: boolean): Table {
  const types = columns.map(
    (c, i) =>
      declared(meta, c) ??
      infer(
        raw.map((r) => r[i]),
        isCsv,
      ),
  );
  const rows = raw.map((r) =>
    columns.map((_, i): Cell => {
      const v = r[i];
      if (v === null || v === undefined) return null;
      if (types[i] === "TEXT") return typeof v === "object" ? JSON.stringify(v) : String(v);
      if (v === "") return null;
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    }),
  );
  return { columns, types, rows };
}

export function csvTable(meta: DatasetJson, text: string): Table {
  const [header, ...body] = parseCsv(text);
  if (!header) throw new Error(`dataset ${meta.name}: the CSV file is empty`);
  return build(meta, header, body, true);
}

export function jsonTable(meta: DatasetJson, text: string): Table {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data))
    throw new Error(`dataset ${meta.name}: the JSON file must be an array of objects`);
  return objectsTable(meta, data as Record<string, unknown>[]);
}

/** A table from flat objects; `columns` fixes the column order (else the keys in order of appearance). */
export function objectsTable(meta: DatasetJson, data: Record<string, unknown>[], names?: string[]): Table {
  const columns: string[] = names ? [...names] : [];
  const seen = new Set<string>(columns);
  for (const o of data) {
    for (const k of Object.keys(o)) {
      if (!seen.has(k)) {
        seen.add(k);
        columns.push(k);
      }
    }
  }
  const raw = data.map((o) =>
    columns.map((c) => {
      const v = o[c];
      return typeof v === "boolean" ? Number(v) : v;
    }),
  );
  return build(meta, columns, raw, false);
}

export function sqliteTable(
  meta: DatasetJson,
  db: {
    prepare(sql: string): { step(): boolean; get(): unknown[]; getColumnNames(): string[]; free(): unknown };
  },
): Table {
  const table = meta.table ?? meta.name;
  const stmt = db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`);
  try {
    const columns = stmt.getColumnNames();
    const raw: unknown[][] = [];
    while (stmt.step()) raw.push(stmt.get());
    return build(meta, columns, raw, false);
  } finally {
    stmt.free();
  }
}
