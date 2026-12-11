// Scenario 1: "Make me a pomodoro timer." One prompt; the app must exist, open, show a 25:00 display and a
// start control, and count down when started.
import type { EvalDef } from "../types.ts";

const CLOCK = /\b(\d{1,2}):(\d{2})\b/;
const seconds = (text: string): number | undefined => {
  const m = text.match(CLOCK);
  return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
};

export const evalDef: EvalDef = {
  id: "pomodoro",
  title: "Scenario 1: a pomodoro timer",
  prompts: ["Make me a pomodoro timer."],
  async check(ctx) {
    const notes: string[] = [];
    const apps = await ctx.apps();
    const name = apps[0];
    if (!name) return { ok: false, notes: ["no app was created"] };
    notes.push(`app ${name}`);
    if (!ctx.opened.includes(name)) return { ok: false, notes: [...notes, "its window never opened"] };
    const snap = async () => {
      const r = (await ctx.call("app_snapshot", { name })) as { open: boolean; snapshot?: string };
      return r.snapshot ?? "";
    };
    // 25:00 may show in any snapshot the agent's own calls returned: by the time of the check it may have
    // left the timer running or on a break.
    const seen = ctx.turns.some((t) =>
      t.toolCalls.some((c) => typeof c.snapshot === "string" && c.snapshot.includes("25:00")),
    );
    const before = await snap();
    if (!seen && !before.includes("25:00"))
      return { ok: false, notes: [...notes, "no 25:00 display in any snapshot"] };
    const was = seconds(before);
    if (was === undefined) return { ok: false, notes: [...notes, "no clock in the live snapshot"] };
    // Already counting down (the agent left it running)? Otherwise start it.
    await new Promise((r) => setTimeout(r, 1600));
    const still = seconds(await snap());
    let after = still;
    if (still === undefined || still >= was) {
      const page = await ctx.page(name);
      const start = page.getByRole("button", { name: /start|begin|play|resume/i }).first();
      if ((await start.count()) === 0)
        return { ok: false, notes: [...notes, "no start control in the snapshot"] };
      await start.click();
      await page.waitForTimeout(2600);
      after = seconds(await snap());
    }
    if (after === undefined || after >= was) {
      return { ok: false, notes: [...notes, `time did not go down (${was} -> ${after})`] };
    }
    notes.push(`time went ${was}s -> ${after}s after start`);
    return { ok: true, notes };
  },
};
