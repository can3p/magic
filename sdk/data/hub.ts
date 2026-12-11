// The page's view of user data: every collection's documents (from `__magic.data`, or memory when there
// is no runtime), the datasets loaded as tables, and the SQLite mirror that query() reads.

import { batch, type ReadonlySignal, type Signal, signal } from "@preact/signals";
import type { Change, DataOp, DataTransport, Json, RuntimeGlobal, StoredDoc } from "../../core/contracts.ts";
import { TABLE_NAME } from "../../core/contracts.ts";
import type { Table } from "./rows.ts";
import { loadSql } from "./sql.ts";

type Db = import("sql.js").Database;

export type CollectionOpts = {
  /** Schema version of the documents this code writes; stored as `_v`. */
  version?: number;
  /** Turns a document written at `fromVersion` into the current shape. Runs on read; storage is not rewritten. */
  migrate?: (doc: Record<string, unknown>, fromVersion: number) => Record<string, unknown>;
  /** The name of a dataset this collection annotates: its ids are the dataset's row ids. */
  of?: string;
};

export type Col = {
  name: string;
  docs: Signal<Map<string, Json>>;
  /** Bumped when the options change what a read returns. */
  gen: Signal<number>;
  opts: CollectionOpts;
  sig: string;
  api?: unknown;
};

export type Ds = {
  name: string;
  /** The version of the table now in the mirror (undefined until loaded). */
  version: Signal<string | number | undefined>;
  ids: Signal<Set<string> | null>;
  inflight?: Promise<void>;
  /** A linked source (`as` in app.json) rather than a bundled dataset: `version` counts loads, `error` says why it has no rows. */
  linked?: boolean;
  error: Signal<string | undefined>;
};

export type Hub = {
  transport: DataTransport;
  cols: Map<string, Col>;
  dsets: Map<string, Ds>;
  /** Bumped when a collection or dataset is first registered, so queries re-read which tables exist. */
  catalog: Signal<number>;
  sqlReady: Signal<boolean>;
  db?: Db;
  sqlStarted?: Promise<void>;
  /** True once app.json has been read and its linked sources registered (query() waits for it). */
  linkedReady: Signal<boolean>;
  linkedStarted?: boolean;
  /** The docs map and generation last written to each collection table. */
  synced: Map<string, { docs: Map<string, Json>; gen: number }>;
  /** query() results by statement and parameters, so a component calling it every render shares one. */
  queries: Map<string, ReadonlySignal<unknown[]>>;
};

const runtime = () => (globalThis as { __magic?: RuntimeGlobal }).__magic;

export function reportError(error: unknown): void {
  const r = runtime();
  if (r) r.reportError(error, "promise");
  else console.error(error);
}

/** The runtime-less transport: documents live in memory for the life of the page. */
export function memoryTransport(): DataTransport {
  const docs = new Map<string, Map<string, Json>>();
  const subs = new Set<(c: Change[], reset: boolean) => void>();
  let seq = 0;
  return {
    ready: Promise.resolve(),
    current() {
      const out: StoredDoc[] = [];
      for (const [collection, m] of docs) for (const [id, doc] of m) out.push({ collection, id, doc });
      return { seq, docs: out };
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    async write(ops: DataOp[]) {
      const changes: Change[] = ops.map((op) => ({ ...op, seq: ++seq, ts: Date.now() }));
      for (const op of ops) {
        let m = docs.get(op.collection);
        if (!m) {
          m = new Map();
          docs.set(op.collection, m);
        }
        if (op.op === "put") m.set(op.id, op.doc);
        else m.delete(op.id);
      }
      for (const fn of [...subs]) fn(changes, false);
    },
  };
}

let hub: Hub | undefined;

export function getHub(): Hub {
  const transport = runtime()?.data;
  if (hub && (!transport || hub.transport === transport)) return hub;
  hub = createHub(transport ?? memoryTransport());
  return hub;
}

/** For tests: forget everything, as a fresh page would. */
export function resetHub(): void {
  hub = undefined;
}

function createHub(transport: DataTransport): Hub {
  const h: Hub = {
    transport,
    cols: new Map(),
    dsets: new Map(),
    catalog: signal(0),
    sqlReady: signal(false),
    linkedReady: signal(false),
    synced: new Map(),
    queries: new Map(),
  };
  const load = () => {
    const { docs } = transport.current();
    const by = new Map<string, Map<string, Json>>();
    for (const d of docs) {
      let m = by.get(d.collection);
      if (!m) {
        m = new Map();
        by.set(d.collection, m);
      }
      m.set(d.id, d.doc);
    }
    batch(() => {
      for (const [name, m] of by) {
        const c = col(h, name);
        if (!sameDocs(c.docs.peek(), m)) c.docs.value = m;
      }
      for (const c of h.cols.values()) if (!by.has(c.name) && c.docs.peek().size) c.docs.value = new Map();
    });
  };
  load();
  transport.ready.then(load, reportError);
  transport.subscribe((changes, reset) => {
    if (reset) return load();
    const next = new Map<string, Map<string, Json>>();
    for (const c of changes) {
      let m = next.get(c.collection);
      if (!m) {
        m = new Map(col(h, c.collection).docs.peek());
        next.set(c.collection, m);
      }
      if (c.op === "put") m.set(c.id, c.doc);
      else m.delete(c.id);
    }
    batch(() => {
      for (const [name, m] of next) col(h, name).docs.value = m;
    });
  });
  return h;
}

const sameDocs = (a: Map<string, Json>, b: Map<string, Json>) => {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
};

/** The collection's state, created on first mention. */
export function col(h: Hub, name: string): Col {
  let c = h.cols.get(name);
  if (!c) {
    c = { name, docs: signal(new Map()), gen: signal(0), opts: {}, sig: "" };
    h.cols.set(name, c);
    h.catalog.value++;
  }
  return c;
}

export function ds(h: Hub, name: string): Ds {
  let d = h.dsets.get(name);
  if (!d) {
    d = { name, version: signal(undefined), ids: signal(null), error: signal(undefined) };
    h.dsets.set(name, d);
    h.catalog.value++;
  }
  return d;
}

export function assertName(kind: string, name: string): void {
  if (!TABLE_NAME.test(name))
    throw new Error(`${kind} name "${name}" must match ${TABLE_NAME} (it is a SQL table name)`);
}

// ───────────────────────────── The SQLite mirror ─────────────────────────────

/** Starts loading sql.js; `sqlReady` flips when the database exists. */
export function startSql(h: Hub): void {
  h.sqlStarted ??= loadSql().then((SQL) => {
    const db = new SQL.Database();
    db.run("PRAGMA query_only = ON");
    h.db = db;
    h.sqlReady.value = true;
  }, reportError);
}

/** Runs `fn` with writes allowed on the mirror; everything a query runs happens with them off. */
function writing<T>(db: Db, fn: () => T): T {
  db.run("PRAGMA query_only = OFF");
  try {
    return fn();
  } finally {
    db.run("PRAGMA query_only = ON");
  }
}

const q = (id: string) => `"${id.replaceAll('"', '""')}"`;

/** Replaces the dataset's table with `t`. */
export function putDatasetTable(h: Hub, name: string, t: Table): void {
  const db = h.db;
  if (!db) throw new Error("sql.js is not loaded");
  writing(db, () => {
    db.run(`DROP TABLE IF EXISTS ${q(name)}`);
    db.run(`CREATE TABLE ${q(name)} (${t.columns.map((c, i) => `${q(c)} ${t.types[i]}`).join(", ")})`);
    const stmt = db.prepare(`INSERT INTO ${q(name)} VALUES (${t.columns.map(() => "?").join(", ")})`);
    try {
      db.run("BEGIN");
      for (const r of t.rows) stmt.run(r);
      db.run("COMMIT");
    } finally {
      stmt.free();
    }
  });
}

/** Makes the collection's table match its documents (migrated, without `_v`). */
export function syncCollectionTable(h: Hub, c: Col, read: (raw: Json) => Record<string, unknown>): void {
  const db = h.db;
  if (!db) return;
  const docs = c.docs.value;
  const gen = c.gen.value;
  const last = h.synced.get(c.name);
  if (last && last.docs === docs && last.gen === gen) return;
  writing(db, () => {
    db.run(`CREATE TABLE IF NOT EXISTS ${q(c.name)} (id TEXT PRIMARY KEY, doc TEXT)`);
    db.run("BEGIN");
    db.run(`DELETE FROM ${q(c.name)}`);
    const stmt = db.prepare(`INSERT INTO ${q(c.name)} (id, doc) VALUES (?, ?)`);
    try {
      for (const [id, raw] of docs) stmt.run([id, JSON.stringify(read(raw))]);
    } finally {
      stmt.free();
      db.run("COMMIT");
    }
  });
  h.synced.set(c.name, { docs, gen });
}

export function runQuery(h: Hub, sql: string, params: unknown): Record<string, unknown>[] {
  const db = h.db;
  if (!db) return [];
  const stmt = db.prepare(sql);
  try {
    if (params !== undefined) stmt.bind(params as never);
    const rows: Record<string, unknown>[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

export type { ReadonlySignal };
