// Generates the results fixture (task F): about 1,000 benchmark runs in a Parquet file, v1 and v2. v2 keeps the
// same rows but changes most scores, so a reload of a live-linked table is visible. Offline and seeded.
// Run from the repo root: `bun fixtures/datasets/results/make.ts`. It rewrites v1/ and v2/ next to this file;
// the test in fixtures/fixtures.test.ts fails if the committed files differ from a fresh run.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parquetWriteBuffer } from "hyparquet-writer";
import { mulberry32, pick } from "../../rng.ts";

export type ResultRow = {
  run_id: string;
  model: string;
  task: string;
  score: number;
  latency_ms: number;
  ts: string;
};

export const ROW_COUNT = 1000;
const MODELS = ["alpha-7b", "beta-13b", "gamma-70b", "delta-small"] as const;
const TASKS = ["summarize", "extract", "classify", "translate", "qa"] as const;

const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function makeV1(): ResultRow[] {
  const rnd = mulberry32(11);
  return Array.from({ length: ROW_COUNT }, (_, i) => {
    const minute = Math.floor(rnd() * 30 * 24 * 60);
    const ts = new Date(Date.UTC(2026, 10, 1) + minute * 60_000).toISOString().replace(".000Z", "Z");
    return {
      run_id: `run-${String(i + 1).padStart(4, "0")}`,
      model: pick(rnd, MODELS),
      task: pick(rnd, TASKS),
      score: round4(rnd()),
      latency_ms: 20 + Math.floor(rnd() * 3980),
      ts,
    };
  });
}

/** v2 keeps v1's rows and changes every score by up to 0.15, clamped to [0, 1]. */
export function makeV2(v1: readonly ResultRow[]): ResultRow[] {
  const rnd = mulberry32(12);
  return v1.map((r) => ({ ...r, score: round4(clamp01(r.score + (rnd() * 0.3 - 0.15))) }));
}

export function toParquet(rows: readonly ResultRow[]): Uint8Array {
  return new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        { name: "run_id", data: rows.map((r) => r.run_id), type: "STRING" },
        { name: "model", data: rows.map((r) => r.model), type: "STRING" },
        { name: "task", data: rows.map((r) => r.task), type: "STRING" },
        { name: "score", data: rows.map((r) => r.score), type: "DOUBLE" },
        { name: "latency_ms", data: rows.map((r) => r.latency_ms), type: "INT32" },
        { name: "ts", data: rows.map((r) => r.ts), type: "STRING" },
      ],
      createdBy: "magic fixtures",
    }),
  );
}

/** Writes `v1/results.parquet` and `v2/results.parquet` under `outDir`, replacing whatever was there. */
export function generate(outDir: string): void {
  const v1 = makeV1();
  const versions: [string, ResultRow[]][] = [
    ["v1", v1],
    ["v2", makeV2(v1)],
  ];
  for (const [version, rows] of versions) {
    rmSync(join(outDir, version), { recursive: true, force: true });
    mkdirSync(join(outDir, version), { recursive: true });
    writeFileSync(join(outDir, version, "results.parquet"), toParquet(rows));
  }
}

if (import.meta.main) {
  generate(import.meta.dir);
  console.log(`wrote ${join(import.meta.dir, "v1", "results.parquet")} and v2`);
}
