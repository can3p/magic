// The harness end to end with scripted drivers: a real core, a real browser page per window, the recorder
// and the checks. No model runs here.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageOf } from "../fixtures/site/posts.ts";
import { toolCall } from "./calls.ts";
import { tripSource } from "./drivers/fake.ts";
import { buildLib } from "./host.ts";
import {
  changeLine,
  DEFAULT_MODEL,
  DRIVERS,
  evalIds,
  loadEval,
  readBaseline,
  runEval,
  summaryLine,
  writeResult,
} from "./run.ts";
import type { DriverFactory, EvalRecord } from "./types.ts";

let libDir = "";
const out: string[] = [];
beforeAll(async () => {
  libDir = mkdtempSync(join(tmpdir(), "magic-eval-test-lib-"));
  out.push(libDir);
  await buildLib(libDir);
}, 60000);
afterAll(() => {
  for (const d of out) rmSync(d, { recursive: true, force: true });
});

const run = async (id: string, driver = "fake"): Promise<EvalRecord> =>
  runEval(await loadEval(id), { driver, model: DEFAULT_MODEL, libDir });

describe("the evals, with the fake driver", () => {
  test("every eval is found", () => {
    expect(evalIds()).toEqual(["explore-results", "pomodoro", "trip", "weather", "wrap-site"]);
  });

  test("pomodoro passes and the record has its fields", async () => {
    const r = await run("pomodoro");
    expect(r.notes.join("\n")).toContain("time went");
    expect(r.ok).toBe(true);
    expect(r.driver).toBe("fake");
    expect(r.turns).toHaveLength(1);
    expect(r.turns[0]?.toolCalls.map((c) => c.name)).toEqual(["read_resource", "app_create"]);
    expect(r.turns[0]?.toolCalls[1]).toMatchObject({ ok: true, saved: true, errors: 0 });
    expect(r.totals.toolCalls).toBe(2);
    expect(r.totals.tokens.input).toBe(100);
    expect(r.totals.seconds).toBeGreaterThan(0);
    expect(summaryLine(r)).toMatch(/^pomodoro ok {2}calls 2 {2}tokens 100 in 50 out {2}\$0\.0000 {2}\d/);
  }, 60000);

  test("trip: eleven turns of saved writes, both seeded trips survive", async () => {
    const r = await run("trip");
    expect(r.notes.join("\n")).toContain("both seeded trips survive");
    expect(r.ok).toBe(true);
    expect(r.turns).toHaveLength(11);
    const writes = r.turns
      .flatMap((t) => t.toolCalls)
      .filter((c) => c.name === "app_write" || c.name === "app_create");
    expect(writes).toHaveLength(11);
    expect(writes.every((c) => c.saved === true && c.errors === 0)).toBe(true);
  }, 120000);

  test("each fake version of the trip planner is different, so every turn really changes the app", () => {
    const versions = new Set(Array.from({ length: 11 }, (_, i) => tripSource(i)));
    expect(versions.size).toBe(11);
  });
});

describe("the capability evals, with the fake driver", () => {
  test("wrap-site: the host is requested, the sheet allowed, the headlines shown and audited", async () => {
    const r = await run("wrap-site");
    expect(r.notes.join("\n")).toContain("headlines shown");
    expect(r.ok).toBe(true);
    expect(r.notes.some((n) => /^net 127\.0\.0\.1:\d+ allowed$/.test(n))).toBe(true);
    expect(r.notes.some((n) => n.startsWith("audited: "))).toBe(true);
  }, 90000);

  test("explore-results: the app follows the rerun from v1 to v2 figures", async () => {
    const r = await run("explore-results");
    expect(r.notes.join("\n")).toContain("followed the rerun");
    expect(r.ok).toBe(true);
    expect(r.turns).toHaveLength(2);
    expect(r.notes.some((n) => n.startsWith("files read+watch:"))).toBe(true);
  }, 90000);

  test("weather: three cities with live figures, three audited calls", async () => {
    const r = await run("weather");
    expect(r.notes.join("\n")).toContain("all 3 cities show their live temperature");
    expect(r.ok).toBe(true);
  }, 90000);
});

/** A driver that builds one app from `main` and, when given, requests `capabilities` the way an agent does. */
const buildsApp =
  (name: string, main: string, capabilities?: object): DriverFactory =>
  (env) => ({
    name: "mutant",
    async turn(prompt) {
      const files = [{ path: "main.tsx", content: main }];
      const calls = [await env.mcp.call("app_create", { name, title: name, files })];
      if (capabilities) {
        const json = JSON.stringify({ name, title: name, capabilities });
        calls.push(await env.mcp.call("app_write", { name, files: [{ path: "app.json", content: json }] }));
      }
      return {
        prompt,
        toolCalls: calls.map((c) => toolCall("app_write", {}, c.isError, c.text)),
        tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
        costUsd: 0,
        numTurns: 1,
        ms: 1,
        text: "",
      };
    },
    async close() {},
  });

const mutant = async (id: string, factory: DriverFactory): Promise<EvalRecord> => {
  DRIVERS.mutant = factory;
  try {
    return await run(id, "mutant");
  } finally {
    delete DRIVERS.mutant;
  }
};

describe("the checks fail when the behavior breaks", () => {
  test("pomodoro: a timer that does not count down fails", async () => {
    const still: DriverFactory = (env) => ({
      name: "still",
      async turn(prompt) {
        const r = await env.mcp.call("app_create", {
          name: "still",
          title: "Still",
          files: [
            {
              path: "main.tsx",
              content: `import { Button, Page, Text, render } from "magic";
render(() => <Page title="Still"><Text>25:00</Text><Button>Start</Button></Page>);`,
            },
          ],
        });
        return {
          prompt,
          toolCalls: [toolCall("app_create", {}, r.isError, r.text)],
          tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
          costUsd: 0,
          numTurns: 1,
          ms: 1,
          text: "",
        };
      },
      async close() {},
    });
    DRIVERS.still = still;
    try {
      const r = await run("pomodoro", "still");
      expect(r.ok).toBe(false);
      expect(r.notes.join("\n")).toContain("did not go down");
    } finally {
      delete DRIVERS.still;
    }
  }, 60000);

  test("weather: an app with hard-coded numbers and no net request fails", async () => {
    const hardCoded = `import { Page, render, Stack, Text } from "magic";
render(() => <Page title="Weather"><Stack><Text>Amsterdam: 10 C</Text><Text>Lisbon: 15 C</Text><Text>Oslo: 3 C</Text></Stack></Page>);`;
    const r = await mutant("weather", buildsApp("weather", hardCoded));
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toContain("does not request net");
  }, 90000);

  test("wrap-site: an app that requests the host but copies the headlines into its source fails", async () => {
    const titles = pageOf(1).map((p) => p.title);
    const copied = `import { Page, render, Stack, Text } from "magic";
render(() => <Page title="News"><Stack>{${JSON.stringify(titles)}.map((t) => <Text>{t}</Text>)}</Stack></Page>);`;
    const r = await mutant("wrap-site", (env) =>
      buildsApp("news", copied, { net: [env.vars.siteHost] })(env),
    );
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toContain("copied into the app's source");
  }, 90000);

  test("explore-results: an app that does not follow the file fails", async () => {
    const frozen = `import { Page, render, Stack, Text } from "magic";
render(() => <Page title="Results"><Stack><Text>Runs: 1000</Text></Stack></Page>);`;
    const r = await mutant("explore-results", (env) =>
      buildsApp("explorer", frozen, { files: [{ path: env.vars.results, watch: true, as: "results" }] })(env),
    );
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toContain("never showed in the window");
  }, 90000);

  test("trip: a seeded trip that is changed fails the check", async () => {
    const def = await loadEval("trip");
    const broken = {
      ...def,
      prompts: def.prompts.slice(0, 2),
      afterTurn: async (ctx: Parameters<NonNullable<typeof def.afterTurn>>[0], i: number) => {
        await def.afterTurn?.(ctx, i);
        if (i === 1) await ctx.putDoc((await ctx.apps())[0] ?? "", "trips", "seed-kyoto", { name: "Oops" });
      },
    };
    const r = await runEval(broken, { driver: "fake", model: DEFAULT_MODEL, libDir });
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toContain("seed-kyoto was changed");
  }, 60000);

  test("a driver that fails a turn fails the eval with its error", async () => {
    DRIVERS.broken = () => ({
      name: "broken",
      turn: async (prompt) => ({
        prompt,
        toolCalls: [],
        tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
        costUsd: 0,
        numTurns: 0,
        ms: 1,
        text: "",
        error: "boom",
      }),
      close: async () => {},
    });
    try {
      const r = await run("pomodoro", "broken");
      expect(r.ok).toBe(false);
      expect(r.notes[0]).toContain("boom");
    } finally {
      delete DRIVERS.broken;
    }
  }, 60000);
});

describe("results and baseline", () => {
  test("writeResult names the file by time, driver and model; changeLine compares with a baseline", async () => {
    const r = await run("pomodoro");
    const dir = mkdtempSync(join(tmpdir(), "magic-eval-results-"));
    out.push(dir);
    const path = writeResult(
      { time: "2026-01-02T03:04:05.000Z", driver: "fake", model: "m", records: [r] },
      dir,
    );
    expect(path).toBe(join(dir, "2026-01-02T03-04-05-000Z-fake-m.json"));
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).records[0].id).toBe("pomodoro");
    expect(readBaseline(join(dir, "none.json"))).toBeUndefined();
    const worse: EvalRecord = { ...r, ok: false, totals: { ...r.totals, toolCalls: r.totals.toolCalls + 3 } };
    expect(changeLine(worse, r)).toContain("now FAIL, calls +3");
  }, 60000);
});
