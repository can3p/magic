// The grant store and the audit log: `<dataDir>/grants.db` (bun:sqlite), machine-local, never travels.
// Grants are keyed by app id (not name, so a reused name starts with none), driver and item; no row is
// `pending`. The audit log keeps every broker call for AUDIT_KEEP_DAYS. Deciding who may write here is
// the core's job (ops.ts): only host requests change grants.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  AUDIT_KEEP_DAYS,
  type AuditEntry,
  type DriverKey,
  type GrantRef,
  type GrantState,
  grantKey,
} from "./contracts.ts";

/** A stored decision. */
export type Decision = { state: "allowed" | "denied"; at: string; touchId: boolean };

const DAY_MS = 86_400_000;
const PRUNE_EVERY_MS = 3_600_000;

type AuditRow = {
  seq: number;
  ts: number;
  app: string;
  app_id: string;
  driver: string;
  method: string;
  item: string | null;
  outcome: AuditEntry["outcome"];
  summary: string;
  bytes: number | null;
};

export class GrantStore {
  private db: Database;
  private prunedAt = 0;

  constructor(
    file: string,
    private now: () => number = Date.now,
  ) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`CREATE TABLE IF NOT EXISTS grants (
      app_id TEXT NOT NULL, driver TEXT NOT NULL, item TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('allowed', 'denied')),
      at TEXT NOT NULL, touch_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (app_id, driver, item))`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS audit (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, app TEXT NOT NULL, app_id TEXT NOT NULL,
      driver TEXT NOT NULL, method TEXT NOT NULL, item TEXT, outcome TEXT NOT NULL, summary TEXT NOT NULL,
      bytes INTEGER)`);
    this.prune();
  }

  /** The app's decisions by {@link grantKey}. */
  get(appId: string): Map<string, Decision> {
    const rows = this.db
      .query("SELECT driver, item, state, at, touch_id FROM grants WHERE app_id = ?")
      .all(appId) as {
      driver: string;
      item: string;
      state: Decision["state"];
      at: string;
      touch_id: number;
    }[];
    return new Map(
      rows.map((r) => [
        grantKey({ driver: r.driver as DriverKey, item: r.item }),
        { state: r.state, at: r.at, touchId: r.touch_id === 1 },
      ]),
    );
  }

  /** Record a decision; `pending` forgets it. */
  set(appId: string, ref: GrantRef, state: GrantState, touchId = false): void {
    if (state === "pending") {
      this.db
        .query("DELETE FROM grants WHERE app_id = ? AND driver = ? AND item = ?")
        .run(appId, ref.driver, ref.item);
      return;
    }
    this.db
      .query(
        "INSERT OR REPLACE INTO grants (app_id, driver, item, state, at, touch_id) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(appId, ref.driver, ref.item, state, new Date(this.now()).toISOString(), touchId ? 1 : 0);
  }

  /** Drop every grant of a deleted app (its audit entries stay). */
  dropApp(appId: string): void {
    this.db.query("DELETE FROM grants WHERE app_id = ?").run(appId);
  }

  audit(e: Omit<AuditEntry, "seq" | "ts">): void {
    if (this.now() - this.prunedAt > PRUNE_EVERY_MS) this.prune();
    this.db
      .query(
        "INSERT INTO audit (ts, app, app_id, driver, method, item, outcome, summary, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        this.now(),
        e.app,
        e.appId,
        e.driver,
        e.method,
        e.item ?? null,
        e.outcome,
        e.summary,
        e.bytes ?? null,
      );
  }

  /** Newest first; `app` matches an app's name or id; `before` is a seq. */
  auditList(opts: { app?: string; before?: number; limit?: number } = {}): AuditEntry[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.app !== undefined) {
      where.push("(app = ? OR app_id = ?)");
      args.push(opts.app, opts.app);
    }
    if (opts.before !== undefined) {
      where.push("seq < ?");
      args.push(opts.before);
    }
    args.push(opts.limit ?? 100);
    const rows = this.db
      .query(
        `SELECT * FROM audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`,
      )
      .all(...args) as AuditRow[];
    return rows.map((r) => ({
      seq: r.seq,
      ts: r.ts,
      app: r.app,
      appId: r.app_id,
      driver: r.driver as DriverKey,
      method: r.method,
      ...(r.item !== null && { item: r.item }),
      outcome: r.outcome,
      summary: r.summary,
      ...(r.bytes !== null && { bytes: r.bytes }),
    }));
  }

  /** Drop audit entries older than AUDIT_KEEP_DAYS. */
  prune(): void {
    this.prunedAt = this.now();
    this.db.query("DELETE FROM audit WHERE ts < ?").run(this.now() - AUDIT_KEEP_DAYS * DAY_MS);
  }

  close(): void {
    this.db.close();
  }
}
