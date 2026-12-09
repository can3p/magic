import { describe, expect, test } from "bun:test";
import { placeWindow, type Screen } from "./placement.ts";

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
