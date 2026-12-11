import { describe, expect, test } from "bun:test";
import type { GrantItem } from "../core/contracts.ts";
import {
  buildDecisions,
  type Decision,
  type GrantRequest,
  GrantSheets,
  helperDecision,
  helperOutcome,
  type SheetModel,
  sheetFrame,
  sheetModel,
  sheetRoute,
  touchIdReason,
} from "./grant-sheet.ts";

const net: GrantItem = {
  driver: "net",
  item: "api.example.com",
  text: "Reach api.example.com",
  sensitive: false,
};
const notes: GrantItem = {
  driver: "notifications",
  item: "notifications",
  text: "Show notifications",
  sensitive: false,
};
const file: GrantItem = {
  driver: "files",
  item: "read+watch:/Users/me/work/r.parquet",
  text: "Read and watch ~/work/r.parquet",
  sensitive: true,
};
const req = (id: number, items: GrantItem[] = [net, notes, file], name = "weather"): GrantRequest => ({
  event: "grant.request",
  id,
  app: { name, id: `id-${name}`, title: "Weather" },
  items,
});
const SHEET = "00000000-0000-4000-8000-000000000001";

describe("sheetModel", () => {
  test("titles the sheet '<App title> wants to…' and makes one row per item keyed by grantKey", () => {
    const m = sheetModel(req(3), SHEET);
    expect(m.title).toBe("Weather wants to…");
    expect(m.id).toBe(3);
    expect(m.sheet).toBe(SHEET);
    expect(m.rows.map((r) => [r.key, r.text, r.sensitive])).toEqual([
      ["net:api.example.com", "Reach api.example.com", false],
      ["notifications:notifications", "Show notifications", false],
      ["files:read+watch:/Users/me/work/r.parquet", "Read and watch ~/work/r.parquet", true],
    ]);
  });

  test("each sheet gets its own random id", () => {
    expect(sheetModel(req(1)).sheet).not.toBe(sheetModel(req(1)).sheet);
  });
});

describe("helper result → decision", () => {
  test("only exit 0 allows, with touchId; failure, cancel, unavailable, a kill or a crash decide nothing", () => {
    expect(helperDecision(file, 0)).toEqual({ driver: "files", item: file.item, allow: true, touchId: true });
    for (const code of [1, 2, 3, 137, null]) expect(helperDecision(file, code)).toBeUndefined();
  });

  test("outcomes name the exit codes for reports", () => {
    expect([0, 1, 2, 9, null].map(helperOutcome)).toEqual(["ok", "failed", "unavailable", "error", "error"]);
  });

  test("the prompt's reason names the app and the item", () => {
    expect(touchIdReason("Weather", file)).toBe("allow Weather to read and watch ~/work/r.parquet");
  });
});

describe("buildDecisions", () => {
  const all = {
    "net:api.example.com": "allow",
    "notifications:notifications": "deny",
    [`files:${file.item}`]: "allow",
  } as const;

  test("clicks become decisions; Touch ID runs only for sensitive allows and decides them", async () => {
    const asked: string[] = [];
    const ok = await buildDecisions(sheetModel(req(1)), all, async (r) => {
      asked.push(r);
      return 0;
    });
    expect(asked).toEqual(["allow Weather to read and watch ~/work/r.parquet"]);
    expect(ok).toEqual([
      { driver: "net", item: "api.example.com", allow: true },
      { driver: "notifications", item: "notifications", allow: false },
      { driver: "files", item: file.item, allow: true, touchId: true },
    ]);
  });

  test("a cancelled, failed or unavailable Touch ID leaves that item undecided (pending), not denied", async () => {
    for (const confirm of [async () => 1, async () => 2, async () => Promise.reject(new Error("spawn"))]) {
      const d = await buildDecisions(sheetModel(req(1)), all, confirm);
      expect(d).toEqual([
        { driver: "net", item: "api.example.com", allow: true },
        { driver: "notifications", item: "notifications", allow: false },
      ]);
    }
  });

  test("a denied sensitive item never asks for Touch ID; rows without a click and unknown keys give nothing", async () => {
    let asked = 0;
    const d = await buildDecisions(
      sheetModel(req(1)),
      {
        [`files:${file.item}`]: "deny",
        "net:evil.example": "allow",
        "net:api.example.com": "maybe" as never,
      },
      async () => {
        asked++;
        return 0;
      },
    );
    expect(asked).toBe(0);
    expect(d).toEqual([{ driver: "files", item: file.item, allow: false }]);
  });
});

describe("sheetFrame", () => {
  const screen = { x: 0, y: 0, width: 1440, height: 900 };

  test("over the app's window: centered horizontally, just below its title bar", () => {
    const f = sheetFrame({ x: 200, y: 100, width: 800, height: 600 }, [screen], 2);
    expect(f.x + f.width / 2).toBe(600);
    expect(f.y).toBe(128);
    expect(f.width).toBe(440);
  });

  test("centered on the first screen when the app has no window", () => {
    const f = sheetFrame(undefined, [{ x: 0, y: 0, width: 1000, height: 800 }, screen], 1);
    expect(f.x + f.width / 2).toBe(500);
    expect(f.y + f.height / 2).toBe(400);
  });

  test("kept on the screen the app's window is on; more rows make it taller, up to a cap", () => {
    const second = { x: 1440, y: 0, width: 1000, height: 700 };
    const f = sheetFrame({ x: 2100, y: 450, width: 300, height: 200 }, [screen, second], 3);
    expect(f.x + f.width).toBeLessThanOrEqual(2440);
    expect(f.y + f.height).toBeLessThanOrEqual(700);
    expect(f.x).toBeGreaterThanOrEqual(1440);
    expect(sheetFrame(undefined, [screen], 3).height).toBeGreaterThan(
      sheetFrame(undefined, [screen], 1).height,
    );
    expect(sheetFrame(undefined, [screen], 50).height).toBe(560);
  });
});

function harness(confirmCode: number | null = 0) {
  const opened: SheetModel[] = [];
  const closed: string[] = [];
  const answers: { id: number; decisions: Decision[] }[] = [];
  const how: string[] = [];
  const sheets = new GrantSheets({
    open(model) {
      opened.push(model);
      return {
        close: () => {
          closed.push(model.sheet);
          // a real window fires its close event when closed programmatically, too
          void sheets.closed(model.sheet);
        },
      };
    },
    answer: async (p) => void answers.push(p),
    confirm: async () => confirmCode,
    answered: (_m, _d, h) => void how.push(h),
  });
  return { sheets, opened, closed, answers, how };
}

describe("GrantSheets", () => {
  test("Done sends grant.answer with the request id and the decisions, then closes the sheet", async () => {
    const h = harness();
    const m = h.sheets.show(req(5));
    const d = await h.sheets.done(m.sheet, {
      "net:api.example.com": "allow",
      "notifications:notifications": "deny",
    });
    expect(h.answers).toEqual([{ id: 5, decisions: d as Decision[] }]);
    expect(d).toHaveLength(2);
    expect(h.closed).toEqual([m.sheet]);
    expect(h.how).toEqual(["done"]);
    expect(h.sheets.forApp("weather")).toBeUndefined();
  });

  test("closing without Done answers with no decisions (all stay pending), once", async () => {
    const h = harness();
    const m = h.sheets.show(req(6));
    expect(await h.sheets.closed(m.sheet)).toBe(true);
    expect(await h.sheets.closed(m.sheet)).toBe(false);
    expect(h.answers).toEqual([{ id: 6, decisions: [] }]);
    expect(h.how).toEqual(["closed"]);
  });

  test("Done after a cancelled Touch ID still answers (without that item), closes the sheet, how = done", async () => {
    const h = harness(1);
    const m = h.sheets.show(req(7));
    await h.sheets.done(m.sheet, { [`files:${file.item}`]: "allow", "net:api.example.com": "allow" });
    expect(h.answers).toEqual([
      { id: 7, decisions: [{ driver: "net", item: "api.example.com", allow: true }] },
    ]);
    expect(h.closed).toEqual([m.sheet]);
    expect(h.how).toEqual(["done"]);
  });

  test("a newer request for the same app replaces the open sheet without answering the old one", async () => {
    const h = harness();
    const first = h.sheets.show(req(1));
    const second = h.sheets.show(req(2, [net]));
    expect(h.closed).toEqual([first.sheet]);
    expect(h.answers).toEqual([]);
    expect(h.sheets.forApp("weather")?.id).toBe(2);
    expect(h.sheets.model(first.sheet)).toBeUndefined();
    expect(await h.sheets.done(first.sheet, { "net:api.example.com": "allow" })).toBeUndefined();
    await h.sheets.done(second.sheet, { "net:api.example.com": "allow" });
    expect(h.answers.map((a) => a.id)).toEqual([2]);
    expect(h.sheets.shown).toBe(2);
  });

  test("sheets of different apps live side by side", () => {
    const h = harness();
    h.sheets.show(req(1, [net], "a"));
    h.sheets.show(req(2, [net], "b"));
    expect(h.closed).toEqual([]);
    expect([h.sheets.forApp("a")?.id, h.sheets.forApp("b")?.id]).toEqual([1, 2]);
  });

  test("Done twice answers once", async () => {
    const h = harness();
    const m = h.sheets.show(req(8));
    await Promise.all([
      h.sheets.done(m.sheet, { "net:api.example.com": "allow" }),
      h.sheets.done(m.sheet, { "net:api.example.com": "deny" }),
    ]);
    expect(h.answers).toHaveLength(1);
  });
});

describe("sheetRoute", () => {
  test("serves the page and model of an open sheet; Done posts the choices", async () => {
    const h = harness();
    const m = h.sheets.show(req(9), SHEET);
    const page = await sheetRoute(h.sheets, "<html>", "GET", `/${SHEET}`, async () => ({}));
    expect(await page.text()).toBe("<html>");
    const model = (await (
      await sheetRoute(h.sheets, "", "GET", `/${SHEET}/model`, async () => ({}))
    ).json()) as {
      title: string;
    };
    expect(model.title).toBe(m.title);
    const done = await sheetRoute(h.sheets, "", "POST", `/${SHEET}/done`, async () => ({
      choices: { "net:api.example.com": "allow" },
    }));
    expect(done.status).toBe(200);
    await Bun.sleep(0);
    expect(h.answers).toEqual([
      { id: 9, decisions: [{ driver: "net", item: "api.example.com", allow: true }] },
    ]);
  });

  test("an unknown or answered sheet is 404; a bad body is 400", async () => {
    const h = harness();
    h.sheets.show(req(10), SHEET);
    const other = "00000000-0000-4000-8000-000000000002";
    expect((await sheetRoute(h.sheets, "", "GET", `/${other}/model`, async () => ({}))).status).toBe(404);
    expect((await sheetRoute(h.sheets, "", "GET", "/nope", async () => ({}))).status).toBe(404);
    const bad = await sheetRoute(h.sheets, "", "POST", `/${SHEET}/done`, async () => {
      throw new Error("json");
    });
    expect(bad.status).toBe(400);
    await h.sheets.closed(SHEET);
    expect((await sheetRoute(h.sheets, "", "GET", `/${SHEET}`, async () => ({}))).status).toBe(404);
  });
});
