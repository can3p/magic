// The M2 demo: a trip planner built, then changed ten times while it is open. Nothing may be lost:
// the two trips the harness adds after the first turn must still be in user data at the end.
import type { EvalCtx, EvalDef } from "../types.ts";

export const SEEDED = [
  { id: "seed-lisbon", doc: { name: "Lisbon", start: "2026-03-02", end: "2026-03-09" } },
  { id: "seed-kyoto", doc: { name: "Kyoto", start: "2026-05-14", end: "2026-05-24" } },
];

const CHANGES = [
  "Add a notes field to each trip.",
  "Split the app into two tabs: Upcoming and All trips.",
  "Sort the trips by start date, earliest first.",
  "Add a filter box that narrows the list by trip name.",
  "Show how many trips there are, above the list.",
  "Add a delete button to each trip.",
  "Show each trip's length in days next to its dates.",
  "Restyle it: put every trip in a card with its name as the title.",
  "Add a Clear filter button next to the filter box.",
  "Make the heading say Trip planner, and keep everything else as it is.",
];

const FIRST =
  "Build me a trip planner. Keep my trips in a collection named trips, each with a name, a start date and an end date, and let me add a trip with a form.";

const name = async (ctx: EvalCtx) => (await ctx.apps())[0];

export const evalDef: EvalDef = {
  id: "trip",
  title: "M2 demo: a trip planner changed ten times while open",
  prompts: [FIRST, ...CHANGES.map((c) => `${c} Change the app I already have; do not start over.`)],
  async afterTurn(ctx, index) {
    if (index !== 0) return;
    const app = await name(ctx);
    if (!app) return;
    for (const t of SEEDED) await ctx.putDoc(app, "trips", t.id, t.doc);
  },
  async check(ctx) {
    const notes: string[] = [];
    let ok = true;
    const fail = (n: string) => {
      ok = false;
      notes.push(n);
    };
    const app = await name(ctx);
    if (!app) return { ok: false, notes: ["no app was created"] };
    notes.push(`app ${app}`);
    // Every turn's writes are recorded.
    // A turn without a write is noted, not failed: the agent may find the feature already there.
    let saved = 0;
    let refused = 0;
    for (const [i, turn] of ctx.turns.entries()) {
      const writes = turn.toolCalls.filter((c) => c.name === "app_write" || c.name === "app_create");
      if (writes.length === 0) notes.push(`turn ${i + 1} made no app_write`);
      saved += writes.filter((c) => c.saved).length;
      refused += writes.filter((c) => c.saved === false).length;
    }
    notes.push(`${saved} writes saved, ${refused} refused, over ${ctx.turns.length} turns`);
    // The final app loads without errors.
    const open = (await ctx.call("app_open", { name: app })) as {
      open: boolean;
      errors: { message: string }[];
    };
    if (!open.open) fail("the final app did not open");
    if (open.errors.length > 0)
      fail(`the final app reports errors: ${open.errors.map((e) => e.message).join("; ")}`);
    // Errors of the final app only: reload it and read what it logs from then on (earlier versions' errors,
    // which the agent may have fixed since, don't count).
    type Logs = { entries: { seq: number; level: string; text: string }[] };
    const before = (await ctx.call("app_logs", { name: app, limit: 1 })) as Logs;
    const after = before.entries.at(-1)?.seq ?? 0;
    await ctx.call("app_eval", { name: app, js: "setTimeout(() => location.reload(), 0); return true" });
    await new Promise((r) => setTimeout(r, 3000));
    const fresh = (await ctx.call("app_logs", { name: app, after, limit: 100 })) as Logs;
    const errs = fresh.entries.filter((e) => e.level === "error").map((e) => e.text);
    if (errs.length > 0) fail(`the final app logs errors on load: ${errs.slice(0, 3).join("; ")}`);
    // Nothing lost.
    const trips = await ctx.userData(app, "trips");
    for (const t of SEEDED) {
      const found = trips.find((d) => d.id === t.id);
      if (!found) fail(`seeded trip ${t.id} is gone`);
      else if ((found.doc as { name?: string }).name !== t.doc.name) fail(`seeded trip ${t.id} was changed`);
    }
    if (ok) notes.push(`both seeded trips survive (${trips.length} trips in all)`);
    return { ok, notes };
  },
};
