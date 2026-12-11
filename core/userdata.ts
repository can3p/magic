// An app's user data (task C): `appDataDir(id)/user.db`, SQLite through bun:sqlite. Documents in named
// collections, written only through DataOps, and an append-only change feed whose seq never repeats.
// The core routes the runtime's `data.*` messages here (task B) and pushes every change to the app's
// runtimes. Never runs app code: documents are JSON values, validated before they are stored.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Change,
  type DataOp,
  DOC_ID_MAX,
  DOC_MAX_BYTES,
  type Json,
  type StoredDoc,
  TABLE_NAME,
  USER_DB,
} from "./contracts.ts";

/** A write the core refuses (bad collection name or id, document too large, not JSON). */
export class DataError extends Error {
  override name = "DataError";
}

export type FeedReply = { seq: number; changes: Change[] } | { seq: number; reset: true; docs: StoredDoc[] };

export type UserData = {
  /** Validate every op, then apply all of them in one transaction (or none), each with a new seq. */
  write(ops: DataOp[]): { seq: number; changes: Change[] };
  /** Changes after `since`; a full snapshot when `since` is 0, unknown or ahead of the feed. */
  since(since: number): FeedReply;
  /** The latest seq (0 when empty). */
  seq(): number;
  close(): void;
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Returns the JSON text of a validated op's document (undefined for a delete). */
function validate(op: DataOp, i: number): string | undefined {
  const at = `op ${i}`;
  if (op === null || typeof op !== "object") throw new DataError(`${at}: not an op`);
  if (op.op !== "put" && op.op !== "delete") throw new DataError(`${at}: op must be "put" or "delete"`);
  if (typeof op.collection !== "string" || !TABLE_NAME.test(op.collection))
    throw new DataError(`${at}: collection "${String(op.collection)}" must match ${TABLE_NAME}`);
  if (typeof op.id !== "string" || op.id.length < 1 || op.id.length > DOC_ID_MAX || CONTROL.test(op.id))
    throw new DataError(`${at}: id must be 1-${DOC_ID_MAX} characters without control characters`);
  if (op.op === "delete") return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(op.doc);
  } catch (e) {
    throw new DataError(`${at}: doc is not JSON-serializable (${(e as Error).message})`);
  }
  if (text === undefined) throw new DataError(`${at}: doc is not JSON-serializable`);
  if (Buffer.byteLength(text) > DOC_MAX_BYTES)
    throw new DataError(`${at}: doc is larger than ${DOC_MAX_BYTES} bytes as JSON`);
  return text;
}

/** Open (creating if needed) the user data in `dir` (the app's {@link appDataDir}). */
export function openUserData(dir: string): UserData {
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, USER_DB), { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS docs (
    collection TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY (collection, id))`);
  db.exec(`CREATE TABLE IF NOT EXISTS changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, collection TEXT NOT NULL, id TEXT NOT NULL,
    op TEXT NOT NULL, doc TEXT, ts INTEGER NOT NULL)`);

  const getDoc = db.query("SELECT 1 FROM docs WHERE collection = ? AND id = ?");
  const putDoc = db.query("INSERT OR REPLACE INTO docs (collection, id, doc, seq) VALUES (?, ?, ?, ?)");
  const delDoc = db.query("DELETE FROM docs WHERE collection = ? AND id = ?");
  const addChange = db.query("INSERT INTO changes (collection, id, op, doc, ts) VALUES (?, ?, ?, ?, ?)");

  // AUTOINCREMENT keeps the counter in sqlite_sequence even if rows are ever pruned.
  const latest = db.query(
    "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'changes'), 0) AS s",
  );
  const seq = (): number => (latest.get() as { s: number }).s;

  const toChange = (r: {
    seq: number;
    ts: number;
    collection: string;
    id: string;
    op: string;
    doc: string | null;
  }): Change =>
    r.op === "put"
      ? {
          seq: r.seq,
          ts: r.ts,
          op: "put",
          collection: r.collection,
          id: r.id,
          doc: JSON.parse(r.doc as string) as Json,
        }
      : { seq: r.seq, ts: r.ts, op: "delete", collection: r.collection, id: r.id };

  const apply = db.transaction((ops: DataOp[], texts: (string | undefined)[]) => {
    const changes: Change[] = [];
    const ts = Date.now();
    ops.forEach((op, i) => {
      if (op.op === "delete") {
        if (!getDoc.get(op.collection, op.id)) return; // nothing to delete: no change recorded
        delDoc.run(op.collection, op.id);
        const s = Number(addChange.run(op.collection, op.id, "delete", null, ts).lastInsertRowid);
        changes.push({ seq: s, ts, op: "delete", collection: op.collection, id: op.id });
      } else {
        const text = texts[i] as string;
        const s = Number(addChange.run(op.collection, op.id, "put", text, ts).lastInsertRowid);
        putDoc.run(op.collection, op.id, text, s);
        changes.push({
          seq: s,
          ts,
          op: "put",
          collection: op.collection,
          id: op.id,
          doc: JSON.parse(text) as Json,
        });
      }
    });
    return changes;
  });

  const snapshot = db.transaction((): FeedReply => {
    const rows = db.query("SELECT collection, id, doc FROM docs ORDER BY collection, id").all() as {
      collection: string;
      id: string;
      doc: string;
    }[];
    return {
      seq: seq(),
      reset: true,
      docs: rows.map((r) => ({ collection: r.collection, id: r.id, doc: JSON.parse(r.doc) as Json })),
    };
  });

  return {
    write(ops) {
      if (!Array.isArray(ops)) throw new DataError("ops must be an array");
      const texts = ops.map((op, i) => validate(op, i));
      const changes = apply.immediate(ops, texts);
      return { seq: seq(), changes };
    },
    since(since) {
      const head = seq();
      if (!Number.isInteger(since) || since <= 0 || since > head) return snapshot.deferred();
      const rows = db
        .query("SELECT seq, ts, collection, id, op, doc FROM changes WHERE seq > ? ORDER BY seq")
        .all(since) as Parameters<typeof toChange>[0][];
      return {
        seq: rows.length ? (rows[rows.length - 1] as { seq: number }).seq : head,
        changes: rows.map(toChange),
      };
    },
    seq,
    close() {
      db.close();
    },
  };
}
