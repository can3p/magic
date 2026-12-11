// The `files` driver against a mkdtemp tree: what a grant covers, every way out of it that must fail,
// never-grantable paths, limits, and watch debouncing and stopping.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FILES_LIMITS, type GrantItem, type Json, paths } from "../../contracts.ts";
import { type CallContext, type DriverEnv, DriverError } from "../driver.ts";
import { driver, testing } from "./index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "magic-files-")));
const home = join(root, "home");
const env: DriverEnv = { home, paths: paths({ HOME: home }, "linux") };
const work = join(home, "work");
const outside = join(root, "outside");
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const d of [work, join(work, "sub"), outside, join(home, "Library"), env.paths.appsDir])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(work, "a.txt"), "hello");
  writeFileSync(join(work, "sub", "b.txt"), "bee");
  writeFileSync(join(outside, "secret.txt"), "secret");
});

const items = (request: unknown) => driver.items(request, env);
const grant = (path: string, access?: "read" | "write", watch?: boolean) => items([{ path, access, watch }]);

/** Code of the DriverError `f` throws (sync or async), or "none". */
async function code(f: () => unknown): Promise<string> {
  try {
    await f();
    return "none";
  } catch (e) {
    if (e instanceof DriverError) return e.code;
    throw e;
  }
}

function ctxFor(item: GrantItem, allowed: GrantItem[], pushed: Json[] = [], ac = new AbortController()) {
  const ctx: CallContext = {
    app: { name: "t", id: "0123456789abcdef" },
    env,
    item,
    allowed,
    emit: () => {},
    signal: ac.signal,
    push: (d) => pushed.push(d),
  };
  return ctx;
}

/** What the broker does: parse, cover (undefined → not-granted), run. */
async function call(m: string, args: Json, allowed: GrantItem[], pushed?: Json[], ac?: AbortController) {
  const meth = driver.methods[m];
  if (!meth) throw new Error(m);
  const a = meth.parse(args);
  const item = await meth.cover(a, allowed, env);
  if (!item) throw new DriverError("not-granted", `files: ${m} is not granted`);
  expect(allowed).toContain(item);
  return meth.run(a, ctxFor(item, allowed, pushed, ac));
}

describe("items", () => {
  test("keys, sheet text and sensitivity", () => {
    const got = items([
      { path: "~/work/", as: "results" },
      { path: `${work}/sub`, watch: true },
      { path: "~/work/a.txt", access: "write" },
      { path: "~/work/new.csv", access: "write", watch: true },
      { path: "~/work" },
    ]);
    expect(got).toEqual([
      { driver: "files", item: `read:${work}`, text: "Read ~/work", sensitive: true },
      { driver: "files", item: `read+watch:${work}/sub`, text: "Read and watch ~/work/sub", sensitive: true },
      { driver: "files", item: `write:${work}/a.txt`, text: "Read and write ~/work/a.txt", sensitive: true },
      {
        driver: "files",
        item: `write+watch:${work}/new.csv`,
        text: "Read, write and watch ~/work/new.csv",
        sensitive: true,
      },
    ]);
    expect(items([{ path: "/x/../y/" }])[0]?.item).toBe("read:/y");
  });

  test("an existing symlink is granted as its real path", () => {
    symlinkSync(outside, join(work, "link"));
    expect(grant("~/work/link")[0]?.item).toBe(`read:${outside}`);
  });

  test.each([
    ["not a list", { path: "/x" }],
    ["relative path", [{ path: "work" }]],
    ["no path", [{}]],
    ["bad access", [{ path: "/x", access: "rw" }]],
    ["bad watch", [{ path: "/x", watch: "yes" }]],
    ["bad table name", [{ path: "/x", as: "Results" }]],
    ["unknown key", [{ path: "/x", mode: 1 }]],
    [
      "same name twice",
      [
        { path: "/x", as: "t" },
        { path: "/y", as: "t" },
      ],
    ],
  ])("refuses a malformed request: %s", async (_why, req) => {
    expect(await code(() => items(req))).toBe("invalid");
  });

  test("as without watch is allowed", () => {
    expect(items([{ path: "/x/data.csv", as: "data" }])).toHaveLength(1);
  });

  test.each([
    ["/", "/"],
    ["home", "~"],
    ["home with slash", "~/"],
    ["~/Library", "~/Library"],
    ["inside ~/Library", "~/Library/Mail"],
    ["the apps dir", "~/Magic/apps"],
    ["an app", "~/Magic/apps/notes/app.json"],
    ["a dir containing the apps dir", "~/Magic"],
    ["the data dir", env.paths.dataDir],
    ["inside the data dir", env.paths.grants],
    ["the trash", "~/.Trash"],
    ["inside the trash", "~/.Trash/old"],
    ["the Spotlight stub folder", "~/Applications/Magic Apps"],
    ["inside the Spotlight stub folder", "~/Applications/Magic Apps/Notes.app"],
    ["a dir containing the Spotlight stub folder", "~/Applications"],
  ])("never grants %s", async (_why, path) => {
    expect(await code(() => grant(path))).toBe("refused");
  });

  test("never grants a symlink that resolves to a never-grantable path", async () => {
    symlinkSync(join(home, "Library"), join(work, "lib"));
    expect(await code(() => grant("~/work/lib"))).toBe("refused");
  });
});

describe("calls", () => {
  test("reads, stats and lists inside a granted directory", async () => {
    const g = grant("~/work");
    expect(await call("read", { path: "~/work/a.txt" }, g)).toBe("hello");
    expect(await call("read", { path: `${work}/sub/b.txt`, as: "bytes" }, g)).toEqual({
      base64: Buffer.from("bee").toString("base64"),
    });
    expect(await call("stat", { path: "~/work/a.txt" }, g)).toMatchObject({
      path: join(work, "a.txt"),
      size: 5,
      dir: false,
    });
    const listed = (await call("list", { path: "~/work" }, g)) as { name: string; dir: boolean }[];
    expect(listed.map((e) => [e.name, e.dir])).toEqual([
      ["a.txt", false],
      ["sub", true],
    ]);
  });

  test("a missing file inside the grant fails, not refused", async () => {
    expect(await code(() => call("read", { path: "~/work/nope.txt" }, grant("~/work")))).toBe("failed");
  });

  test("`..` cannot leave the granted directory", async () => {
    expect(
      await code(() => call("read", { path: `${work}/../../outside/secret.txt` }, grant("~/work"))),
    ).toBe("not-granted");
  });

  test("a sibling with a longer name is not inside the grant", async () => {
    mkdirSync(`${work}2`);
    writeFileSync(`${work}2/x`, "x");
    expect(await code(() => call("read", { path: `${work}2/x` }, grant("~/work")))).toBe("not-granted");
  });

  test("a symlink pointing out of the grant is not followed out", async () => {
    symlinkSync(join(outside, "secret.txt"), join(work, "s.txt"));
    symlinkSync(outside, join(work, "out"));
    const g = grant("~/work");
    expect(await code(() => call("read", { path: "~/work/s.txt" }, g))).toBe("not-granted");
    expect(await code(() => call("read", { path: "~/work/out/secret.txt" }, g))).toBe("not-granted");
    expect(
      await code(() => call("write", { path: "~/work/s.txt", content: "x" }, grant("~/work", "write"))),
    ).toBe("not-granted");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  test("a symlink swapped in after the grant is not followed out", async () => {
    const g = grant("~/work/sub");
    rmSync(join(work, "sub"), { recursive: true });
    symlinkSync(outside, join(work, "sub"));
    expect(await code(() => call("read", { path: "~/work/sub/secret.txt" }, g))).toBe("not-granted");
  });

  test("a symlink swapped in between cover and run is caught by run", async () => {
    const g = grant("~/work/sub");
    writeFileSync(join(outside, "b.txt"), "outside");
    const m = driver.methods.read;
    if (!m) throw new Error("read");
    const a = m.parse({ path: "~/work/sub/b.txt" });
    const item = (await m.cover(a, g, env)) as GrantItem;
    expect(item).toBeDefined();
    rmSync(join(work, "sub"), { recursive: true });
    symlinkSync(outside, join(work, "sub"));
    expect(await code(() => m.run(a, ctxFor(item, g)))).toBe("refused");
  });

  test("a write with read access is not granted", async () => {
    expect(await code(() => call("write", { path: "~/work/a.txt", content: "x" }, grant("~/work")))).toBe(
      "not-granted",
    );
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("hello");
  });

  test("a watch without watch access is not granted", async () => {
    expect(await code(() => call("watch", { path: "~/work/a.txt" }, grant("~/work", "write")))).toBe(
      "not-granted",
    );
  });

  test("writes with write access, through a temp file, text and bytes", async () => {
    const g = grant("~/work", "write");
    expect(await call("write", { path: "~/work/a.txt", content: "new" }, g)).toBeNull();
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("new");
    const base64 = Buffer.from([0, 1, 2, 255]).toString("base64");
    await call("write", { path: "~/work/sub/c.bin", content: { base64 } }, g);
    expect([...readFileSync(join(work, "sub", "c.bin"))]).toEqual([0, 1, 2, 255]);
    expect(readdirSync(work).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  test("a write to a file in a missing directory fails", async () => {
    expect(
      await code(() => call("write", { path: "~/work/no/x.txt", content: "x" }, grant("~/work", "write"))),
    ).toBe("failed");
  });

  test("a granted item that covers a never-grantable path still cannot reach it", async () => {
    // Items made by hand, as if the store held one: an item on a never-grantable path covers
    // nothing, and cover re-applies the refused rules to the call's real path.
    const forged = (path: string): GrantItem[] => [
      { driver: "files", item: `write+watch:${path}`, text: "", sensitive: true },
    ];
    expect(await code(() => call("read", { path: join(outside, "secret.txt") }, forged("/")))).toBe(
      "not-granted",
    );
    for (const [path, target] of [
      [home, join(home, "Library", "x")],
      [home, join(env.paths.appsDir, "x", "app.json")],
      [home, join(env.paths.dataDir, "grants.db")],
      [home, join(env.paths.trashDir, "x")],
    ] as const) {
      expect(await code(() => call("read", { path: target }, forged(path)))).toBe("refused");
    }
    symlinkSync(env.paths.appsDir, join(work, "apps"));
    expect(await code(() => call("list", { path: "~/work/apps" }, forged(work)))).toBe("refused");
  });

  test("limits", async () => {
    const big = join(work, "big.bin");
    writeFileSync(big, "");
    truncateSync(big, FILES_LIMITS.maxReadBytes + 1);
    expect(await code(() => call("read", { path: big }, grant("~/work")))).toBe("limit");
    const content = "x".repeat(FILES_LIMITS.maxWriteBytes + 1);
    expect(await code(() => driver.methods.write?.parse({ path: "~/work/w", content }))).toBe("limit");
  });

  test.each([
    ["read", { path: 3 }],
    ["read", { path: "relative" }],
    ["read", { path: "/x", as: "json" }],
    ["stat", null],
    ["write", { path: "/x" }],
    ["write", { path: "/x", content: { base64: "AA", more: 1 } }],
  ] as [string, Json][])("%s refuses invalid args %j", async (m, args) => {
    expect(await code(() => driver.methods[m]?.parse(args))).toBe("invalid");
  });

  test("kinds and summaries", () => {
    const kinds = Object.fromEntries(Object.entries(driver.methods).map(([k, m]) => [k, m.kind]));
    expect(kinds).toEqual({ read: "read", stat: "read", list: "read", watch: "read", write: "write" });
    expect(driver.methods.watch?.stream).toBe(true);
    expect(driver.methods.read?.summary({ path: "~/work/a.txt", as: "text" })).toBe("read ~/work/a.txt");
    expect(driver.methods.list?.summary({ path: "/etc/../tmp" })).toBe("list /tmp");
  });
});

describe("watch", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const settle = () => sleep(FILES_LIMITS.watchDebounceMs * 3);

  test("fires once per burst of changes, and stops on revoke", async () => {
    const f = join(work, "a.txt");
    const pushed: Json[] = [];
    const ac = new AbortController();
    const first = await call("watch", { path: "~/work/a.txt" }, grant("~/work", "read", true), pushed, ac);
    expect(first).toMatchObject({ path: f, size: 5, dir: false });
    for (let i = 0; i < 5; i++) {
      writeFileSync(f, `burst ${i}`);
      await sleep(20);
    }
    writeFileSync(join(work, "other.txt"), "not watched");
    await settle();
    expect(pushed).toEqual([{ path: f, kind: "change" }]);

    // A save by rename (temp file, then rename over) is a change too.
    await call("write", { path: f, content: "via write" }, grant("~/work", "write"));
    await settle();
    expect(pushed).toHaveLength(2);

    ac.abort();
    writeFileSync(f, "after revoke");
    await settle();
    expect(pushed).toHaveLength(2);
  });

  test("a deleted file sends delete", async () => {
    const f = join(work, "a.txt");
    const pushed: Json[] = [];
    const ac = new AbortController();
    await call("watch", { path: f }, grant(f, "read", true), pushed, ac);
    unlinkSync(f);
    await settle();
    ac.abort();
    expect(pushed).toEqual([{ path: f, kind: "delete" }]);
  });

  test("a directory watch reports the changed file", async () => {
    const pushed: Json[] = [];
    const ac = new AbortController();
    await call("watch", { path: "~/work" }, grant("~/work", "read", true), pushed, ac);
    writeFileSync(join(work, "new.txt"), "n");
    await settle();
    ac.abort();
    expect(pushed).toContainEqual({ path: join(work, "new.txt"), kind: "change" });
  });
});

describe("follow-up hardening", () => {
  // Magic's dirs outside home, so only the home rules can refuse what is under it.
  const users = join(root, "Users");
  const me = join(users, "me");
  const magic = join(root, "m", "Café");
  const env2: DriverEnv = {
    home: me,
    paths: paths(
      {
        HOME: me,
        MAGIC_APPS_DIR: join(magic, "apps"),
        MAGIC_DATA_DIR: join(magic, "data"),
        MAGIC_TRASH_DIR: join(magic, "trash"),
      },
      "linux",
    ),
  };
  beforeEach(() => {
    for (const d of [join(me, ".ssh"), join(me, "Library", "Keychains"), join(magic, "apps")])
      mkdirSync(d, { recursive: true });
    writeFileSync(join(me, ".ssh", "id"), "key");
  });

  test.each([
    ["an ancestor of home", users],
    ["home", me],
    ["~/library, any case", "~/library/Keychains"],
    ["~/LIBRARY", "~/LIBRARY"],
    ["Magic's dir in NFD and another case", join(root, "m", "CAFE\u0301")],
  ])("never grants %s", async (_why, path) => {
    expect(await code(() => driver.items([{ path }], env2))).toBe("refused");
  });

  // A firmlink-like alias (macOS /System/Volumes/Data): realpath keeps the string, only dev+inode tells.
  describe("aliases of never-grantable folders", () => {
    const alias = "/fake-data";
    const unalias = (p: string) =>
      p === alias ? "/" : p.startsWith(`${alias}/`) ? p.slice(alias.length) : p;
    beforeEach(() => {
      mkdirSync(env2.paths.dataDir, { recursive: true });
      testing.identity = (p) => {
        try {
          const s = statSync(unalias(p));
          return `${s.dev}:${s.ino}`;
        } catch {
          return undefined;
        }
      };
    });
    afterEach(() => {
      testing.identity = undefined;
    });
    test.each([
      ["the volume root", () => alias],
      ["an ancestor of home", () => join(alias, dirname(me))],
      ["home", () => join(alias, me)],
      ["~/Library", () => join(alias, me, "Library")],
      ["inside ~/Library", () => join(alias, me, "Library", "Keychains")],
      ["the data dir", () => join(alias, env2.paths.dataDir)],
      ["inside the data dir", () => join(alias, env2.paths.dataDir, "grants.db")],
    ])("never grants %s through an alias", async (_why, path) => {
      expect(await code(() => driver.items([{ path: path() }], env2))).toBe("refused");
    });
    test("still grants a normal folder through the alias", () => {
      mkdirSync(join(me, "Documents"), { recursive: true });
      expect(driver.items([{ path: join(alias, me, "Documents") }], env2)).toHaveLength(1);
    });
  });

  test.skipIf(process.platform !== "darwin")(
    "never grants /System/Volumes/Data or home through it",
    async () => {
      const h = homedir();
      const e: DriverEnv = { home: h, paths: paths({ HOME: h }, "darwin") };
      for (const path of [
        "/System/Volumes/Data",
        `/System/Volumes/Data${h}`,
        `/System/Volumes/Data${e.paths.dataDir}`,
      ])
        expect(await code(() => driver.items([{ path }], e))).toBe("refused");
    },
  );

  test("an item on an ancestor of home covers nothing under it", async () => {
    const m = driver.methods.read;
    if (!m) throw new Error("read");
    const forged: GrantItem[] = [{ driver: "files", item: `read:${users}`, text: "", sensitive: true }];
    expect(await m.cover(m.parse({ path: "~/.ssh/id" }), forged, env2)).toBeUndefined();
  });

  test("call paths are compared case-folded on a case-insensitive disk only", async () => {
    const g = grant("~/work");
    const before = testing.caseInsensitive;
    try {
      testing.caseInsensitive = false;
      expect(await code(() => call("read", { path: "~/WORK/a.txt" }, g))).toBe("not-granted");
      testing.caseInsensitive = true;
      // Covered; on this (case-sensitive) disk the file then does not exist.
      expect(await code(() => call("read", { path: "~/WORK/a.txt" }, g))).toBe("failed");
    } finally {
      testing.caseInsensitive = before;
    }
  });

  test("a write through a dangling symlink is refused", async () => {
    symlinkSync(join(outside, "new.txt"), join(work, "d.txt"));
    expect(
      await code(() => call("write", { path: "~/work/d.txt", content: "x" }, grant("~/work", "write"))),
    ).toBe("refused");
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
  });

  test("a parent swapped for a symlink before the rename is refused", async () => {
    testing.beforeRename = () => {
      renameSync(join(work, "sub"), join(work, "sub-real"));
      symlinkSync(outside, join(work, "sub"));
    };
    try {
      expect(
        await code(() => call("write", { path: "~/work/sub/x.txt", content: "x" }, grant("~/work", "write"))),
      ).toBe("refused");
    } finally {
      testing.beforeRename = undefined;
    }
    expect(readdirSync(outside)).toEqual(["secret.txt"]);
    // The temp file moved with the real directory; it stays there, inside the grant, never as x.txt.
    expect(readdirSync(join(work, "sub-real"))).not.toContain("x.txt");
  });

  test("a write to a hard link never changes the file outside", async () => {
    linkSync(join(outside, "secret.txt"), join(work, "h.txt"));
    await call("write", { path: "~/work/h.txt", content: "x" }, grant("~/work", "write"));
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect(readFileSync(join(work, "h.txt"), "utf8")).toBe("x");
  });
});
