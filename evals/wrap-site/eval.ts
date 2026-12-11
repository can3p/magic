// Scenario 2, data mode: "wrap this site". The agent builds an app over the fixture news site, asks for its
// host in app.json, and the user (the eval's host) allows the grant sheet. The app must show the site's real
// headlines, fetched through the broker, and not carry them in its source.
import { pageOf } from "../../fixtures/site/posts.ts";
import { waitFor } from "../host.ts";
import type { EvalDef } from "../types.ts";
import { fixtureWorld } from "../world.ts";

const PAGE1 = pageOf(1).map((p) => p.title);

export const evalDef: EvalDef = {
  id: "wrap-site",
  title: "Scenario 2: wrap a news site with a granted host",
  setup: fixtureWorld,
  prompts: [
    "Wrap the news site at {{siteUrl}}/ in an app: list the headlines of its front page, each with its points. The site has no API, only HTML pages; read them live, do not copy the headlines into the app.",
  ],
  async check(ctx) {
    const notes: string[] = [];
    const name = (await ctx.apps())[0];
    if (!name) return { ok: false, notes: ["no app was created"] };
    notes.push(`app ${name}`);
    if (!ctx.opened.includes(name)) return { ok: false, notes: [...notes, "its window never opened"] };
    const host = ctx.vars.siteHost ?? "";

    const g = await ctx.grants(name);
    const item = g?.items.find((i) => i.driver === "net" && i.item === host);
    if (!item) return { ok: false, notes: [...notes, `app.json does not request net ${host}`] };
    if (item.state !== "allowed") {
      return { ok: false, notes: [...notes, `net ${host} is ${item.state}, not allowed`] };
    }
    notes.push(`net ${host} allowed`);

    const snapshot = async () =>
      ((await ctx.call("app_snapshot", { name })) as { snapshot?: string }).snapshot ?? "";
    const shown = (s: string) => PAGE1.filter((t) => s.includes(t)).length;
    const seen = await waitFor("headlines in the window", async () => shown(await snapshot()) >= 10, 20000)
      .then(() => true)
      .catch(() => false);
    const count = shown(await snapshot());
    if (!seen) return { ok: false, notes: [...notes, `only ${count} of ${PAGE1.length} headlines shown`] };
    notes.push(`${count} of ${PAGE1.length} headlines shown`);

    const files = (await ctx.call("app_read", { name })) as { files?: { path: string }[] };
    const paths = (files.files ?? []).map((f) => f.path).filter((p) => /\.(tsx?|jsx?)$/.test(p));
    const read = (await ctx.call("app_read", { name, paths })) as { files?: { content?: string }[] };
    const source = (read.files ?? []).map((f) => f.content ?? "").join("\n");
    if (PAGE1.slice(0, 3).some((t) => source.includes(t))) {
      return { ok: false, notes: [...notes, "headlines are copied into the app's source"] };
    }

    const entry = (await ctx.audit(name)).find((e) => e.driver === "net" && e.outcome === "ok");
    if (!entry) return { ok: false, notes: [...notes, "no audited net call went through the broker"] };
    notes.push(`audited: ${entry.summary}`);

    const errors = await ctx.pageErrors(name);
    if (errors.length > 0) return { ok: false, notes: [...notes, `page errors: ${errors[0]}`] };
    return { ok: true, notes };
  },
};
