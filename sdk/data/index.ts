// The SDK's data layer: collection() (user data), dataset() (bundled read-only tables) and query() (SQL over both).

import { computed, type ReadonlySignal } from "@preact/signals";
import { type DataOp, DOC_ID_MAX, type Json, VERSION_PARAM } from "../../core/contracts.ts";
import {
  assertName,
  type Col,
  type CollectionOpts,
  col,
  ds,
  getHub,
  type Hub,
  putDatasetTable,
  reportError,
  runQuery,
  startSql,
  syncCollectionTable,
} from "./hub.ts";
import { startLinked } from "./linked.ts";
import { csvTable, jsonTable, sqliteTable, type Table } from "./rows.ts";
import { assertReadOnly } from "./scan.ts";
import { loadSql } from "./sql.ts";

export type { CollectionOpts } from "./hub.ts";

export type Doc<T> = T & { id: string };

export type Collection<T> = {
  /** Every document, newest write last. Reading it in a component re-renders on any change. */
  all: ReadonlySignal<Doc<T>[]>;
  get(id: string): Doc<T> | undefined;
  /** Stores a new document under a random URL-safe id and returns the id. */
  add(doc: T): string;
  /** Stores `doc` under `id`, replacing any document there. */
  put(id: string, doc: T): Promise<void>;
  /** Merges `partial` into the document at `id` (it must exist). */
  update(id: string, partial: Partial<T>): Promise<void>;
  remove(id: string): Promise<void>;
};
/** A collection with `of`: it annotates the rows of a dataset, keyed by the row's id. */
export type OverlayCollection<T> = Collection<T> & {
  /** Ids of documents whose row is not in the dataset (any more), e.g. after a new dataset version. */
  orphans: ReadonlySignal<string[]>;
};

// ───────────────────────────── collection ─────────────────────────────

function readDoc(c: Col, raw: Json): Record<string, unknown> {
  const doc = { ...(raw as Record<string, unknown>) };
  const from = typeof doc._v === "number" ? doc._v : 0;
  delete doc._v;
  const { version, migrate } = c.opts;
  return version !== undefined && migrate && from < version ? migrate(doc, from) : doc;
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function checkId(id: string): void {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: document ids may not hold control characters
  if (typeof id !== "string" || id.length < 1 || id.length > DOC_ID_MAX || /[\u0000-\u001f\u007f]/.test(id)) {
    throw new Error(`document ids are 1 to ${DOC_ID_MAX} characters without control characters`);
  }
}

/** Opens (or returns) the collection `name`; calling it again with other options updates them. */
export function collection<T extends object = Record<string, unknown>>(
  name: string,
  opts: CollectionOpts & { of: string },
): OverlayCollection<T>;
export function collection<T extends object = Record<string, unknown>>(
  name: string,
  opts?: CollectionOpts,
): Collection<T>;
export function collection<T extends object = Record<string, unknown>>(
  name: string,
  opts: CollectionOpts = {},
): Collection<T> | OverlayCollection<T> {
  assertName("collection", name);
  const h = getHub();
  if (h.dsets.has(name)) throw new Error(`"${name}" is a dataset; a collection needs another name`);
  const c = col(h, name);
  const sig = `${opts.version ?? ""}|${opts.of ?? ""}|${opts.migrate ?? ""}`;
  const overlay = (api: Collection<T>) => {
    if (!opts.of) return;
    const o = api as OverlayCollection<T>;
    // The dataset is requested on every declaration: after a swap this reloads it if its version changed.
    dataset(opts.of).catch(reportError);
    o.orphans ??= computed(() => {
      c.gen.value;
      const of = c.opts.of;
      const ids = of ? ds(h, of).ids.value : null;
      return ids ? [...c.docs.value.keys()].filter((id) => !ids.has(id)) : [];
    });
  };
  if (c.api) {
    if (c.sig !== sig) {
      c.opts = opts;
      c.sig = sig;
      c.gen.value++;
    }
    overlay(c.api as Collection<T>);
    return c.api as Collection<T>;
  }
  c.opts = opts;
  c.sig = sig;

  const write = (ops: DataOp[]) => h.transport.write(ops);
  const stored = (doc: object): Json => {
    const body = { ...doc, ...(c.opts.version === undefined ? {} : { _v: c.opts.version }) };
    return JSON.parse(JSON.stringify(body)) as Json;
  };
  const doc = (id: string, raw: Json): Doc<T> => ({ ...readDoc(c, raw), id }) as Doc<T>;

  const api: Collection<T> = {
    all: computed(() => {
      c.gen.value;
      return [...c.docs.value].map(([id, raw]) => doc(id, raw));
    }),
    get(id) {
      const raw = c.docs.value.get(id);
      return raw === undefined ? undefined : doc(id, raw);
    },
    add(d) {
      const id = randomId();
      write([{ op: "put", collection: name, id, doc: stored(d) }]).catch(reportError);
      return id;
    },
    async put(id, d) {
      checkId(id);
      await write([{ op: "put", collection: name, id, doc: stored(d) }]);
    },
    async update(id, partial) {
      const raw = c.docs.peek().get(id);
      if (raw === undefined) throw new Error(`${name}: no document "${id}" to update`);
      await write([{ op: "put", collection: name, id, doc: stored({ ...readDoc(c, raw), ...partial }) }]);
    },
    async remove(id) {
      await write([{ op: "delete", collection: name, id }]);
    },
  };
  c.api = api;
  overlay(api);
  return api;
}

// ───────────────────────────── dataset ─────────────────────────────

const pageVersion = () => {
  try {
    return new URLSearchParams(globalThis.location?.search).get(VERSION_PARAM) ?? "";
  } catch {
    return "";
  }
};

async function fetchOk(url: string): Promise<Response> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res;
}

async function loadDataset(h: Hub, name: string): Promise<void> {
  const d = ds(h, name);
  startSql(h);
  await h.sqlStarted;
  if (!h.db) throw new Error("sql.js did not load");
  const pv = pageVersion();
  const base = `/data/${name}/`;
  const meta = (await (
    await fetchOk(`${base}dataset.json?${VERSION_PARAM}=${pv}`)
  ).json()) as import("../../core/contracts.ts").DatasetJson;
  if (d.version.peek() === meta.version) return;
  const url = `${base}${meta.file}?${VERSION_PARAM}=${pv}&d=${meta.version}`;
  let table: Table;
  if (meta.format === "sqlite") {
    const SQL = await loadSql();
    const src = new SQL.Database(new Uint8Array(await (await fetchOk(url)).arrayBuffer()));
    try {
      table = sqliteTable(meta, src);
    } finally {
      src.close();
    }
  } else {
    const text = await (await fetchOk(url)).text();
    table = meta.format === "csv" ? csvTable(meta, text) : jsonTable(meta, text);
  }
  const at = table.columns.indexOf(meta.id);
  if (at < 0) throw new Error(`dataset ${name}: no id column "${meta.id}"`);
  putDatasetTable(h, name, table);
  d.ids.value = new Set(table.rows.map((r) => String(r[at])));
  d.version.value = meta.version;
}

/**
 * Loads `data/<name>/` into the table `name` for query(). Call it again to pick up a new dataset version
 * (it fetches the small dataset.json and reloads only if the version changed).
 */
export function dataset(name: string): Promise<void> {
  assertName("dataset", name);
  const h = getHub();
  if (h.cols.get(name)?.api) throw new Error(`"${name}" is a collection; a dataset needs another name`);
  const d = ds(h, name);
  d.inflight ??= loadDataset(h, name).finally(() => {
    d.inflight = undefined;
  });
  return d.inflight;
}

/** True once the table for dataset `name` is loaded (and query() sees it). */
export function datasetReady(name: string): ReadonlySignal<boolean> {
  const d = ds(getHub(), name);
  return computed(() => d.version.value !== undefined);
}

// ───────────────────────────── query ─────────────────────────────

const MAX_CACHED_QUERIES = 100;

/**
 * Rows of one read-only SELECT (or WITH) over the datasets loaded with dataset() and over every collection,
 * where a collection is the table `<name>(id TEXT PRIMARY KEY, doc TEXT)` (use `json_extract(doc, '$.field')`).
 * Linked sources (`as` in app.json) are tables too. If one cannot load, the rows are `[{ error }]` naming it.
 * The signal re-runs when a table it reads changes; it is `[]` until SQLite and the datasets it names have loaded.
 */
export function query<Row = Record<string, unknown>>(
  sql: string,
  params?: unknown[] | Record<string, unknown>,
): ReadonlySignal<Row[]> {
  const { words } = assertReadOnly(sql);
  const h = getHub();
  startSql(h);
  startLinked(h);
  const key = `${sql}\0${JSON.stringify(params ?? null)}`;
  const hit = h.queries.get(key);
  if (hit) return hit as ReadonlySignal<Row[]>;
  const rows = computed((): Row[] => {
    h.catalog.value;
    if (!h.sqlReady.value || !h.linkedReady.value) return [];
    const broken: string[] = [];
    for (const w of new Set(words)) {
      const d = h.dsets.get(w);
      if (d) {
        if (d.version.value === undefined) return [];
        const e = d.error.value;
        if (e) broken.push(e);
        continue;
      }
      const c = h.cols.get(w);
      if (c) syncCollectionTable(h, c, (raw) => readDoc(c, raw));
    }
    // A linked source that cannot load (not granted, unreadable) answers with one row saying so.
    if (broken.length) return broken.map((error) => ({ error })) as Row[];
    return runQuery(h, sql, params) as Row[];
  });
  if (h.queries.size >= MAX_CACHED_QUERIES) h.queries.delete(h.queries.keys().next().value as string);
  h.queries.set(key, rows as ReadonlySignal<unknown[]>);
  return rows;
}
