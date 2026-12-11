import { describe, expect, test } from "bun:test";
import type { AppSummary } from "../core/contracts.ts";
import {
  ACTION,
  buildApplicationMenu,
  buildMenu,
  deleteAction,
  openAction,
  parseDeleteAction,
  parseOpenAction,
} from "./menu.ts";
import { checkStarted, downloadDone, initialUpdate, noUpdate, updateFound } from "./update-state.ts";

const app = (name: string, open: boolean): AppSummary => ({
  name,
  title: name.toUpperCase(),
  port: 41000,
  url: "http://127.0.0.1:41000/",
  window: { width: 1, height: 1 },
  open,
  rev: "abc",
  id: name,
  pins: { spotlight: true },
});

const labels = (m: ReturnType<typeof buildMenu>) => m.map((i) => (i.type === "divider" ? "-" : i.label));
const idle = initialUpdate("0.2.1");
const ready = downloadDone(updateFound(checkStarted(idle, true), "0.2.2"), 0);

describe("buildMenu", () => {
  test("version first, then update, launcher, apps with open state, connect, quit", () => {
    const m = buildMenu({ apps: [app("clock", true), app("notes", false)], update: idle });
    expect(labels(m)).toEqual([
      "Magic 0.2.1",
      "Check for Updates…",
      "-",
      "Open launcher",
      "-",
      "● CLOCK (open)",
      "○ NOTES",
      "-",
      "Delete CLOCK…",
      "Delete NOTES…",
      "-",
      "Permissions…",
      "Connect an agent…",
      "-",
      "Quit Magic",
    ]);
    const clock = m.find((i) => i.type === "normal" && i.label.startsWith("●"));
    expect(clock?.type === "normal" && clock.action).toBe(openAction("clock"));
    expect(parseOpenAction(openAction("clock"))).toBe("clock");
    expect(parseOpenAction(ACTION.quit)).toBeUndefined();
    const del = m.find((i) => i.type === "normal" && i.label === "Delete NOTES…");
    expect(del?.type === "normal" && parseDeleteAction(del.action)).toBe("notes");
    expect(parseDeleteAction(openAction("notes"))).toBeUndefined();
    expect(deleteAction("notes")).toBe("delete:notes");
  });

  test("the version line is first and disabled in every phase", () => {
    for (const update of [idle, checkStarted(idle, true), noUpdate(idle, 0), ready]) {
      const first = buildMenu({ apps: [], update })[0];
      expect(first).toMatchObject({ type: "normal", label: "Magic 0.2.1", enabled: false });
    }
  });

  test("nothing update-related is clickable while checking", () => {
    const m = buildMenu({ apps: [], update: checkStarted(idle, true) });
    expect(labels(m).slice(0, 2)).toEqual(["Magic 0.2.1", "Checking for updates…"]);
    expect(
      m.some((i) => i.type === "normal" && (i.action === ACTION.update || i.action === ACTION.restart)),
    ).toBe(false);
  });

  test("ready offers Restart to Update with a disabled explanation under it, and no Check", () => {
    const m = buildMenu({ apps: [], update: ready });
    expect(labels(m).slice(0, 4)).toEqual([
      "Magic 0.2.1",
      "Magic 0.2.2 is ready",
      "Restart to Update to 0.2.2…",
      "Magic will quit and reopen as 0.2.2. Your apps and their data stay; open app windows close.",
    ]);
    expect(m[2]).toMatchObject({ action: ACTION.restart });
    expect(m[3]).toMatchObject({ enabled: false });
    expect(labels(m)).not.toContain("Check for Updates…");
  });

  test("at most one actionable update item", () => {
    for (const update of [idle, checkStarted(idle, false), noUpdate(idle, 0), ready]) {
      const n = buildMenu({ apps: [], update }).filter(
        (i) =>
          i.type === "normal" &&
          i.enabled !== false &&
          (i.action === ACTION.update || i.action === ACTION.restart),
      ).length;
      expect(n).toBeLessThanOrEqual(1);
    }
  });

  test("Connect an agent… has its own action", () => {
    const item = buildMenu({ apps: [], update: idle }).find(
      (i) => i.type === "normal" && i.label === "Connect an agent…",
    );
    expect(item).toEqual({ type: "normal", label: "Connect an agent…", action: ACTION.connect });
  });
});

describe("buildApplicationMenu", () => {
  test("Magic menu has the items, Quit bound to Command-Q", () => {
    const [magic] = buildApplicationMenu(idle);
    expect(magic?.label).toBe("Magic");
    const items = magic?.submenu.filter((i) => "label" in i) ?? [];
    expect(items.map((i) => "label" in i && i.label)).toEqual([
      "About Magic",
      "Check for Updates…",
      "Permissions…",
      "Connect an agent…",
      "Open Launcher",
      "Quit Magic",
    ]);
    expect(items.at(-1)).toEqual({ label: "Quit Magic", action: ACTION.quit, accelerator: "q" });
  });

  test("Edit menu has the standard roles", () => {
    const edit = buildApplicationMenu(idle)[1];
    expect(edit?.label).toBe("Edit");
    expect(edit?.submenu.filter((i) => "role" in i).map((i) => "role" in i && i.role)).toEqual([
      "undo",
      "redo",
      "cut",
      "copy",
      "paste",
      "selectAll",
    ]);
  });

  test("Check for Updates… is disabled while checking and becomes Restart when ready", () => {
    const check = (u: typeof idle) => buildApplicationMenu(u)[0]?.submenu[2];
    expect(check(checkStarted(idle, true))).toMatchObject({ action: ACTION.update, enabled: false });
    expect(check(ready)).toMatchObject({ label: "Restart to Update to 0.2.2…", action: ACTION.restart });
  });
});

test("Permissions… has its own action in the menu bar menu and the application menu", () => {
  const bar = buildMenu({ apps: [], update: initialUpdate("1") }).find(
    (i) => i.type === "normal" && i.label === "Permissions…",
  );
  expect(bar).toEqual({ type: "normal", label: "Permissions…", action: ACTION.permissions });
  const app = buildApplicationMenu(initialUpdate("1"))[0]?.submenu.find(
    (i) => "label" in i && i.label === "Permissions…",
  );
  expect(app).toMatchObject({ action: ACTION.permissions });
});
