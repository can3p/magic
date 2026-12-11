import { describe, expect, test } from "bun:test";
import type { AppSummary } from "../core/contracts.ts";
import { Hotkeys, normalizeHotkey } from "./hotkeys.ts";

const app = (name: string, hotkey?: string): AppSummary => ({
  name,
  id: name,
  title: name,
  port: 1,
  url: "",
  window: { width: 1, height: 1 },
  open: false,
  rev: "a",
  pins: { spotlight: true, hotkey },
});

const fake = (taken: string[] = []) => {
  const live = new Map<string, () => void>();
  return {
    live,
    api: {
      register: (a: string, cb: () => void) => {
        if (taken.includes(a)) return false;
        live.set(a, cb);
        return true;
      },
      unregister: (a: string) => void live.delete(a),
    },
  };
};

test("normalizeHotkey", () => {
  expect(normalizeHotkey("cmd+option+p")).toBe("Alt+Cmd+P");
  expect(normalizeHotkey("Control + Shift + f5")).toBe("Ctrl+Shift+F5");
  expect(normalizeHotkey("Cmd+space")).toBe("Cmd+Space");
  for (const bad of ["", "p", "cmd", "cmd+p+q", "cmd+f25", "cmd+ß"])
    expect(normalizeHotkey(bad)).toBeUndefined();
});

describe("Hotkeys", () => {
  test("registers pins.hotkey; pressing it opens the app", () => {
    const f = fake();
    const opened: string[] = [];
    const h = new Hotkeys(f.api, (n) => void opened.push(n));
    h.sync([app("clock", "cmd+alt+c"), app("notes")]);
    expect([...f.live.keys()]).toEqual(["Alt+Cmd+C"]);
    f.live.get("Alt+Cmd+C")?.();
    expect(opened).toEqual(["clock"]);
  });

  test("changing or clearing a hotkey unregisters the old one; unchanged ones are not re-registered", () => {
    const f = fake();
    const h = new Hotkeys(f.api, () => {});
    h.sync([app("clock", "cmd+alt+c")]);
    const first = f.live.get("Alt+Cmd+C");
    h.sync([app("clock", "cmd+alt+c")]);
    expect(f.live.get("Alt+Cmd+C")).toBe(first);
    h.sync([app("clock", "cmd+alt+d")]);
    expect([...f.live.keys()]).toEqual(["Alt+Cmd+D"]);
    h.sync([app("clock", "")]);
    expect(f.live.size).toBe(0);
  });

  test("a hotkey the system refuses, or that is not one, is reported and not registered", () => {
    const f = fake(["Alt+Cmd+C"]);
    const h = new Hotkeys(f.api, () => {});
    h.sync([app("clock", "cmd+alt+c"), app("notes", "banana")]);
    expect(f.live.size).toBe(0);
    expect(h.failed.get("clock")).toContain("taken");
    expect(h.failed.get("notes")).toContain("not a hotkey");
  });

  test("remove unregisters a deleted app's hotkey", () => {
    const f = fake();
    const h = new Hotkeys(f.api, () => {});
    h.sync([app("clock", "cmd+alt+c")]);
    h.remove("clock");
    expect(f.live.size).toBe(0);
    expect(h.registered.size).toBe(0);
  });
});
