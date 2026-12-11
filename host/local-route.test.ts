import { describe, expect, test } from "bun:test";
import type { GrantItem } from "../core/contracts.ts";
import { type GrantRequest, GrantSheets, sheetRoute } from "./grant-sheet.ts";
import { guarded, routePath } from "./local-route.ts";
import { Permissions, permissionsRoute } from "./permissions.ts";

const TOKEN = "11111111-1111-4111-8111-111111111111";
const SHEET = "00000000-0000-4000-8000-000000000001";
const HOST = "http://127.0.0.1:50123";
const net: GrantItem = {
  driver: "net",
  item: "api.example.com",
  text: "Reach api.example.com",
  sensitive: false,
};
const ev: GrantRequest = {
  event: "grant.request",
  id: 4,
  app: { name: "weather", id: "id-weather", title: "Weather" },
  items: [net],
};

const req = (path: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  new Request(`${HOST}${path}`, {
    method: o.method ?? "GET",
    headers: { "content-type": "application/json", ...o.headers },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });

describe("routePath", () => {
  test("the token must be the whole first path segment", () => {
    expect(routePath(req(`/${TOKEN}`), TOKEN)).toBe("/");
    expect(routePath(req(`/${TOKEN}/model`), TOKEN)).toBe("/model");
    for (const p of [
      "/",
      "/model",
      `/${TOKEN}x/model`,
      `/x/${TOKEN}/model`,
      "/22222222-2222-4222-8222-222222222222/",
    ])
      expect(routePath(req(p), TOKEN)).toBeUndefined();
  });

  test("a request from another origin (an app's page) is refused even with the token", () => {
    expect(routePath(req(`/${TOKEN}/`, { headers: { origin: HOST } }), TOKEN)).toBe("/");
    expect(routePath(req(`/${TOKEN}/`, { headers: { "sec-fetch-site": "same-origin" } }), TOKEN)).toBe("/");
    for (const headers of [
      { origin: "http://127.0.0.1:41003" },
      { origin: "null" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "cross-site" },
    ] as Record<string, string>[])
      expect(routePath(req(`/${TOKEN}/`, { headers }), TOKEN)).toBeUndefined();
  });
});

describe("the grant sheet's server", () => {
  const setup = () => {
    const answers: unknown[] = [];
    const sheets = new GrantSheets({
      open: () => ({ close() {} }),
      answer: async (p) => void answers.push(p),
      confirm: async () => 0,
    });
    sheets.show(ev, SHEET);
    const fetch = guarded(TOKEN, (r, path) => sheetRoute(sheets, "<html>", r.method, path, () => r.json()));
    return { fetch, answers };
  };
  const done = { method: "POST", body: { choices: { "net:api.example.com": "allow" } } };

  test("answers Done from its own page", async () => {
    const { fetch, answers } = setup();
    const r = await fetch(req(`/${TOKEN}/${SHEET}/done`, { ...done, headers: { origin: HOST } }));
    expect(r.status).toBe(200);
    await Bun.sleep(0);
    expect(answers).toHaveLength(1);
  });

  test("refuses Done with a wrong token, or from an app's origin, and sends nothing", async () => {
    const { fetch, answers } = setup();
    const wrong = "22222222-2222-4222-8222-222222222222";
    for (const r of [
      req(`/${wrong}/${SHEET}/done`, done),
      req(`/${SHEET}/done`, done),
      req(`/${TOKEN}/${SHEET}/done`, { ...done, headers: { origin: "http://127.0.0.1:41003" } }),
      req(`/${TOKEN}/${SHEET}/done`, { ...done, headers: { "sec-fetch-site": "cross-site" } }),
    ])
      expect((await fetch(r)).status).toBe(404);
    await Bun.sleep(0);
    expect(answers).toEqual([]);
  });
});

describe("the Permissions window's server", () => {
  const setup = () => {
    const calls: [string, unknown][] = [];
    const p = new Permissions({
      request: (async (m: string, x: unknown) => {
        calls.push([m, x]);
        if (m === "grants.list")
          return [
            { name: "weather", id: "id-weather", title: "Weather", items: [{ ...net, state: "allowed" }] },
          ];
        if (m === "audit.list") return [];
        return null;
      }) as never,
      confirm: async () => 0,
    });
    const fetch = guarded(TOKEN, (r, path, url) =>
      permissionsRoute(p, "<html>", r.method, path, () => r.json(), url.searchParams),
    );
    return { fetch, calls };
  };
  const revoke = {
    method: "POST",
    body: { app: "weather", driver: "net", item: "api.example.com", action: "revoke" },
  };
  const sets = (calls: [string, unknown][]) => calls.filter(([m]) => m === "grant.set");

  test("a revoke from its own page reaches the core", async () => {
    const { fetch, calls } = setup();
    expect((await fetch(req(`/${TOKEN}/act`, revoke))).status).toBe(200);
    expect(sets(calls)).toHaveLength(1);
  });

  test("refuses a change with a wrong token, or from an app's origin, and changes nothing", async () => {
    const { fetch, calls } = setup();
    for (const r of [
      req("/22222222-2222-4222-8222-222222222222/act", revoke),
      req("/act", revoke),
      req(`/${TOKEN}/act`, { ...revoke, headers: { origin: "http://127.0.0.1:41003" } }),
      req(`/${TOKEN}/act`, { ...revoke, headers: { "sec-fetch-site": "cross-site" } }),
    ])
      expect((await fetch(r)).status).toBe(404);
    expect(sets(calls)).toEqual([]);
  });
});
