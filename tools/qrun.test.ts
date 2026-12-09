import { describe, expect, test } from "bun:test";
import { extractBiome, extractBunTest, extractTsc, failureItems, steps } from "./qrun.ts";

describe("extractors", () => {
  test("biome github reporter lines become file:line:col category: message", () => {
    const log =
      "::error title=lint/style/useConst,file=a.ts,line=3,endLine=3,col=1,endColumn=4::Use const.\nnoise";
    expect(extractBiome(log)).toEqual(["a.ts:3:1 lint/style/useConst: Use const."]);
  });

  test("tsc keeps only error lines", () => {
    const log = "a.ts(1,5): error TS2322: Type 'string' is not assignable.\nFound 1 error.";
    expect(extractTsc(log)).toEqual(["a.ts(1,5): error TS2322: Type 'string' is not assignable."]);
  });

  test("bun test keeps fail, error, expected and received lines", () => {
    const log =
      "x.test.ts:\nerror: expect(received).toBe(expected)\n\nExpected: 2\nReceived: 1\n\n(fail) math > adds [1ms]\n(pass) other";
    expect(extractBunTest(log)).toEqual([
      "error: expect(received).toBe(expected)",
      "Expected: 2",
      "Received: 1",
      "(fail) math > adds [1ms]",
    ]);
  });
});

describe("failureItems", () => {
  const step = { name: "s", cmd: [], extract: extractTsc };

  test("falls back to the log's last lines when nothing matches", () => {
    expect(failureItems(step, "first\nsegfault\n")).toEqual(["first", "segfault"]);
  });

  test("caps the items and says how many were cut", () => {
    const log = Array.from({ length: 20 }, (_, i) => `a.ts(${i},1): error TS1: x`).join("\n");
    const items = failureItems(step, log);
    expect(items).toHaveLength(16);
    expect(items.at(-1)).toBe("… 5 more");
  });
});

describe("steps", () => {
  test("check runs every step; test and lint pass paths through", () => {
    expect(steps("check", []).map((s) => s.name)).toEqual(["lint", "types", "tests", "docs"]);
    expect(steps("test", ["tools"])[0]?.cmd).toEqual(["bun", "test", "tools"]);
    expect(steps("lint", ["a.ts"])[0]?.cmd.at(-1)).toBe("a.ts");
  });

  test("an unknown mode is an error", () => {
    expect(() => steps("nope", [])).toThrow("unknown mode");
  });
});
