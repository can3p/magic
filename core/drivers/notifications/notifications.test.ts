import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { notify } from "../../../sdk/caps/notifications.ts";
import { type CoreEvent, type GrantItem, NOTIFY_LIMITS } from "../../contracts.ts";
import type { CallContext, DriverEnv } from "../driver.ts";
import { DriverError } from "../driver.ts";
import { driver, resetNotifyRate } from "./index.ts";

const env = { home: "/h", paths: {} } as unknown as DriverEnv;
const m = driver.methods.notify as NonNullable<(typeof driver.methods)[string]>;
const [item] = driver.items(true, env) as [GrantItem];
const realNow = Date.now;
let events: CoreEvent[];
const ctx = (id = "a1"): CallContext => ({
  app: { name: "demo", id },
  env,
  item,
  allowed: [item],
  emit: (e) => events.push(e),
  signal: new AbortController().signal,
  push: () => {},
});
const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof DriverError ? e.code : "other";
  }
  return "none";
};

beforeEach(() => {
  events = [];
  resetNotifyRate();
});
afterEach(() => {
  Date.now = realNow;
  delete (globalThis as { __magic?: unknown }).__magic;
});

describe("notifications driver", () => {
  test("items: only true is valid, one non-sensitive item", () => {
    expect(driver.items(true, env)).toEqual([
      { driver: "notifications", item: "notifications", text: "Show notifications", sensitive: false },
    ]);
    for (const bad of [false, "true", 1, null, undefined, {}, [true]])
      expect(code(() => driver.items(bad, env))).toBe("invalid");
  });

  test("notify is a write method (suppressed in a shadow)", () => {
    expect(m.kind).toBe("write");
  });

  test("parse validates title and body lengths and types", () => {
    expect(m.parse({ title: "x" })).toEqual({ title: "x", body: "" });
    expect(
      m.parse({ title: "t".repeat(NOTIFY_LIMITS.title), body: "b".repeat(NOTIFY_LIMITS.body) }),
    ).toBeTruthy();
    for (const bad of [
      null,
      [],
      {},
      { title: "" },
      { title: 5 },
      { title: "t".repeat(NOTIFY_LIMITS.title + 1) },
      { title: "x", body: "b".repeat(NOTIFY_LIMITS.body + 1) },
      { title: "x", body: 3 },
    ])
      expect(code(() => m.parse(bad as never))).toBe("invalid");
  });

  test("cover returns the allowed item, or nothing when not granted", () => {
    expect(m.cover({}, [item], env)).toBe(item);
    expect(m.cover({}, [], env)).toBeUndefined();
  });

  test("run emits the notify event with the app name", async () => {
    expect(await m.run({ title: "Hi", body: "there" }, ctx())).toBeNull();
    expect(events).toEqual([{ event: "notify", name: "demo", title: "Hi", body: "there" }]);
    expect(m.summary({ title: "Hi", body: "" })).toBe("notify Hi");
  });

  test("rate limit: 5 a rolling minute per app, then it frees", async () => {
    let t = 1_000_000;
    Date.now = () => t;
    for (let i = 0; i < NOTIFY_LIMITS.perMinute; i++) await m.run({ title: "n", body: "" }, ctx());
    await expect(m.run({ title: "n", body: "" }, ctx())).rejects.toMatchObject({ code: "limit" });
    expect(events.length).toBe(NOTIFY_LIMITS.perMinute);
    await m.run({ title: "n", body: "" }, ctx("other")); // another app is unaffected
    t += 60_000;
    await m.run({ title: "n", body: "" }, ctx());
    expect(events.length).toBe(NOTIFY_LIMITS.perMinute + 2);
  });
});

describe("notifications SDK wrapper", () => {
  const calls: unknown[][] = [];
  beforeEach(() => {
    calls.length = 0;
    (globalThis as { __magic?: unknown }).__magic = {
      caps: {
        call: async (...a: unknown[]) => {
          calls.push(a);
          return null;
        },
      },
    };
  });
  test("sends exactly the wire args", async () => {
    await notify({ title: "T" });
    await notify({ title: "T", body: "B" });
    expect(calls).toEqual([
      ["notifications", "notify", { title: "T" }],
      ["notifications", "notify", { title: "T", body: "B" }],
    ]);
  });
});
