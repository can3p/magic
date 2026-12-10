import { describe, expect, test } from "bun:test";
import type { AppSummary } from "../core/contracts.ts";
import { ACTION, buildMenu, openAction, parseOpenAction } from "./menu.ts";

const app = (name: string, open: boolean): AppSummary => ({
  name,
  title: name.toUpperCase(),
  port: 41000,
  url: "http://127.0.0.1:41000/",
  window: { width: 1, height: 1 },
  open,
  rev: "abc",
});

const labels = (m: ReturnType<typeof buildMenu>) => m.map((i) => (i.type === "divider" ? "-" : i.label));

describe("buildMenu", () => {
  test("lists each app with its open state and an open action", () => {
    const m = buildMenu({ apps: [app("clock", true), app("notes", false)] });
    expect(labels(m)).toEqual([
      "Open launcher",
      "-",
      "● CLOCK (open)",
      "○ NOTES",
      "-",
      "Check for updates",
      "-",
      "Connect an agent…",
      "-",
      "Quit Magic",
    ]);
    const clock = m[2];
    expect(clock?.type === "normal" && clock.action).toBe(openAction("clock"));
    expect(parseOpenAction(openAction("clock"))).toBe("clock");
    expect(parseOpenAction(ACTION.quit)).toBeUndefined();
  });

  test("without apps there is no app section", () => {
    expect(labels(buildMenu({ apps: [] }))).toEqual([
      "Open launcher",
      "-",
      "Check for updates",
      "-",
      "Connect an agent…",
      "-",
      "Quit Magic",
    ]);
  });

  test("Restart to update appears only when an update is ready", () => {
    expect(labels(buildMenu({ apps: [] }))).not.toContain("Restart to update");
    expect(labels(buildMenu({ apps: [], updateReady: true }))).toContain("Restart to update");
  });
});

test("the menu always offers Connect an agent… with its own action", () => {
  const m = buildMenu({ apps: [] });
  const item = m.find((i) => i.type === "normal" && i.label === "Connect an agent…");
  expect(item).toEqual({ type: "normal", label: "Connect an agent…", action: ACTION.connect });
});
