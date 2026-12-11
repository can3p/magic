// The harness end to end with scripted drivers: a real core, a real browser page per window, the recorder
// and the checks. No model runs here.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  test("both evals are found", () => {
    expect(evalIds()).toEqual(["pomodoro", "trip"]);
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
