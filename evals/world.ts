// Fixtures for the capability evals: the fixture servers on free ports and the results file in the work dir.
import { copyFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { parquetReadObjects } from "hyparquet";
import { PORT_RANGE } from "../core/contracts.ts";
import { startFixtures } from "../fixtures/serve.ts";
import type { EvalWorld } from "./types.ts";

export const RESULTS_DIR = join(import.meta.dir, "../fixtures/datasets/results");

/** A free port outside Magic's app range (41000-41999), which the net driver refuses. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => resolve(p));
      });
    });
    if (port < PORT_RANGE.from || port > PORT_RANGE.to) return port;
  }
}

/** The news site and the weather API: `siteUrl`, `siteHost`, `apiUrl`, `apiHost` (host:port, a grant item). */
export async function fixtureWorld(): Promise<EvalWorld> {
  const fx = startFixtures({ sitePort: await freePort(), apiPort: await freePort() });
  return {
    vars: {
      siteUrl: fx.siteUrl,
      siteHost: new URL(fx.siteUrl).host,
      apiUrl: fx.apiUrl,
      apiHost: new URL(fx.apiUrl).host,
    },
    stop: () => fx.stop(),
  };
}

/** Puts a version of results.parquet at `<dir>/results.parquet`. */
export const putResults = (dir: string, version: "v1" | "v2"): string => {
  const path = join(dir, "results.parquet");
  copyFileSync(join(RESULTS_DIR, version, "results.parquet"), path);
  return path;
};

/** Rows and mean score of a version of the results, four decimals: what an app over the file should show. */
export async function resultsFigures(version: "v1" | "v2"): Promise<{ rows: number; avg: string }> {
  const file = Bun.file(join(RESULTS_DIR, version, "results.parquet"));
  const rows = (await parquetReadObjects({ file: await file.arrayBuffer() })) as { score: number }[];
  const avg = rows.reduce((a, r) => a + r.score, 0) / rows.length;
  return { rows: rows.length, avg: avg.toFixed(4) };
}
