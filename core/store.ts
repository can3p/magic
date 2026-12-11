// The app store: one directory and one git repo per app (isomorphic-git, no system git). Every create,
// write and revert is exactly one commit. Writes are all-or-nothing: everything is checked before the disk
// is touched.
import * as fs from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import git from "isomorphic-git";
import {
  type AppJson,
  type FilePatch,
  type FileWrite,
  isAppName,
  isAppPath,
  MAX_APP_BYTES,
  MAX_FILE_BYTES,
  REV,
  ToolError,
  type WriteError,
} from "./contracts.ts";
import { isTranspiled, transpile } from "./transpile.ts";

const AUTHOR = { name: "Magic", email: "magic@localhost" };
export const shortRev = (oid: string): string => oid.slice(0, 7);

export type WriteRequest = { files?: FileWrite[]; patches?: FilePatch[]; delete?: string[] };
export type WriteOutcome = { ok: true; rev: string } | { ok: false; errors: WriteError[] };

const byteLength = (s: string) => Buffer.byteLength(s);

export class AppStore {
  constructor(readonly appsDir: string) {}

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

  async read(name: string, path: string): Promise<string | undefined> {
    if (!isAppPath(path)) return undefined;
    const f = Bun.file(join(this.dir(name), path));
    return (await f.exists()) ? f.text() : undefined;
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

  /** Validate and apply a write as one commit. Nothing is touched when anything is wrong. */
  async write(name: string, req: WriteRequest, message = "Update"): Promise<WriteOutcome> {
    const errors: WriteError[] = [];
    const bad = (path: string, message: string) => errors.push({ path, kind: "path", message });
    const existing = new Map((await this.list(name)).map((f) => [f.path, f.bytes]));
    /** Pending content: a string, or null for deleted. */
    const pending = new Map<string, string | null>();
    const written = new Set<string>();
    const contentOf = async (path: string): Promise<string | undefined> => {
      if (pending.has(path)) return pending.get(path) ?? undefined;
      return this.read(name, path);
    };
    const fileOk = (path: string, content?: string): boolean => {
      if (!isAppPath(path)) {
        bad(path, `invalid path "${path}"`);
        return false;
      }
      if (content !== undefined && byteLength(content) > MAX_FILE_BYTES) {
        bad(path, `${path} is larger than ${MAX_FILE_BYTES} bytes`);
        return false;
      }
      return true;
    };

    for (const f of req.files ?? []) {
      if (!fileOk(f.path, f.content)) continue;
      pending.set(f.path, f.content);
      written.add(f.path);
    }
    for (const p of req.patches ?? []) {
      if (!fileOk(p.path)) continue;
      const cur = await contentOf(p.path);
      if (cur === undefined) {
        errors.push({ path: p.path, kind: "patch", message: `cannot patch ${p.path}: no such file` });
        continue;
      }
      const first = p.old === "" ? -1 : cur.indexOf(p.old);
      const count = first < 0 ? 0 : cur.indexOf(p.old, first + 1) < 0 ? 1 : 2;
      if (count !== 1) {
        const why =
          p.old === "" ? "old is empty" : count === 0 ? "old not found" : "old occurs more than once";
        errors.push({ path: p.path, kind: "patch", message: `patch of ${p.path} refused: ${why}` });
        continue;
      }
      const next = cur.slice(0, first) + p.new + cur.slice(first + p.old.length);
      if (!fileOk(p.path, next)) continue;
      pending.set(p.path, next);
      written.add(p.path);
    }
    for (const path of req.delete ?? []) {
      if (!fileOk(path)) continue;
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
      else sizes.set(path, byteLength(c));
    }
    const total = [...sizes.values()].reduce((a, b) => a + b, 0);
    if (total > MAX_APP_BYTES)
      errors.push({ kind: "path", message: `the app would exceed ${MAX_APP_BYTES} bytes` });

    errors.push(
      ...this.check(new Map([...written].map((p) => [p, pending.get(p) as string] as [string, string]))),
    );
    if (errors.length > 0) return { ok: false, errors };

    const rev = await this.commitChanges(name, pending, message);
    return { ok: true, rev };
  }

  /** Create the app directory, repo, app.json and files as one commit. Throws ToolError if invalid. */
  async create(appJson: AppJson, files: FileWrite[], message: string): Promise<string> {
    const pending = new Map<string, string | null>();
    const errors: WriteError[] = [];
    for (const f of files) {
      if (!isAppPath(f.path))
        errors.push({ path: f.path, kind: "path", message: `invalid path "${f.path}"` });
      else if (f.path === "app.json")
        errors.push({
          path: f.path,
          kind: "path",
          message: "app.json is made by app_create from its arguments",
        });
      else if (byteLength(f.content) > MAX_FILE_BYTES)
        errors.push({
          path: f.path,
          kind: "path",
          message: `${f.path} is larger than ${MAX_FILE_BYTES} bytes`,
        });
      else pending.set(f.path, f.content);
    }
    const total = [...pending.values()].reduce((a, c) => a + byteLength(c ?? ""), 0);
    if (total > MAX_APP_BYTES)
      errors.push({ kind: "path", message: `the app would exceed ${MAX_APP_BYTES} bytes` });
    errors.push(...this.check(new Map([...pending].map(([p, c]) => [p, c as string] as [string, string]))));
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
      return await this.commitChanges(appJson.name, pending, message);
    } catch (e) {
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  /** Write/delete the pending files, stage them and commit. */
  private async commitChanges(
    name: string,
    pending: Map<string, string | null>,
    message: string,
  ): Promise<string> {
    const dir = this.dir(name);
    for (const [path, content] of pending) {
      const abs = join(dir, path);
      if (content === null) {
        await rm(abs, { force: true });
        await this.pruneEmptyDirs(dir, dirname(abs));
        await git.remove({ fs, dir, filepath: path });
      } else {
        await mkdir(dirname(abs), { recursive: true });
        await Bun.write(abs, content);
        await git.add({ fs, dir, filepath: path });
      }
    }
    const oid = await git.commit({ fs, dir, message, author: AUTHOR, committer: AUTHOR });
    return shortRev(oid);
  }

  private async pruneEmptyDirs(root: string, from: string): Promise<void> {
    let d = from;
    while (d.length > root.length && (await readdir(d)).length === 0) {
      await rm(d, { recursive: true });
      d = dirname(d);
    }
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

  /** A new commit whose tree is that of `rev`: files of `rev` restored, files it lacks deleted. */
  async revert(name: string, rev: string): Promise<{ rev: string }> {
    const dir = this.dir(name);
    const target = await this.resolveRev(name, rev);
    const wanted = await git.listFiles({ fs, dir, ref: target });
    const current = (await this.list(name)).map((f) => f.path);
    for (const path of wanted) {
      const { blob } = await git.readBlob({ fs, dir, oid: target, filepath: path });
      const abs = join(dir, path);
      await mkdir(dirname(abs), { recursive: true });
      await Bun.write(abs, blob);
      await git.add({ fs, dir, filepath: path });
    }
    const keep = new Set(wanted);
    for (const path of current) {
      if (keep.has(path)) continue;
      await rm(join(dir, path), { force: true });
      await this.pruneEmptyDirs(dir, dirname(join(dir, path)));
      await git.remove({ fs, dir, filepath: path });
    }
    const oid = await git.commit({
      fs,
      dir,
      message: `Revert to ${shortRev(target)}`,
      author: AUTHOR,
      committer: AUTHOR,
    });
    return { rev: shortRev(oid) };
  }
}
