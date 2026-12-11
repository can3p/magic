// Linked sources: each `capabilities.files` entry of the app's own /app.json that has `as` becomes a table
// of that name for query(), read through `files` (CSV, JSON, SQLite or Parquet by extension) and, with
// `watch`, reloaded on each change. A file that is not granted or does not parse leaves its table empty
// and the reason in `linkedErrors`; query() shows it as a row naming the source. It never throws.

import { batch, type ReadonlySignal, signal } from "@preact/signals";
import {
  type AppJson,
  type Bytes,
  type CapTransport,
  type DatasetJson,
  type FilesRequest,
  type Json,
  type RuntimeGlobal,
  TABLE_NAME,
} from "../../core/contracts.ts";
import { ds, type Hub, putDatasetTable, startSql } from "./hub.ts";
import { csvTable, jsonTable, objectsTable, sqliteTable, type Table } from "./rows.ts";
import { loadSql } from "./sql.ts";

/** Why each linked source has no rows, by table name. Empty when all loaded. */
const errors = signal<Record<string, string>>({});
/** Reasons linked sources are empty (not granted yet, unreadable file), by table name. Re-renders readers. */
export const linkedErrors: ReadonlySignal<Record<string, string>> = errors;

type Source = {
  name: string;
  path: string;
  watch: boolean;
  /** Bumped by each load request; a load whose number is stale is dropped. */
  gen: number;
  loading?: Promise<void>;
  again?: boolean;
  stop?: () => void;
  subscribed?: boolean;
};

const runtime = () => (globalThis as { __magic?: RuntimeGlobal }).__magic;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const meta = (name: string, path: string, format: DatasetJson["format"]): DatasetJson => ({
  name,
  file: path,
  format,
  id: "",
  version: 0,
});

function cell(v: unknown): unknown {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array || ArrayBuffer.isView(v)) return JSON.stringify(Array.from(v as never));
  if (Array.isArray(v)) return JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x));
  if (v && typeof v === "object") return JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x));
  return v;
}

async function parquetTable(m: DatasetJson, bytes: Uint8Array): Promise<Table> {
  const { parquetMetadata, parquetReadObjects, parquetSchema } = await import("hyparquet");
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const names = parquetSchema(parquetMetadata(file)).children.map((c) => c.element.name);
  const rows = await parquetReadObjects({ file });
  const flat = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(v)])));
  return objectsTable(m, flat, names);
}

/** Parses a file's bytes into a table by the extension of `path`. */
async function parse(name: string, path: string, bytes: Uint8Array): Promise<Table> {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  const text = () => new TextDecoder().decode(bytes);
  switch (ext) {
    case "csv":
      return csvTable(meta(name, path, "csv"), text());
    case "json":
      return jsonTable(meta(name, path, "json"), text());
    case "parquet":
      return parquetTable(meta(name, path, "json"), bytes);
    case "sqlite":
    case "sqlite3":
    case "db": {
      const SQL = await loadSql();
      const src = new SQL.Database(bytes);
      try {
        // the table named like the source, else the file's only (first) table
        const tables = src.exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        );
        const names = (tables[0]?.values ?? []).map((r) => String(r[0]));
        const pick = names.includes(name) ? name : names[0];
        if (!pick) throw new Error("the SQLite file has no tables");
        return sqliteTable({ ...meta(name, path, "sqlite"), table: pick }, src);
      } finally {
        src.close();
      }
    }
    default:
      throw new Error("not a CSV, JSON, SQLite or Parquet file (by its extension)");
  }
}

function setError(name: string, error: string | undefined): void {
  const next = { ...errors.peek() };
  if (error === undefined) delete next[name];
  else next[name] = error;
  errors.value = next;
}

async function load(h: Hub, caps: CapTransport, s: Source): Promise<void> {
  const d = ds(h, s.name);
  const gen = ++s.gen;
  let table: Table | undefined;
  let error: string | undefined;
  try {
    const res = (await caps.call("files", "read", { path: s.path, as: "bytes" })) as Bytes;
    startSql(h);
    await h.sqlStarted;
    if (!h.db) throw new Error("sql.js did not load");
    table = await parse(s.name, s.path, fromBase64(res.base64));
  } catch (e) {
    error = `${s.name}: cannot load ${s.path}: ${msg(e)}`;
  }
  if (gen !== s.gen) return;
  if (!table) {
    console.warn(`linked source ${error}`);
    if (h.db) putDatasetTable(h, s.name, { columns: ["error"], types: ["TEXT"], rows: [] });
  } else putDatasetTable(h, s.name, table);
  batch(() => {
    d.error.value = error;
    d.version.value = ((d.version.peek() as number | undefined) ?? 0) + 1;
    setError(s.name, error);
  });
}

/** One load at a time per source; a request that arrives meanwhile triggers one more load after it. */
function reload(h: Hub, caps: CapTransport, s: Source): Promise<void> {
  if (s.loading) {
    s.again = true;
    return s.loading;
  }
  s.loading = (async () => {
    do {
      s.again = false;
      await load(h, caps, s);
    } while (s.again);
  })().finally(() => {
    s.loading = undefined;
  });
  return s.loading;
}

function subscribe(h: Hub, caps: CapTransport, s: Source): void {
  if (!s.watch || s.subscribed) return;
  s.subscribed = true;
  const sub = caps.subscribe(
    "files",
    "watch",
    { path: s.path } as Json,
    () => void reload(h, caps, s),
    () => {
      s.subscribed = false;
      s.stop = undefined;
    },
  );
  s.stop = () => sub.close();
  sub.ready.catch((e) => {
    s.subscribed = false;
    s.stop = undefined;
    console.warn(`linked source ${s.name}: cannot watch ${s.path}: ${msg(e)}`);
  });
}

async function readApp(): Promise<FilesRequest[]> {
  const res = await fetch("/app.json", { cache: "no-store" });
  if (!res.ok) return [];
  const app = (await res.json()) as AppJson;
  return (app.capabilities?.files ?? []).filter((f) => f.as !== undefined);
}

/** Reads /app.json once per hub and links each `as` file. query() waits for `linkedReady`. */
export function startLinked(h: Hub): void {
  if (h.linkedStarted) return;
  h.linkedStarted = true;
  errors.value = {};
  const caps = runtime()?.caps;
  if (!caps) {
    h.linkedReady.value = true;
    return;
  }
  const sources: Source[] = [];
  (async () => {
    let entries: FilesRequest[] = [];
    try {
      entries = await readApp();
    } catch {
      // no app.json to read (a test page, a stub): nothing is linked
    }
    for (const f of entries) {
      const name = f.as as string;
      if (
        !TABLE_NAME.test(name) ||
        h.cols.get(name)?.api ||
        (h.dsets.has(name) && !h.dsets.get(name)?.linked)
      ) {
        console.warn(`linked source "${name}" is not a usable table name here; skipped`);
        continue;
      }
      const d = ds(h, name);
      d.linked = true;
      sources.push({ name, path: f.path, watch: f.watch === true, gen: 0 });
    }
    // Register before the first load so queries on a linked table wait instead of failing.
    h.linkedReady.value = true;
    for (const s of sources) {
      void reload(h, caps, s).then(() => subscribe(h, caps, s));
    }
    // A grant decided later (cap.changed) retries what failed and what is not yet watched.
    caps.onStatus(() => {
      for (const s of sources) {
        if (errors.peek()[s.name]) void reload(h, caps, s);
        subscribe(h, caps, s);
      }
    });
  })().catch((e) => {
    h.linkedReady.value = true;
    console.warn(`linked sources: ${msg(e)}`);
  });
}
