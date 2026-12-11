import { describe, expect, test } from "bun:test";
import type { Frame } from "../core/contracts.ts";
import { createFrame, NO_CHROME, placeWindow, type Screen, updateChrome } from "./placement.ts";

const screen: Screen = { x: 0, y: 0, width: 1440, height: 900 };
const window = { width: 480, height: 640 };

describe("placeWindow", () => {
  test("keeps a saved frame that is on a screen", () => {
    const frame = { x: 100, y: 120, width: 500, height: 400 };
    expect(placeWindow({ frame, window }, [screen])).toEqual(frame);
  });

  test("keeps a saved frame on a second screen", () => {
    const frame = { x: 1600, y: 50, width: 500, height: 400 };
    const second: Screen = { x: 1440, y: 0, width: 1920, height: 1080 };
    expect(placeWindow({ frame, window }, [screen, second])).toEqual(frame);
  });

  test("replaces a saved frame that is off every screen with the app.json size, centered", () => {
    const frame = { x: 3000, y: 50, width: 500, height: 400 };
    expect(placeWindow({ frame, window }, [screen])).toEqual({ x: 480, y: 130, width: 480, height: 640 });
  });

  test("without a saved frame, centers and cascades", () => {
    const a = placeWindow({ window }, [screen], 0);
    const b = placeWindow({ window }, [screen], 1);
    expect(a).toEqual({ x: 480, y: 130, width: 480, height: 640 });
    expect(b.x).toBeGreaterThan(a.x);
    expect(b.y).toBeGreaterThan(a.y);
  });

  test("a window larger than the screen is shrunk to it", () => {
    const r = placeWindow({ window: { width: 5000, height: 5000 } }, [screen]);
    expect(r).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  });
});

describe("window chrome correction", () => {
  const requested = { x: 10, y: 20, width: 500, height: 400 };
  // A fake window system: the outer frame is the created frame plus a 32 pt title bar.
  const outer = (created: Frame) => ({ ...created, height: created.height + 32 });

  test("measures the title bar from the first window and creates the next one so it round-trips", () => {
    const first = outer(createFrame(requested, NO_CHROME));
    expect(first.height).toBe(432);
    const chrome = updateChrome(requested, first, NO_CHROME);
    expect(chrome).toEqual({ dw: 0, dh: 32 });
    expect(outer(createFrame(requested, chrome))).toEqual(requested);
  });

  test("a window that already matches leaves the estimate alone (the delta is not applied twice)", () => {
    const chrome = { dw: 0, dh: 32 };
    expect(updateChrome(requested, outer(createFrame(requested, chrome)), chrome)).toEqual(chrome);
  });

  test("reopening repeatedly does not grow the window", () => {
    let chrome = NO_CHROME;
    let frame = requested;
    for (let i = 0; i < 4; i++) {
      const actual = outer(createFrame(frame, chrome));
      chrome = updateChrome(frame, actual, chrome);
      frame = outer(createFrame(frame, chrome));
    }
    expect(frame).toEqual(requested);
  });
});
