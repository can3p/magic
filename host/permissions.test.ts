import { describe, expect, test } from "bun:test";
import type { AppGrants, AppSummary, AuditEntry, GrantStatus } from "../core/contracts.ts";
import { parseRevokeCommand } from "./ci-hooks.ts";
import {
  AUDIT_TAIL,
  actionsFor,
  grantBadge,
  Permissions,
  type PermissionsDeps,
  permissionsModel,
  permissionsRoute,
  stateLabel,
} from "./permissions.ts";

const net: GrantStatus = {
  driver: "net",
  item: "api.example.com",
  text: "Reach api.example.com",
  sensitive: false,
  state: "allowed",
  at: "2026-01-01T00:00:00Z",
};
const note: GrantStatus = {
  driver: "notifications",
  item: "notifications",
  text: "Show notifications",
  sensitive: false,
  state: "denied",
};
const file: GrantStatus = {
  driver: "files",
  item: "read+watch:/Users/me/r.parquet",
  text: "Read and watch ~/r.parquet",
  sensitive: true,
  state: "pending",
};
const weather: AppGrants = { name: "weather", id: "id-w", title: "Weather", items: [net, note, file] };
const entry = (seq: number, app = "weather"): AuditEntry => ({
  seq,
  ts: 1000 + seq,
  app,
  appId: `id-${app}`,
  driver: "net",
  method: "fetch",
  outcome: "ok",
  summary: `GET https://api.example.com/${seq}`,
});

type Call = [string, unknown];
function setup(exitCode: number | null = 0, grants: AppGrants[] = [weather], audit: AuditEntry[] = []) {
  const calls: Call[] = [];
  const reasons: string[] = [];
  const deps: PermissionsDeps = {
    request: (async (m: string, p: unknown) => {
      calls.push([m, p]);
      if (m === "grants.list") return grants;
      if (m === "audit.list") return audit;
      return null;
    }) as never,
    confirm: async (reason) => {
      reasons.push(reason);
      return exitCode;
    },
  };
  return { p: new Permissions(deps), calls, reasons };
}
const sets = (calls: Call[]) => calls.filter(([m]) => m === "grant.set");

describe("window model", () => {
  test("one row per item of every app, with its text and state label; Touch ID shown only for an allow it confirmed", () => {
    const m = permissionsModel([{ ...weather, items: [{ ...net, touchId: true }, note, file] }]);
    expect(m.apps).toHaveLength(1);
    expect(m.apps[0]?.rows.map((r) => [r.key, r.text, r.state, r.label, r.touchId])).toEqual([
      ["net:api.example.com", "Reach api.example.com", "allowed", "Allowed (Touch ID)", true],
      ["notifications:notifications", "Show notifications", "denied", "Denied", false],
      [
        "files:read+watch:/Users/me/r.parquet",
        "Read and watch ~/r.parquet",
        "pending",
        "Not decided yet",
        false,
      ],
    ]);
    expect(stateLabel({ state: "allowed" })).toBe("Allowed");
  });

  test("an app with no requested items is listed with no rows; apps keep the core's order", () => {
    const m = permissionsModel([{ name: "b", id: "2", title: "B", items: [] }, weather]);
    expect(m.apps.map((a) => [a.name, a.rows.length])).toEqual([
      ["b", 0],
      ["weather", 3],
    ]);
  });

  test("each state offers the buttons that change it: allowed Revoke/Forget, denied Allow/Forget, pending Allow/Revoke", () => {
    expect(actionsFor("allowed")).toEqual(["revoke", "forget"]);
    expect(actionsFor("denied")).toEqual(["allow", "forget"]);
    expect(actionsFor("pending")).toEqual(["allow", "revoke"]);
  });

  test("the audit tail is the app's entries as given (newest first), at most 100", () => {
    const many = Array.from({ length: 130 }, (_, i) => entry(130 - i));
    const m = permissionsModel([weather], { weather: many });
    expect(m.apps[0]?.audit).toHaveLength(AUDIT_TAIL);
    expect(m.apps[0]?.audit[0]).toEqual({
      seq: 130,
      ts: 1130,
      method: "fetch",
      driver: "net",
      summary: "GET https://api.example.com/130",
      outcome: "ok",
    });
  });
});

describe("load", () => {
  test("asks grants.list, then audit.list with the app and limit 100 for each app", async () => {
    const { p, calls } = setup(0, [weather, { ...weather, name: "clock", id: "id-c" }], [entry(1)]);
    const m = await p.load();
    expect(calls).toEqual([
      ["grants.list", {}],
      ["audit.list", { app: "weather", limit: 100 }],
      ["audit.list", { app: "clock", limit: 100 }],
    ]);
    expect(m.apps[0]?.audit).toHaveLength(1);
  });

  test("an audit.list that fails leaves that app's tail empty, not the window", async () => {
    const deps: PermissionsDeps = {
      request: (async (m: string) => {
        if (m === "audit.list") throw new Error("boom");
        return [weather];
      }) as never,
      confirm: async () => 0,
    };
    const m = await new Permissions(deps).load();
    expect(m.apps[0]?.rows).toHaveLength(3);
    expect(m.apps[0]?.audit).toEqual([]);
  });

  test("focus names the app to scroll to and its counter grows on each ask", async () => {
    const { p } = setup();
    expect((await p.load()).focusSeq).toBe(0);
    p.focus("weather");
    const a = await p.load();
    p.focus("weather");
    const b = await p.load();
    expect([a.focus, a.focusSeq, b.focusSeq]).toEqual(["weather", 1, 2]);
  });
});

describe("re-read on core events", () => {
  test("a burst of grants.changed and apps.changed makes exactly one grants.list re-read", async () => {
    const { p, calls } = setup();
    const list = () => calls.filter(([m]) => m === "grants.list").length;
    await p.current();
    expect(list()).toBe(1);
    await Promise.all([p.changed(), p.changed(), p.changed()]);
    expect(list()).toBe(2);
  });

  test("a waiting page gets the re-read model when an event arrives, and nothing re-reads without one", async () => {
    const { p, calls } = setup();
    const first = await p.current();
    const waiting = p.current(first.rev, 5000);
    await Promise.resolve();
    expect(calls.filter(([m]) => m === "grants.list")).toHaveLength(1);
    await p.changed();
    const next = await waiting;
    expect(next.rev).toBeGreaterThan(first.rev as number);
    expect(calls.filter(([m]) => m === "grants.list")).toHaveLength(2);
  });
});

describe("actions", () => {
  test("Allow asks Touch ID first, for a non-sensitive item too, and on exit 0 sends grant.set allowed with touchId", async () => {
    const { p, calls, reasons } = setup(0);
    const r = await p.act(weather, note, "allow");
    expect(r).toEqual({ done: true });
    expect(reasons).toEqual(["allow Weather to show notifications"]);
    expect(sets(calls)).toEqual([
      [
        "grant.set",
        { app: "weather", driver: "notifications", item: "notifications", state: "allowed", touchId: true },
      ],
    ]);
  });

  test.each([1, 2, null])("Allow with helper exit %p changes nothing", async (code) => {
    const { p, calls, reasons } = setup(code);
    const r = await p.act(weather, net, "allow");
    expect(r).toEqual({ done: false, reason: "touch-id" });
    expect(reasons).toHaveLength(1);
    expect(sets(calls)).toEqual([]);
  });

  test("a helper that throws is a failed confirmation", async () => {
    const { p, calls } = setup();
    const p2 = new Permissions({
      request: (async (m: string, x: unknown) => void calls.push([m, x])) as never,
      confirm: async () => {
        throw new Error("spawn");
      },
    });
    expect((await p2.act(weather, net, "allow")).done).toBe(false);
    expect(sets(calls)).toEqual([]);
  });

  test("Revoke sends grant.set denied and never asks Touch ID, even for a sensitive item", async () => {
    const { p, calls, reasons } = setup(1);
    expect(await p.act(weather, file, "revoke")).toEqual({ done: true });
    expect(reasons).toEqual([]);
    expect(sets(calls)).toEqual([
      ["grant.set", { app: "weather", driver: "files", item: file.item, state: "denied" }],
    ]);
  });

  test("Forget sends grant.set pending and never asks Touch ID", async () => {
    const { p, calls, reasons } = setup(1);
    await p.act(weather, net, "forget");
    expect(reasons).toEqual([]);
    expect(sets(calls)).toEqual([
      ["grant.set", { app: "weather", driver: "net", item: "api.example.com", state: "pending" }],
    ]);
  });

  test("a core error on grant.set is reported as not done", async () => {
    const p = new Permissions({
      request: (async () => {
        throw new Error("no such app");
      }) as never,
      confirm: async () => 0,
    });
    expect(await p.act(weather, net, "revoke")).toEqual({ done: false, reason: "error" });
  });

  test("actByKey uses the core's item text for the Touch ID reason, and refuses an unknown item or action", async () => {
    const { p, calls, reasons } = setup(0);
    expect((await p.actByKey("weather", "files", file.item, "allow")).done).toBe(true);
    expect(reasons).toEqual(["allow Weather to read and watch ~/r.parquet"]);
    expect(await p.actByKey("weather", "net", "evil.test", "allow")).toEqual({
      done: false,
      reason: "unknown",
    });
    expect(await p.actByKey("weather", "net", net.item, "delete")).toEqual({
      done: false,
      reason: "unknown",
    });
    expect(await p.actByKey("nope", "net", net.item, "revoke")).toEqual({ done: false, reason: "unknown" });
    expect(sets(calls)).toHaveLength(1);
  });
});

describe("route", () => {
  const html = "<html>perm</html>";
  const go = (p: Permissions, method: string, path: string, body: unknown = {}) =>
    permissionsRoute(p, html, method, path, async () => body);

  test("serves the page, the model, and acts on POST /act", async () => {
    const { p, calls } = setup(0);
    expect(await (await go(p, "GET", "/")).text()).toBe(html);
    const model = (await (await go(p, "GET", "/model")).json()) as { apps: unknown[] };
    expect(model.apps).toHaveLength(1);
    const res = await go(p, "POST", "/act", {
      app: "weather",
      driver: "net",
      item: net.item,
      action: "revoke",
    });
    expect(await res.json()).toEqual({ done: true });
    expect(sets(calls)).toHaveLength(1);
  });

  test("a malformed act is 400 and changes nothing; other paths are 404", async () => {
    const { p, calls } = setup(0);
    expect((await go(p, "POST", "/act", { app: "weather" })).status).toBe(400);
    expect((await go(p, "GET", "/act")).status).toBe(404);
    expect((await go(p, "GET", "/nope")).status).toBe(404);
    expect(sets(calls)).toEqual([]);
  });
});

describe("launcher badge", () => {
  const sum = (grants?: AppSummary["grants"]) => ({ grants });
  test("an app with pending items shows 'needs permission'", () => {
    expect(grantBadge(sum({ allowed: 1, denied: 0, pending: 2 }))).toBe("needs permission");
  });
  test("no badge when nothing is pending, or the app requests nothing", () => {
    expect(grantBadge(sum({ allowed: 2, denied: 1, pending: 0 }))).toBeUndefined();
    expect(grantBadge(sum())).toBeUndefined();
  });
});

describe("CI revoke command", () => {
  test("parses <app> <driver:item> and rejects the rest", () => {
    expect(parseRevokeCommand(["weather", "net:127.0.0.1:8766"])).toEqual({
      app: "weather",
      driver: "net",
      item: "127.0.0.1:8766",
    });
    expect(parseRevokeCommand(["weather"])).toBeUndefined();
    expect(parseRevokeCommand(["weather", "nocolon"])).toBeUndefined();
    expect(parseRevokeCommand(["weather", "net:"])).toBeUndefined();
    expect(parseRevokeCommand(["weather", ":x"])).toBeUndefined();
    expect(parseRevokeCommand(["weather", "net:x", "extra"])).toBeUndefined();
  });
});
