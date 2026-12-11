import { describe, expect, test } from "bun:test";
import {
  checkFailed,
  checkStarted,
  downloadDone,
  downloadFailed,
  initialUpdate,
  notificationFor,
  noUpdate,
  restartText,
  type UpdateState,
  updateFound,
  updateView,
} from "./update-state.ts";

const AT = new Date(2026, 0, 5, 14, 2).getTime();
const base = initialUpdate("0.2.1");
const downloading = updateFound(checkStarted(base, true), "0.2.2");
const ready = downloadDone(downloading, AT);

describe("updateView", () => {
  test("every phase renders its lines and at most one action", () => {
    const cases: [UpdateState, Partial<ReturnType<typeof updateView>>][] = [
      [base, { action: { id: "check", menuLabel: "Check for Updates…", buttonLabel: "Check for updates" } }],
      [checkStarted(base, true), { status: "Checking for updates…" }],
      [
        noUpdate(base, AT),
        {
          status: "Up to date · checked 14:02",
          action: { id: "check", menuLabel: "Check for Updates…", buttonLabel: "Check for updates" },
        },
      ],
      [downloading, { status: "Downloading Magic 0.2.2…" }],
      [
        ready,
        {
          status: "Magic 0.2.2 is ready",
          action: {
            id: "restart",
            menuLabel: "Restart to Update to 0.2.2…",
            buttonLabel: "Restart to Update to 0.2.2",
          },
          explanation: restartText("0.2.2"),
        },
      ],
      [
        checkFailed(base, "net", AT),
        {
          status: "Update check failed · Try again",
          action: { id: "check", menuLabel: "Check for Updates…", buttonLabel: "Check for updates" },
        },
      ],
    ];
    for (const [s, want] of cases) {
      expect(updateView(s)).toEqual({ versionLine: "Magic 0.2.1", ...want });
    }
  });

  test("nothing is clickable while checking or downloading", () => {
    expect(updateView(checkStarted(base, false)).action).toBeUndefined();
    expect(updateView(downloading).action).toBeUndefined();
  });

  test("the restart text says what the code does", () => {
    expect(restartText("0.2.2")).toBe(
      "Magic will quit and reopen as 0.2.2. Your apps and their data stay; open app windows close.",
    );
  });
});

describe("transitions", () => {
  test("a check cannot restart over a downloading or ready update", () => {
    expect(checkStarted(downloading, true)).toBe(downloading);
    expect(checkStarted(ready, false)).toBe(ready);
  });
  test("failures keep the error and the time", () => {
    const f = downloadFailed(downloading, "boom", AT);
    expect(f).toMatchObject({ phase: "failed", error: "boom", checkedAt: AT });
    expect(checkStarted(f, true).error).toBeUndefined();
  });
});

describe("notificationFor", () => {
  test("a manual check that finds nothing says it is up to date", () => {
    expect(notificationFor(noUpdate(checkStarted(base, true), AT))?.body).toBe("Magic 0.2.1 is up to date");
  });
  test("an automatic check that finds nothing is silent", () => {
    expect(notificationFor(noUpdate(checkStarted(base, false), AT))).toBeUndefined();
  });
  test("a manual check reports downloading, ready and failure", () => {
    expect(notificationFor(downloading)?.body).toBe("Downloading Magic 0.2.2…");
    expect(notificationFor(ready)?.body).toBe(
      "Magic 0.2.2 is ready: choose Restart to Update in the Magic menu",
    );
    expect(notificationFor(checkFailed(checkStarted(base, true), "x", AT))?.body).toContain("failed");
  });
  test("an automatic check notifies only when ready", () => {
    const auto = updateFound(checkStarted(base, false), "0.2.2");
    expect(notificationFor(auto)).toBeUndefined();
    expect(notificationFor(downloadDone(auto, AT))?.body).toContain("0.2.2 is ready");
    expect(notificationFor(checkFailed(checkStarted(base, false), "x", AT))).toBeUndefined();
  });
});
