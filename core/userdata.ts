// An app's user data (task C): `appDataDir(id)/user.db`, SQLite through bun:sqlite. Documents in named
// collections, written only through DataOps, and an append-only change feed whose seq never repeats.
// The core routes the runtime's `data.*` messages here (task B) and pushes every change to the app's
// runtimes. Never runs app code: documents are JSON values, validated before they are stored.
import type { Change, DataOp, StoredDoc } from "./contracts.ts";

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

/** Open (creating if needed) the user data in `dir` (the app's {@link appDataDir}). */
export function openUserData(_dir: string): UserData {
  throw new Error("not implemented");
}
