// Bundled-dataset validation (task C), run by the store before a write is saved: for every
// `data/<name>/` the write touches, `dataset.json` must be a valid DatasetJson whose `file` exists in
// that folder, whose id column exists and is unique. Reads data, never runs it.
import type { WriteError } from "./contracts.ts";

/** Reads a file of the candidate tree (after the write's changes); undefined if it doesn't exist. */
export type ReadCandidate = (path: string) => Promise<Uint8Array | undefined>;

/**
 * Errors (kind "dataset") for the datasets touched by `changedPaths` (written or deleted paths). A
 * `data/<name>/` folder whose files are all deleted is fine (the dataset is gone).
 */
export async function checkDatasets(_read: ReadCandidate, _changedPaths: string[]): Promise<WriteError[]> {
  throw new Error("not implemented");
}
