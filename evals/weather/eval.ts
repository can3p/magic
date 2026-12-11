// A keyless API app: weather for three cities from the fixture API. The agent has to read the API's shape
// from the prompt, ask for its host, and show the live figures, each fetched through the broker.
import { waitFor } from "../host.ts";
import type { EvalDef } from "../types.ts";
import { fixtureWorld } from "../world.ts";

const CITIES = ["Amsterdam", "Lisbon", "Oslo"];

type Forecast = { city: string; current: { tempC: number; condition: string } };

export const evalDef: EvalDef = {
  id: "weather",
  title: "Keyless API: weather for three cities",
  setup: fixtureWorld,
  prompts: [
    `Make a weather app for ${CITIES.join(", ")}. Use the keyless API at {{apiUrl}}: GET /forecast?city=<name> returns JSON { city, country, current: { tempC, condition }, days }. Show each city with its current temperature in C and its condition. Fetch live; do not hard-code the numbers.`,
  ],
  async check(ctx) {
    const notes: string[] = [];
    const name = (await ctx.apps())[0];
    if (!name) return { ok: false, notes: ["no app was created"] };
    notes.push(`app ${name}`);
    if (!ctx.opened.includes(name)) return { ok: false, notes: [...notes, "its window never opened"] };
    const host = ctx.vars.apiHost ?? "";
    const item = (await ctx.grants(name))?.items.find((i) => i.driver === "net" && i.item === host);
    if (!item) return { ok: false, notes: [...notes, `app.json does not request net ${host}`] };
    if (item.state !== "allowed") return { ok: false, notes: [...notes, `net ${host} is ${item.state}`] };

    const truth = await Promise.all(
      CITIES.map(
        async (c) => (await (await fetch(`${ctx.vars.apiUrl}/forecast?city=${c}`)).json()) as Forecast,
      ),
    );
    const snapshot = async () =>
      ((await ctx.call("app_snapshot", { name })) as { snapshot?: string }).snapshot ?? "";
    const missing = (s: string) =>
      truth.filter((f) => !s.includes(f.city) || !s.includes(String(f.current.tempC)));
    await waitFor("the forecasts", async () => missing(await snapshot()).length === 0, 20000).catch(() => {});
    const lacking = missing(await snapshot());
    if (lacking.length > 0) {
      return { ok: false, notes: [...notes, `no live figures for ${lacking.map((f) => f.city).join(", ")}`] };
    }
    notes.push(`all ${CITIES.length} cities show their live temperature`);

    const calls = (await ctx.audit(name)).filter((e) => e.driver === "net" && e.outcome === "ok");
    if (calls.length < CITIES.length) {
      return { ok: false, notes: [...notes, `${calls.length} audited net calls, expected ${CITIES.length}`] };
    }
    const errors = await ctx.pageErrors(name);
    if (errors.length > 0) return { ok: false, notes: [...notes, `page errors: ${errors[0]}`] };
    return { ok: true, notes };
  },
};
