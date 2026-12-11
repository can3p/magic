import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AppSummary } from "../core/contracts.ts";
import {
  desiredStubs,
  existingStubs,
  removeStub,
  stubBundleId,
  stubFileName,
  stubScript,
  stubsDir,
  syncStubs,
} from "./stubs.ts";

const app = (name: string, title: string, spotlight = true, id = `id-${name}`): AppSummary => ({
  name,
  id,
  title,
  port: 41000,
  url: "http://127.0.0.1:41000/",
  window: { width: 1, height: 1 },
  open: false,
  rev: "abc",
  pins: { spotlight },
});
const tools = { bun: "/Apps/Magic.app/bun", magicJs: "/Apps/Magic.app/cli/magic.js" };
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(`${tmpdir()}/stubs-`);
  dirs.push(d);
  return `${d}/Magic Apps`;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("syncStubs", () => {
  test("creates a stub per pinned app: Info.plist and an executable script running magic open", () => {
    const root = tmp();
    const changes = syncStubs(root, [app("clock", "World Clock"), app("notes", "Notes", false)], tools);
    expect(changes).toEqual([{ id: "id-clock", action: "created", dir: "World Clock.app" }]);
    const plist = readFileSync(`${root}/World Clock.app/Contents/Info.plist`, "utf8");
    expect(plist).toContain("<key>CFBundleName</key><string>World Clock</string>");
    expect(plist).toContain(`<string>${stubBundleId("id-clock")}</string>`);
    expect(plist).toMatch(/<key>LSUIElement<\/key><false\/>/);
    const exe = `${root}/World Clock.app/Contents/MacOS/launch`;
    expect(readFileSync(exe, "utf8")).toBe(
      "#!/bin/sh\nexec /Apps/Magic.app/bun /Apps/Magic.app/cli/magic.js open clock\n",
    );
    expect(statSync(exe).mode & 0o111).not.toBe(0);
    expect(existsSync(`${root}/Notes.app`)).toBe(false);
  });

  test("the script quotes odd paths and sets the environment a launched .app would lack", () => {
    const s = stubScript("clock", {
      bun: "/My Apps/bun",
      magicJs: "/x/magic.js",
      env: { MAGIC_DATA_DIR: "/d d" },
    });
    expect(s).toBe("#!/bin/sh\nexport MAGIC_DATA_DIR='/d d'\nexec '/My Apps/bun' /x/magic.js open clock\n");
  });

  test("a title change renames the stub and keeps its bundle id; running again changes nothing", () => {
    const root = tmp();
    syncStubs(root, [app("clock", "Clock")], tools);
    const changes = syncStubs(root, [app("clock", "World Clock")], tools);
    expect(changes).toEqual([
      { id: "id-clock", action: "renamed", dir: "World Clock.app", from: "Clock.app" },
    ]);
    expect(existsSync(`${root}/Clock.app`)).toBe(false);
    const plist = readFileSync(`${root}/World Clock.app/Contents/Info.plist`, "utf8");
    expect(plist).toContain("<string>World Clock</string>");
    expect(plist).toContain(stubBundleId("id-clock"));
    expect(syncStubs(root, [app("clock", "World Clock")], tools)).toEqual([]);
  });

  test("a stub is removed when its app is unpinned or gone", () => {
    const root = tmp();
    syncStubs(root, [app("clock", "Clock"), app("notes", "Notes")], tools);
    expect(syncStubs(root, [app("clock", "Clock", false), app("notes", "Notes")], tools)).toEqual([
      { id: "id-clock", action: "removed", dir: "Clock.app" },
    ]);
    expect(existsSync(`${root}/Clock.app`)).toBe(false);
    syncStubs(root, [], tools);
    expect(existsSync(`${root}/Notes.app`)).toBe(false);
  });

  test("rewrites the script when the app's tool paths change (an update moved the bun)", () => {
    const root = tmp();
    syncStubs(root, [app("clock", "Clock")], tools);
    syncStubs(root, [app("clock", "Clock")], { ...tools, bun: "/New/bun" });
    expect(readFileSync(`${root}/Clock.app/Contents/MacOS/launch`, "utf8")).toContain("/New/bun");
  });

  test("leaves bundles that are not Magic stubs alone", () => {
    const root = tmp();
    mkdirSync(`${root}/Other.app/Contents`, { recursive: true });
    syncStubs(root, [], tools);
    expect(existsSync(`${root}/Other.app`)).toBe(true);
  });

  test("equal titles do not collide, and titles are made safe as folder names", () => {
    expect([...desiredStubs([app("a", "Same"), app("b", "same")]).values()].map((v) => v.dir)).toEqual([
      "Same.app",
      "same (b).app",
    ]);
    expect(stubFileName("../a/b:c", "x")).toBe("a b c");
    expect(stubFileName("///", "fallback")).toBe("fallback");
  });
});

describe("removeStub", () => {
  test("removes by app id even after a rename, and says whether there was one", () => {
    const root = tmp();
    syncStubs(root, [app("clock", "Clock")], tools);
    syncStubs(root, [app("clock", "World Clock")], tools);
    expect(removeStub(root, "id-clock")).toBe(true);
    expect(existingStubs(root).size).toBe(0);
    expect(existsSync(`${root}/World Clock.app`)).toBe(false);
    expect(removeStub(root, "id-clock")).toBe(false);
  });
});

test("stubsDir: MAGIC_STUBS_DIR, else ~/Applications/Magic Apps", () => {
  expect(stubsDir({ MAGIC_STUBS_DIR: "/s", HOME: "/h" })).toBe("/s");
  expect(stubsDir({ HOME: "/h" })).toBe("/h/Applications/Magic Apps");
});
