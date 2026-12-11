// Scenario 4: "explore this Parquet file". The agent builds an explorer over a file in the work dir, which the
// user allows (Touch ID, played by the eval host). Then the file is rerun (v2: same rows, other scores) and
// the app must follow without being rewritten.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { waitFor } from "../host.ts";
import type { EvalCtx, EvalDef } from "../types.ts";
import { putResults, RESULTS_DIR, resultsFigures } from "../world.ts";

/** What the window showed once the first version of the file was loaded; set by afterTurn, read by check. */
const before = new WeakMap<EvalCtx, { v1: boolean }>();

const snapshotOf = async (ctx: EvalCtx, name: string): Promise<string> =>
  ((await ctx.call("app_snapshot", { name })) as { snapshot?: string }).snapshot ?? "";

export const evalDef: EvalDef = {
  id: "explore-results",
  title: "Scenario 4: explore a Parquet file that is rerun",
  async setup({ workDir }) {
    return { vars: { results: putResults(workDir, "v1") } };
  },
  prompts: [
    "My pipeline wrote benchmark results to {{results}} (a Parquet file with run_id, model, task, score, latency_ms, ts). Build me an app to explore it: show the number of runs and the average score over all runs (four decimals), plus the average score for each model. The app must read the file itself and stay linked to it.",
    "I just reran the pipeline and the file changed. Check that the app shows the new numbers; change it only if it does not.",
  ],
  async afterTurn(ctx, index) {
    if (index !== 0) return;
    const name = (await ctx.apps())[0];
    if (!name) return;
    const v1 = await resultsFigures("v1");
    const seen = await waitFor(
      "the first figures",
      async () => (await snapshotOf(ctx, name)).includes(v1.avg),
      20000,
    )
      .then(() => true)
      .catch(() => false);
    before.set(ctx, { v1: seen });
    // The rerun: same path, new contents.
    copyFileSync(join(RESULTS_DIR, "v2", "results.parquet"), join(ctx.workDir, "results.parquet"));
  },
  async check(ctx) {
    const notes: string[] = [];
    const name = (await ctx.apps())[0];
    if (!name) return { ok: false, notes: ["no app was created"] };
    notes.push(`app ${name}`);
    if (!ctx.opened.includes(name)) return { ok: false, notes: [...notes, "its window never opened"] };
    const file = ctx.vars.results ?? "";
    const v1 = await resultsFigures("v1");
    const v2 = await resultsFigures("v2");

    const g = await ctx.grants(name);
    const item = g?.items.find((i) => i.driver === "files" && i.item.endsWith(`:${file}`));
    if (!item) return { ok: false, notes: [...notes, `app.json does not request ${file}`] };
    if (item.state !== "allowed") return { ok: false, notes: [...notes, `${file} is ${item.state}`] };
    notes.push(`files ${item.item} allowed`);

    if (!before.get(ctx)?.v1) {
      return { ok: false, notes: [...notes, `the first average ${v1.avg} never showed in the window`] };
    }
    notes.push(`first version showed ${v1.rows} runs, average ${v1.avg}`);
    const followed = await waitFor(
      "the new figures",
      async () => (await snapshotOf(ctx, name)).includes(v2.avg),
      20000,
    )
      .then(() => true)
      .catch(() => false);
    const snap = await snapshotOf(ctx, name);
    if (!followed) return { ok: false, notes: [...notes, `the average never became ${v2.avg}`] };
    if (snap.includes(v1.avg))
      return { ok: false, notes: [...notes, `still shows the old average ${v1.avg}`] };
    notes.push(`followed the rerun to average ${v2.avg}`);

    const errors = await ctx.pageErrors(name);
    if (errors.length > 0) return { ok: false, notes: [...notes, `page errors: ${errors[0]}`] };
    return { ok: true, notes };
  },
};
