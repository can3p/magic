// The `files` driver: an app reads, lists, watches and writes the files and directories the user granted
// (core/drivers/README.md). Every path is resolved with realpath when the request is read and again on
// every call (in `cover` and once more in `run`), so `..` or a symlink, even one swapped in after the
// grant, cannot leave the granted path.
//
// Limits of what a path check can tell:
// - A hard link inside the grant to a file outside it is the same file, and nothing in the path says so:
//   a read sees that file's content. A write never changes it: writes replace the link with a new file
//   (temp file + rename), so the other name keeps its old content. Hence no `st_nlink` check.
// - Between the last check of the parent directory and `rename` a swap is still possible; Node has no
//   `renameat` on a held directory handle. The window is a few microseconds and needs a racing writer.
import { randomBytes } from "node:crypto";
import { type FSWatcher, watch as fsWatch, lstatSync, realpathSync, statSync } from "node:fs";
import { lstat, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  type Bytes,
  FILES_LIMITS,
  type FileEntry,
  type FileEvent,
  type FileStat,
  type FilesRequest,
  type GrantItem,
  type Json,
  TABLE_NAME,
} from "../../contracts.ts";
import { type CallContext, type Driver, type DriverEnv, DriverError, method } from "../driver.ts";

const MAX_PATH = 4096;

// ── Paths ──

/** `~/x` → `<home>/x`, then normalized: absolute, no `..`, no trailing slash. */
function expand(path: string, home: string): string {
  const p = path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;
  if (!isAbsolute(p)) throw new DriverError("invalid", `files: ${path} is not absolute or ~/`);
  return resolve(p);
}

/** Is `p` equal to or inside `dir`? Compares path segments, so /a/bc is not inside /a/b. */
export function within(p: string, dir: string): boolean {
  return p === dir || dir === "/" || p.startsWith(dir + sep);
}

/** Case-folded and NFC: how a case-insensitive, normalization-insensitive disk (APFS) compares names. */
const fold = (p: string): string => p.normalize("NFC").toLowerCase();

/** Test seams: the platform's path semantics and a hook in `write` between its checks and the rename. */
export const testing = {
  /** APFS: call paths are compared with grant paths case-folded. Refusals are always case-folded. */
  caseInsensitive: process.platform === "darwin",
  /** `dev:ino` of what `p` points to, undefined if it does not exist. Tests replace it to fake a firmlink. */
  identity: undefined as undefined | ((p: string) => string | undefined),
  beforeRename: undefined as undefined | ((dir: string) => void),
};

/** `within` as the disk sees it: folded on a case-insensitive platform. */
const withinOnDisk = (p: string, dir: string): boolean =>
  testing.caseInsensitive ? within(fold(p), fold(dir)) : within(p, dir);

/** The realpath of `p`, or of its deepest existing ancestor with the rest of `p` appended. */
function resolveExisting(p: string): string {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return resolve(realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return p;
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

const exists = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** `p` with the home directory shown as `~`. */
function shown(p: string, home = homedir()): string {
  const h = resolve(home);
  return p === h ? "~" : within(p, h) ? `~${p.slice(h.length)}` : p;
}

function identity(p: string): string | undefined {
  if (testing.identity) return testing.identity(p);
  try {
    const s = statSync(p);
    return `${s.dev}:${s.ino}`;
  } catch {
    return undefined;
  }
}

/**
 * Whether `p` is, by device and inode, `dir` or inside it (`inside`) or `dir` or inside `p` (`contains`),
 * whatever strings name them. macOS has more than one name for a folder (/System/Volumes/Data/Users/me is
 * ~), and realpath keeps them, so a string rule alone misses it.
 */
function sameFolder(p: string, dir: string, how: "inside" | "contains"): boolean {
  const want = identity(dir);
  if (want === undefined) return false;
  if (how === "inside") {
    for (let cur = p; ; cur = dirname(cur)) {
      if (identity(cur) === want) return true;
      if (dirname(cur) === cur) return false;
    }
  }
  // `dir` below `p`: find `p` plus the tail of `dir`'s path, for every tail.
  const parts = dir.split(sep).filter(Boolean);
  for (let i = 0; i <= parts.length; i++) if (identity(join(p, ...parts.slice(i))) === want) return true;
  return false;
}

/**
 * Throws `refused` for a path no grant may ever cover: `/`, home itself or anything containing it,
 * `~/Library`, and anything equal to, inside or containing Magic's apps, data, trash and Spotlight stub dir (~/Applications/Magic Apps; also when
 * device and inode say so: see {@link sameFolder}). Checks both
 * the given and resolved dirs, always case-folded and NFC (on APFS `~/library` is `~/Library`).
 */
function refuse(path: string, env: DriverEnv): void {
  const p = fold(path);
  const both = (d: string) => [fold(resolve(d)), fold(resolveExisting(resolve(d)))];
  const homes = both(env.home);
  const magicDirs = [
    env.paths.appsDir,
    env.paths.dataDir,
    env.paths.trashDir,
    join(env.home, "Applications", "Magic Apps"),
  ];
  const magic = magicDirs.flatMap(both);
  const real = resolveExisting(resolve(path));
  const ids = (dir: string, how: "inside" | "contains") =>
    [path, real].some((q) => sameFolder(resolve(q), dir, how));
  const why =
    p === "/"
      ? "the whole disk"
      : homes.some((h) => within(h, p))
        ? "the home directory"
        : homes.some((h) => within(p, join(h, "library")))
          ? "~/Library"
          : magic.some((d) => within(p, d) || within(d, p))
            ? "Magic's own files"
            : ids(env.home, "contains")
              ? "the home directory"
              : ids(join(env.home, "Library"), "inside")
                ? "~/Library"
                : magicDirs.some((d) => ids(d, "inside") || ids(d, "contains"))
                  ? "Magic's own files"
                  : undefined;
  if (why) throw new DriverError("refused", `files: ${shown(path, env.home)} is never grantable (${why})`);
}

function grantable(p: string, env: DriverEnv): boolean {
  try {
    refuse(p, env);
    return true;
  } catch {
    return false;
  }
}

/** The real path of a request or call, refused if never grantable. */
function real(path: string, env: DriverEnv): string {
  const p = resolveExisting(expand(path, env.home));
  refuse(p, env);
  return p;
}

// ── Items ──

type Access = "read" | "write";
type Key = { access: Access; watch: boolean; path: string };

const itemKey = (k: Key): string => `${k.access}${k.watch ? "+watch" : ""}:${k.path}`;

/** `read+watch:/a/b` → its parts; undefined for a key this driver did not make. */
function parseKey(item: string): Key | undefined {
  const m = /^(read|write)(\+watch)?:(\/.*)$/.exec(item);
  return m ? { access: m[1] as Access, watch: !!m[2], path: m[3] as string } : undefined;
}

function sheetText(k: Key, home: string): string {
  const verb = {
    read: "Read",
    "read+watch": "Read and watch",
    write: "Read and write",
    "write+watch": "Read, write and watch",
  }[`${k.access}${k.watch ? "+watch" : ""}`];
  return `${verb} ${shown(k.path, home)}`;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function checkPath(v: unknown, what: string): string {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_PATH || v.includes("\0"))
    throw new DriverError("invalid", `files: ${what} must be a path`);
  if (!(v === "~" || v.startsWith("~/") || v.startsWith("/")))
    throw new DriverError("invalid", `files: ${what} ${v} must be absolute or start with ~/`);
  return v;
}

function readRequest(v: unknown, i: number): FilesRequest {
  if (!isObj(v)) throw new DriverError("invalid", `files[${i}]: expected { path, access?, watch?, as? }`);
  for (const k of Object.keys(v))
    if (!["path", "access", "watch", "as"].includes(k))
      throw new DriverError("invalid", `files[${i}]: unknown key ${k}`);
  checkPath(v.path, `files[${i}].path`);
  if (v.access !== undefined && v.access !== "read" && v.access !== "write")
    throw new DriverError("invalid", `files[${i}].access must be "read" or "write"`);
  if (v.watch !== undefined && typeof v.watch !== "boolean")
    throw new DriverError("invalid", `files[${i}].watch must be true or false`);
  if (v.as !== undefined && (typeof v.as !== "string" || !TABLE_NAME.test(v.as)))
    throw new DriverError("invalid", `files[${i}].as must be a table name (a-z, 0-9, _)`);
  return v as FilesRequest;
}

/** The grant items of `capabilities.files`: one per entry, deduplicated by key. */
function items(request: unknown, env: DriverEnv): GrantItem[] {
  if (!Array.isArray(request)) throw new DriverError("invalid", "files: expected a list of { path, … }");
  const out = new Map<string, GrantItem>();
  const names = new Set<string>();
  request.forEach((v, i) => {
    const r = readRequest(v, i);
    if (r.as !== undefined) {
      if (names.has(r.as)) throw new DriverError("invalid", `files: two entries are named "${r.as}"`);
      names.add(r.as);
    }
    const k: Key = { access: r.access ?? "read", watch: r.watch ?? false, path: real(r.path, env) };
    const item = itemKey(k);
    out.set(item, { driver: "files", item, text: sheetText(k, env.home), sensitive: true });
  });
  return [...out.values()];
}

// ── Calls ──

type Need = "read" | "write" | "watch";

/** Does `item` cover `p` for `need`? An item on a never-grantable path (a stale or forged one) covers nothing. */
function covers(item: GrantItem, p: string, need: Need, env: DriverEnv): boolean {
  const k = item.driver === "files" ? parseKey(item.item) : undefined;
  if (!k || !withinOnDisk(p, k.path) || !grantable(k.path, env)) return false;
  return need === "read" || (need === "write" ? k.access === "write" : k.watch);
}

/** The allowed item covering `p` for `need`, the most specific (longest path) one. */
function coverOf(p: string, allowed: GrantItem[], need: Need, env: DriverEnv): GrantItem | undefined {
  const len = (g: GrantItem) => parseKey(g.item)?.path.length ?? 0;
  return allowed.filter((g) => covers(g, p, need, env)).sort((a, b) => len(b) - len(a))[0];
}

/** Resolve again when the call runs (the tree may have changed since `cover`) and recheck the item. */
function realIn(path: string, ctx: CallContext, need: Need): string {
  const p = real(path, ctx.env);
  if (!covers(ctx.item, p, need, ctx.env))
    throw new DriverError("refused", `files: ${shown(p, ctx.env.home)} left the granted path`);
  return p;
}

const REASONS: Record<string, string> = {
  ENOENT: "no such file or directory",
  EISDIR: "is a directory",
  ENOTDIR: "is not a directory",
  EACCES: "permission denied",
  EPERM: "permission denied",
};
function fail(e: unknown, p: string): never {
  if (e instanceof DriverError) throw e;
  const code = (e as { code?: string }).code ?? "";
  throw new DriverError(
    "failed",
    `files: ${shown(p)}: ${REASONS[code] ?? String((e as Error).message ?? e)}`,
  );
}

async function statOf(p: string): Promise<FileStat> {
  const s = await stat(p).catch((e) => fail(e, p));
  return { path: p, size: s.size, mtime: Math.round(s.mtimeMs), dir: s.isDirectory() };
}

type PathArgs = { path: string };
type ReadArgs = PathArgs & { as: "text" | "bytes" };
type WriteArgs = PathArgs & { content: string | Bytes; size: number };

function parsePath(args: Json): PathArgs & { raw: Record<string, Json> } {
  if (!isObj(args)) throw new DriverError("invalid", "files: expected { path }");
  return { path: checkPath(args.path, "path"), raw: args as Record<string, Json> };
}

/** The audit line: method and the path, home shown as `~`. */
const summaryOf = (m: string) => (a: PathArgs) =>
  `${m} ${a.path.startsWith("~") ? a.path : shown(resolve(a.path))}`;
const coverFor = (need: Need) => (a: PathArgs, allowed: GrantItem[], env: DriverEnv) =>
  coverOf(real(a.path, env), allowed, need, env);

const tooBig = (p: string) =>
  new DriverError("limit", `files: ${shown(p)} is over ${FILES_LIMITS.maxReadBytes} bytes`);

const read = method<ReadArgs>({
  kind: "read",
  parse(args) {
    const { path, raw } = parsePath(args);
    const as = raw.as ?? "text";
    if (as !== "text" && as !== "bytes")
      throw new DriverError("invalid", 'files: as must be "text" or "bytes"');
    return { path, as };
  },
  cover: coverFor("read"),
  summary: summaryOf("read"),
  async run(a, ctx) {
    const p = realIn(a.path, ctx, "read");
    const s = await stat(p).catch((e) => fail(e, p));
    if (s.isDirectory()) fail({ code: "EISDIR" }, p);
    if (s.size > FILES_LIMITS.maxReadBytes) throw tooBig(p);
    const buf = await readFile(p).catch((e) => fail(e, p));
    if (buf.length > FILES_LIMITS.maxReadBytes) throw tooBig(p);
    return a.as === "bytes" ? { base64: buf.toString("base64") } : buf.toString("utf8");
  },
  bytes: (_a, r) =>
    typeof r === "string"
      ? Buffer.byteLength(r)
      : isObj(r)
        ? Buffer.byteLength(String(r.base64), "base64")
        : undefined,
});

const statMethod = method<PathArgs>({
  kind: "read",
  parse: (args) => ({ path: parsePath(args).path }),
  cover: coverFor("read"),
  summary: summaryOf("stat"),
  run: async (a, ctx) => statOf(realIn(a.path, ctx, "read")),
});

const list = method<PathArgs>({
  kind: "read",
  parse: (args) => ({ path: parsePath(args).path }),
  cover: coverFor("read"),
  summary: summaryOf("list"),
  async run(a, ctx) {
    const p = realIn(a.path, ctx, "read");
    const names = await readdir(p).catch((e) => fail(e, p));
    const out: FileEntry[] = [];
    for (const name of names.sort()) {
      // lstat: a symlink in the listing says nothing about what it points at.
      const s = await lstat(join(p, name)).catch(() => undefined);
      if (s) out.push({ name, size: s.size, mtime: Math.round(s.mtimeMs), dir: s.isDirectory() });
    }
    return out;
  },
});

const watch = method<PathArgs>({
  kind: "read",
  stream: true,
  parse: (args) => ({ path: parsePath(args).path }),
  cover: coverFor("watch"),
  summary: summaryOf("watch"),
  async run(a, ctx) {
    const p = realIn(a.path, ctx, "watch");
    const first = await statOf(p);
    if (ctx.signal.aborted) return first;
    // A file is watched through its directory, so a replace-by-rename (how most tools save) still fires.
    const dir = first.dir ? p : dirname(p);
    const only = first.dir ? undefined : basename(p);
    const changed = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const paths = [...changed];
      changed.clear();
      for (const path of paths) {
        if (ctx.signal.aborted) return;
        ctx.push({ path, kind: exists(path) ? "change" : "delete" } satisfies FileEvent);
      }
    };
    let watcher: FSWatcher;
    try {
      watcher = fsWatch(dir, { recursive: first.dir, persistent: false }, (_ev, name) => {
        if (ctx.signal.aborted) return;
        const n = name?.toString();
        if (only !== undefined && n !== only) return;
        changed.add(only !== undefined ? p : n ? join(dir, n) : dir);
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, FILES_LIMITS.watchDebounceMs);
      });
    } catch (e) {
      return fail(e, p);
    }
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      changed.clear();
      watcher.close();
    };
    watcher.on("error", stop);
    ctx.signal.addEventListener("abort", stop, { once: true });
    return first;
  },
});

const write = method<WriteArgs>({
  kind: "write",
  parse(args) {
    const { path, raw } = parsePath(args);
    const c = raw.content;
    let size: number;
    if (typeof c === "string") size = Buffer.byteLength(c);
    else if (isObj(c) && typeof c.base64 === "string" && Object.keys(c).length === 1)
      size = Buffer.byteLength(c.base64, "base64");
    else throw new DriverError("invalid", "files: content must be a string or { base64 }");
    if (size > FILES_LIMITS.maxWriteBytes)
      throw new DriverError("limit", `files: content is over ${FILES_LIMITS.maxWriteBytes} bytes`);
    return { path, content: c as string | Bytes, size };
  },
  cover(a, allowed, env) {
    const p = real(a.path, env);
    const item = coverOf(p, allowed, "write", env);
    if (item && !exists(dirname(p)))
      throw new DriverError("failed", `files: ${shown(dirname(p), env.home)} does not exist`);
    return item;
  },
  summary: summaryOf("write"),
  async run(a, ctx) {
    const p = realIn(a.path, ctx, "write");
    const dir = dirname(p);
    // `p` is a real path, so a symlink here is a dangling one (realpath could not follow it).
    const link = await lstat(p).catch(() => undefined);
    if (link?.isSymbolicLink())
      throw new DriverError("refused", `files: ${shown(p, ctx.env.home)} is a symlink`);
    const s = await stat(p).catch(() => undefined);
    if (s?.isDirectory()) fail({ code: "EISDIR" }, p);
    /** The directory is still the checked one: no symlink swapped in for it or above it. */
    const sameDir = () => {
      let now: string | undefined;
      try {
        now = realpathSync(dir);
      } catch {}
      if (now !== dir)
        throw new DriverError("refused", `files: ${shown(dir, ctx.env.home)} changed during the write`);
    };
    const data =
      typeof a.content === "string"
        ? Buffer.from(a.content, "utf8")
        : Buffer.from(a.content.base64, "base64");
    // Temp file + rename in the same directory: a reader never sees half a file.
    const tmp = join(dir, `.${basename(p)}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      sameDir();
      await writeFile(tmp, data, { flag: "wx", mode: s ? s.mode & 0o777 : 0o644 });
      testing.beforeRename?.(dir);
      sameDir();
      await rename(tmp, p);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      fail(e, p);
    }
    return null;
  },
  bytes: (a) => a.size,
});

export const driver: Driver = {
  key: "files",
  items,
  methods: { read, stat: statMethod, list, watch, write } as Driver["methods"],
};
