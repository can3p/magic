import { describe, expect, test } from "bun:test";
import type { Frame } from "../core/contracts.ts";
import { FrameTracker } from "./frame-tracker.ts";

const f = (x: number): Frame => ({ x, y: 0, width: 100, height: 100 });

describe("FrameTracker", () => {
  test("a burst of updates sends one request with the last frame", async () => {
    const sent: [string, Frame][] = [];
    const t = new FrameTracker((n, fr) => sent.push([n, fr]), 40);
    for (let i = 1; i <= 5; i++) {
      t.update("a", f(i));
      await Bun.sleep(10);
    }
    expect(sent).toEqual([]);
    await Bun.sleep(80);
    expect(sent).toEqual([["a", f(5)]]);
  });

  test("apps are debounced separately", async () => {
    const sent: string[] = [];
    const t = new FrameTracker((n) => sent.push(n), 30);
    t.update("a", f(1));
    t.update("b", f(2));
    await Bun.sleep(70);
    expect(sent.sort()).toEqual(["a", "b"]);
  });

  test("a pause longer than the delay starts a new burst", async () => {
    const sent: Frame[] = [];
    const t = new FrameTracker((_, fr) => sent.push(fr), 20);
    t.update("a", f(1));
    await Bun.sleep(50);
    t.update("a", f(2));
    await Bun.sleep(50);
    expect(sent).toEqual([f(1), f(2)]);
  });

  test("flush sends pending frames now; cancel drops them", async () => {
    const sent: string[] = [];
    const t = new FrameTracker((n) => sent.push(n), 1000);
    t.update("a", f(1));
    t.update("b", f(2));
    t.cancel("b");
    t.flush();
    expect(sent).toEqual(["a"]);
  });
});
