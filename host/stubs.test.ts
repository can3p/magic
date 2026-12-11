import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AppSummary } from "../core/contracts.ts";
import {
  desiredStubs,
  existingStubs,
  LSREGISTER,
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

describe("a registered application", () => {
  const rec = () => {
    const calls: string[][] = [];
    return { calls, hooks: { run: (a: string[]) => void calls.push(a) } };
  };
  const LS = LSREGISTER;

  test("complete Info.plist, PkgInfo APPL????, executable 0755", () => {
    const root = tmp();
    syncStubs(root, [app("clock", "Clock")], tools);
    const plist = readFileSync(`${root}/Clock.app/Contents/Info.plist`, "utf8");
    for (const [k, v] of [
      ["CFBundleInfoDictionaryVersion", "6.0"],
      ["CFBundlePackageType", "APPL"],
      ["CFBundleSignature", "????"],
      ["CFBundleExecutable", "launch"],
      ["CFBundleName", "Clock"],
      ["CFBundleDisplayName", "Clock"],
      ["CFBundleVersion", "1"],
      ["CFBundleShortVersionString", "1.0"],
      ["LSMinimumSystemVersion", "11.0"],
    ] as const)
      expect(plist).toContain(`<key>${k}</key><string>${v}</string>`);
    expect(plist).toContain("<key>NSHighResolutionCapable</key><true/>");
    expect(plist).not.toContain("CFBundleIconFile");
    expect(readFileSync(`${root}/Clock.app/Contents/PkgInfo`, "utf8")).toBe("APPL????");
    expect(statSync(`${root}/Clock.app/Contents/MacOS/launch`).mode & 0o777).toBe(0o755);
  });

  test("the icon is copied and named in the plist when Magic.app has one", () => {
    const root = tmp();
    mkdirSync(root, { recursive: true });
    const icon = `${root}/x.icns`;
    writeFileSync(icon, "icns!");
    syncStubs(root, [app("clock", "Clock")], tools, { icon });
    expect(readFileSync(`${root}/Clock.app/Contents/Resources/AppIcon.icns`, "utf8")).toBe("icns!");
    expect(readFileSync(`${root}/Clock.app/Contents/Info.plist`, "utf8")).toContain(
      "<key>CFBundleIconFile</key><string>AppIcon</string>",
    );
  });

  test("create: ad-hoc codesign, then lsregister -f; an unchanged sync calls nothing", () => {
    const root = tmp();
    const r = rec();
    syncStubs(root, [app("clock", "Clock")], tools, r.hooks);
    expect(r.calls).toEqual([
      ["codesign", "--force", "--sign", "-", `${root}/Clock.app`],
      [LS, "-f", `${root}/Clock.app`],
    ]);
    r.calls.length = 0;
    syncStubs(root, [app("clock", "Clock")], tools, r.hooks);
    expect(r.calls).toEqual([]);
  });

  test("rename: unregisters the old path, bumps CFBundleVersion, signs and registers the new one", () => {
    const root = tmp();
    const r = rec();
    syncStubs(root, [app("clock", "Clock")], tools, r.hooks);
    r.calls.length = 0;
    syncStubs(root, [app("clock", "World Clock")], tools, r.hooks);
    expect(r.calls).toEqual([
      [LS, "-u", `${root}/Clock.app`],
      ["codesign", "--force", "--sign", "-", `${root}/World Clock.app`],
      [LS, "-f", `${root}/World Clock.app`],
    ]);
    expect(readFileSync(`${root}/World Clock.app/Contents/Info.plist`, "utf8")).toContain(
      "<key>CFBundleVersion</key><string>2</string>",
    );
  });

  test("a rewrite for new tool paths bumps the version and signs again", () => {
    const root = tmp();
    const r = rec();
    syncStubs(root, [app("clock", "Clock")], tools, r.hooks);
    r.calls.length = 0;
    syncStubs(root, [app("clock", "Clock")], { ...tools, bun: "/New/bun" }, r.hooks);
    expect(r.calls.map((c) => c[0])).toEqual(["codesign", LS]);
    expect(readFileSync(`${root}/Clock.app/Contents/Info.plist`, "utf8")).toContain(
      "<key>CFBundleVersion</key><string>2</string>",
    );
  });

  test("removal (unpinned, gone, removeStub) unregisters before deleting", () => {
    const root = tmp();
    const r = rec();
    syncStubs(root, [app("a", "A"), app("b", "B")], tools, r.hooks);
    r.calls.length = 0;
    syncStubs(root, [app("a", "A", false), app("b", "B")], tools, r.hooks);
    expect(r.calls).toEqual([[LS, "-u", `${root}/A.app`]]);
    r.calls.length = 0;
    expect(removeStub(root, "id-b", r.hooks)).toBe(true);
    expect(r.calls).toEqual([[LS, "-u", `${root}/B.app`]]);
  });

  test("a failing command is logged and does not stop the sync", () => {
    const root = tmp();
    const logs: string[] = [];
    const calls: string[] = [];
    syncStubs(root, [app("clock", "Clock")], tools, {
      run: (a) => {
        calls.push(a[0] as string);
        throw new Error("denied");
      },
      log: (m) => void logs.push(m),
    });
    expect(calls).toEqual(["codesign", LS]);
    expect(logs).toHaveLength(2);
    expect(existsSync(`${root}/Clock.app/Contents/Info.plist`)).toBe(true);
  });
});
