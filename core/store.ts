// The app store: one directory and one git repo per app (isomorphic-git, no system git). Every create,
// write and revert is exactly one commit. Writes are all-or-nothing: everything is checked before the disk
// is touched.
import * as fs from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import git from "isomorphic-git";
import {
  type AppJson,
  DATA_PREFIX,
  type FilePatch,
  type FileWrite,
  type HistoryEntry,
  isAppName,
  isAppPath,
  isDataPath,
  MAX_APP_BYTES,
  MAX_DATA_FILE_BYTES,
  MAX_FILE_BYTES,
  REV,
  ToolError,
  type WriteError,
} from "./contracts.ts";
import { type ReadCandidate, checkDatasets as realCheckDatasets } from "./datasets.ts";
import { isTranspiled, transpile } from "./transpile.ts";

const AUTHOR = { name: "Magic", email: "magic@localhost" };
export const shortRev = (oid: string): string => oid.slice(0, 7);

export type WriteRequest = { files?: FileWrite[]; patches?: FilePatch[]; delete?: string[] };
/** File content: text, bytes, or null for deleted. */
export type Content = string | Uint8Array | null;
/** A candidate written to the working tree, not yet committed: the files it changed. */
export type Staged = { pending: Map<string, Content>; appJsonChanged: boolean };
export type StageOutcome = { ok: true; staged: Staged } | { ok: false; errors: WriteError[] };
export type DatasetCheck = (read: ReadCandidate, changedPaths: string[]) => Promise<WriteError[]>;

const byteLength = (s: string) => Buffer.byteLength(s);
const decoder = new TextDecoder("utf-8", { fatal: true });
/** The bytes as UTF-8 text, or undefined if they are not valid UTF-8. */
export function asText(bytes: Uint8Array): string | undefined {
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export class AppStore {
  constructor(
    readonly appsDir: string,
    private checkDatasets: DatasetCheck = realCheckDatasets,
  ) {}

  dir(name: string): string {
    return join(this.appsDir, name);
  }

  async exists(name: string): Promise<boolean> {
    return fs.existsSync(join(this.dir(name), "app.json"));
  }

  /** Does `<appsDir>/<name>/app.json` parse, with `name` equal to the directory and a valid app name? */
  async valid(name: string): Promise<boolean> {
    if (!isAppName(name)) return false;
    try {
      const j = JSON.parse(await Bun.file(join(this.dir(name), "app.json")).text());
      return j?.name === name && typeof j.title === "string";
    } catch {
      return false;
    }
  }

  /** Give a directory without a git repo one, with a first commit of its files. */
  async ensureRepo(name: string): Promise<void> {
    const dir = this.dir(name);
    if (fs.existsSync(join(dir, ".git"))) {
      const hasCommit = await this.head(name).then(
        () => true,
        () => false,
      );
      if (hasCommit) return;
    } else await git.init({ fs, dir, defaultBranch: "main" });
    for (const f of await this.list(name)) await git.add({ fs, dir, filepath: f.path });
    await git.commit({ fs, dir, message: `Import ${name}`, author: AUTHOR, committer: AUTHOR });
  }

  async readAppJson(name: string): Promise<AppJson> {
    try {
      const j = JSON.parse(await Bun.file(join(this.dir(name), "app.json")).text()) as AppJson;
      return { ...j, name, title: typeof j.title === "string" ? j.title : name };
    } catch {
      return { name, title: name };
    }
  }

  async head(name: string): Promise<string> {
    return git.resolveRef({ fs, dir: this.dir(name), ref: "HEAD" });
  }

  /** All files of the app (relative paths, sorted) with their sizes. */
  async list(name: string): Promise<{ path: string; bytes: number }[]> {
    const root = this.dir(name);
    const out: { path: string; bytes: number }[] = [];
    const walk = async (rel: string): Promise<void> => {
      for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
        if (e.name.startsWith(".")) continue;
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(p);
        else if (e.isFile()) out.push({ path: p, bytes: (await stat(join(root, p))).size });
      }
    };
    await walk("");
    return out.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** The file's bytes, or undefined if there is no such file. */
  async readBytes(name: string, path: string): Promise<Uint8Array | undefined> {
    if (!isAppPath(path)) return undefined;
    const f = Bun.file(join(this.dir(name), path));
    return (await f.exists()) ? new Uint8Array(await f.arrayBuffer()) : undefined;
  }

  /** The file as text, or undefined if there is no such file or it is not valid UTF-8. */
  async read(name: string, path: string): Promise<string | undefined> {
    const bytes = await this.readBytes(name, path);
    return bytes && asText(bytes);
  }

  /** Check everything a set of final file contents must satisfy; returns the errors found. */
  private check(contents: Map<string, string>): WriteError[] {
    const errors: WriteError[] = [];
    for (const [path, content] of contents) {
      if (path === "app.json") {
        try {
          const j = JSON.parse(content);
          if (!j || typeof j !== "object" || typeof j.title !== "string")
            errors.push({ path, kind: "path", message: "app.json must be an object with a string title" });
        } catch (e) {
          errors.push({ path, kind: "path", message: `app.json is not valid JSON: ${(e as Error).message}` });
        }
      }
      if (!isTranspiled(path)) continue;
      const r = transpile(path, content);
      if ("error" in r) errors.push({ path, kind: "transpile", ...r.error });
    }
    return errors;
  }

  /**
   * Static checks of a change to files: paths, patches (each `old` once), sizes, base64 only under
   * `data/`, transpile, app.json and the datasets it touches. `current` reads the files the change starts
   * from. Touches nothing.
   */
  private async plan(
    req: WriteRequest,
    existing: Map<string, number>,
    current: (path: string) => Promise<Uint8Array | undefined>,
    checkDatasets: DatasetCheck,
  ): Promise<{ pending: Map<string, Content>; errors: WriteError[] }> {
    const errors: WriteError[] = [];
    const bad = (path: string, message: string) => errors.push({ path, kind: "path", message });
    const pending = new Map<string, Content>();
    const written = new Set<string>();
    const contentOf = async (path: string): Promise<string | Uint8Array | undefined> =>
      pending.has(path) ? (pending.get(path) ?? undefined) : current(path);
    const fileOk = (path: string, size?: number): boolean => {
      if (!isAppPath(path)) {
        bad(path, `invalid path "${path}"`);
        return false;
      }
      const max = isDataPath(path) ? MAX_DATA_FILE_BYTES : MAX_FILE_BYTES;
      if (size !== undefined && size > max) {
        bad(path, `${path} is larger than ${max} bytes`);
        return false;
      }
      return true;
    };

    for (const f of req.files ?? []) {
      if (!fileOk(f.path)) continue;
      if (f.encoding === "base64") {
        if (!isDataPath(f.path)) {
          bad(f.path, `base64 is only allowed under ${DATA_PREFIX}; ${f.path} is text`);
          continue;
        }
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(f.content) || f.content.length % 4 !== 0) {
          bad(f.path, `${f.path}: content is not valid base64`);
          continue;
        }
        const bytes = new Uint8Array(Buffer.from(f.content, "base64"));
        if (!fileOk(f.path, bytes.byteLength)) continue;
        pending.set(f.path, bytes);
      } else {
        if (!fileOk(f.path, byteLength(f.content))) continue;
        pending.set(f.path, f.content);
      }
      written.add(f.path);
    }
    for (const p of req.patches ?? []) {
      if (!fileOk(p.path)) continue;
      const cur = await contentOf(p.path);
      if (cur === undefined) {
        errors.push({ path: p.path, kind: "patch", message: `cannot patch ${p.path}: no such file` });
        continue;
      }
      const text = typeof cur === "string" ? cur : asText(cur);
      if (text === undefined) {
        errors.push({ path: p.path, kind: "patch", message: `cannot patch ${p.path}: not a text file` });
        continue;
      }
      const first = p.old === "" ? -1 : text.indexOf(p.old);
      const count = first < 0 ? 0 : text.indexOf(p.old, first + 1) < 0 ? 1 : 2;
      if (count !== 1) {
        const why =
          p.old === "" ? "old is empty" : count === 0 ? "old not found" : "old occurs more than once";
        errors.push({ path: p.path, kind: "patch", message: `patch of ${p.path} refused: ${why}` });
        continue;
      }
      const next = text.slice(0, first) + p.new + text.slice(first + p.old.length);
      if (!fileOk(p.path, byteLength(next))) continue;
      pending.set(p.path, next);
      written.add(p.path);
    }
    for (const path of req.delete ?? []) {
      if (!fileOk(path)) continue;
      if (path === "app.json") {
        bad(path, "app.json cannot be deleted");
        continue;
      }
      if (!existing.has(path) && !written.has(path)) {
        bad(path, `cannot delete ${path}: no such file`);
        continue;
      }
      pending.set(path, null);
      written.delete(path);
    }

    // App size after the write.
    const sizes = new Map(existing);
    for (const [path, c] of pending) {
      if (c === null) sizes.delete(path);
      else sizes.set(path, typeof c === "string" ? byteLength(c) : c.byteLength);
    }
    const total = [...sizes.values()].reduce((a, b) => a + b, 0);
    if (total > MAX_APP_BYTES)
      errors.push({ kind: "path", message: `the app would exceed ${MAX_APP_BYTES} bytes` });

    const texts = new Map<string, string>();
    for (const p of written) {
      const c = pending.get(p);
      if (typeof c === "string") texts.set(p, c);
    }
    errors.push(...this.check(texts));

    const changed = [...pending.keys()];
    if (changed.some(isDataPath)) {
      const read: ReadCandidate = async (path) => {
        const c = await contentOf(path);
        return typeof c === "string" ? new TextEncoder().encode(c) : c;
      };
      errors.push(...(await checkDatasets(read, changed)));
    }
    return { pending, errors };
  }

  /**
   * Static checks, then write the candidate into the working tree (not the index, not a commit).
   * Nothing is touched when anything is wrong. Pair with {@link commit} or {@link restore}.
   */
  async stage(name: string, req: WriteRequest): Promise<StageOutcome> {
    const existing = new Map((await this.list(name)).map((f) => [f.path, f.bytes]));
    const { pending, errors } = await this.plan(
      req,
      existing,
      (p) => this.readBytes(name, p),
      this.checkDatasets,
    );
    if (errors.length > 0) return { ok: false, errors };
    return { ok: true, staged: await this.apply(name, pending) };
  }

  /** Put `pending` into the working tree; on a disk error put the tree back and throw. */
  private async apply(name: string, pending: Map<string, Content>): Promise<Staged> {
    const dir = this.dir(name);
    const oldJson = pending.has("app.json") ? await this.read(name, "app.json") : undefined;
    const staged: Staged = {
      pending,
      appJsonChanged: false,
    };
    try {
      for (const [path, content] of pending) {
        const abs = join(dir, path);
        if (content === null) {
          await rm(abs, { force: true });
          await this.pruneEmptyDirs(dir, dirname(abs));
        } else {
          await mkdir(dirname(abs), { recursive: true });
          await Bun.write(abs, content);
        }
      }
    } catch (e) {
      await this.restore(name, staged).catch(() => {});
      throw e;
    }
    const json = pending.get("app.json");
    staged.appJsonChanged =
      json !== undefined &&
      (json === null ? undefined : typeof json === "string" ? json : asText(json)) !== oldJson;
    return staged;
  }

  /** Put the working tree back to HEAD for the files the candidate touched, removing files it added. */
  async restore(name: string, staged: Staged): Promise<void> {
    const dir = this.dir(name);
    const oid = await this.head(name);
    for (const path of staged.pending.keys()) {
      const abs = join(dir, path);
      let blob: Uint8Array | undefined;
      try {
        blob = (await git.readBlob({ fs, dir, oid, filepath: path })).blob;
      } catch {}
      if (blob) {
        await mkdir(dirname(abs), { recursive: true });
        await Bun.write(abs, blob);
      } else {
        await rm(abs, { force: true });
        await this.pruneEmptyDirs(dir, dirname(abs));
      }
    }
  }

  /** Commit a staged candidate: one commit, returns the short rev. */
  async commit(name: string, staged: Staged, message: string): Promise<string> {
    const dir = this.dir(name);
    for (const [path, content] of staged.pending) {
      if (content === null) await git.remove({ fs, dir, filepath: path });
      else await git.add({ fs, dir, filepath: path });
    }
    const oid = await git.commit({ fs, dir, message, author: AUTHOR, committer: AUTHOR });
    return shortRev(oid);
  }

  /** Create the app directory, repo, app.json and files as one commit. Throws ToolError if invalid. */
  async create(appJson: AppJson, files: FileWrite[], message: string): Promise<string> {
    if (files.some((f) => f.path === "app.json"))
      throw new ToolError("app.json is made by app_create from its arguments");
    const { pending, errors } = await this.plan(
      { files },
      new Map(),
      async () => undefined,
      this.checkDatasets,
    );
    if (errors.length > 0) {
      throw new ToolError(
        errors
          .map((e) => `${e.path ?? ""}${e.line ? `:${e.line}:${e.column}` : ""} ${e.message}`.trim())
          .join("\n"),
      );
    }
    pending.set("app.json", `${JSON.stringify(appJson, null, 2)}\n`);
    const dir = this.dir(appJson.name);
    try {
      await mkdir(dir, { recursive: true });
      await git.init({ fs, dir, defaultBranch: "main" });
      const staged = await this.apply(appJson.name, pending);
      return await this.commit(appJson.name, staged, message);
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  private async pruneEmptyDirs(root: string, from: string): Promise<void> {
    let d = from;
    while (d.length > root.length && (await readdir(d)).length === 0) {
      await rm(d, { recursive: true });
      d = dirname(d);
    }
  }

  /** Commits, newest first. */
  async history(name: string, limit = 20): Promise<HistoryEntry[]> {
    const log = await git.log({ fs, dir: this.dir(name), depth: Math.max(1, limit) });
    return log.map((e) => ({
      rev: shortRev(e.oid),
      message: e.commit.message.trim(),
      ts: e.commit.committer.timestamp * 1000,
    }));
  }

  /** Resolve a REV (sha prefix, HEAD, HEAD~n) to a full commit oid. */
  async resolveRev(name: string, rev: string): Promise<string> {
    if (!REV.test(rev)) throw new ToolError(`"${rev}" is not a rev: use a hex sha (4-40 chars) or HEAD~n`);
    const dir = this.dir(name);
    try {
      if (rev.startsWith("HEAD")) {
        const n = rev === "HEAD" ? 0 : Number(rev.slice(5));
        const log = await git.log({ fs, dir, depth: n + 1 });
        const entry = log[n];
        if (!entry) throw new ToolError(`${name} has no ${rev}`);
        return entry.oid;
      }
      const oid = await git.expandOid({ fs, dir, oid: rev });
      await git.readCommit({ fs, dir, oid });
      return oid;
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError(`${name} has no commit ${rev}`);
    }
  }

  /**
   * Stage the tree of `rev` (files of `rev` restored, files it lacks deleted), to be committed as a new
   * commit like any change. Returns what to commit it as.
   */
  async stageRevert(name: string, rev: string): Promise<{ staged: Staged; message: string }> {
    const dir = this.dir(name);
    const target = await this.resolveRev(name, rev);
    const wanted = await git.listFiles({ fs, dir, ref: target });
    const pending = new Map<string, Content>();
    for (const path of wanted) {
      const { blob } = await git.readBlob({ fs, dir, oid: target, filepath: path });
      const now = await this.readBytes(name, path);
      if (!now || !Buffer.from(now).equals(blob)) pending.set(path, blob);
    }
    const keep = new Set(wanted);
    for (const f of await this.list(name)) if (!keep.has(f.path)) pending.set(f.path, null);
    return { staged: await this.apply(name, pending), message: `Revert to ${shortRev(target)}` };
  }
}
