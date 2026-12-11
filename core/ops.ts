// CoreOps: what each MCP tool does, plus the app lifecycle the host needs (ports, registry, summaries), the
// try → decide → swap flow for every change, user-data routing and app deletion.
import { existsSync, mkdirSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type AppSummary,
  appDataDir,
  appOrigin,
  CHECKS_FILE,
  type ChangeResult,
  CONFIRM_TIMEOUT_MS,
  type CoreEvent,
  type CoreOps,
  DEFAULT_ENTRY,
  DEFAULT_PINS,
  DEFAULT_WINDOW,
  EVAL_MAX_CHARS,
  type Frame,
  isAppName,
  isAppPath,
  type LoadResult,
  type PageError,
  type Paths,
  type Pins,
  PORT_RANGE,
  READY_TIMEOUT_MS,
  type Registry,
  type RuntimeToCore,
  SHADOW_TIMEOUT_MS,
  ToolError,
  trashName,
  type WriteError,
} from "./contracts.ts";
import { checkDatasets as realCheckDatasets } from "./datasets.ts";
import { type DataMessage, Hub, type RuntimeNote, type Sock } from "./hub.ts";
import { loadRegistry, saveRegistry } from "./registry.ts";
import { type AppServer, startAppServer } from "./serve.ts";
import { AppStore, asText, type DatasetCheck, type Staged, shortRev } from "./store.ts";
import { openUserData as realOpenUserData, type UserData } from "./userdata.ts";

export type OpsDeps = {
  paths: Paths;
  /** Core → host events (stdout in the real core). */
  emit: (event: CoreEvent) => void;
  readyTimeoutMs?: number;
  snapshotTimeoutMs?: number;
  /** How long to wait for a shadow's `attempt` and for `swapped`. Default SHADOW_TIMEOUT_MS. */
  shadowTimeoutMs?: number;
  /** How long app_eval waits for the page. Default SHADOW_TIMEOUT_MS. */
  evalTimeoutMs?: number;
  /** How long app_delete waits for the user. Default CONFIRM_TIMEOUT_MS. */
  confirmTimeoutMs?: number;
  /** Opens an app's user data in a directory. Default `core/userdata.ts`. */
  openUserData?: (dir: string) => UserData;
  /** Validates the datasets a write touches. Default `core/datasets.ts`. */
  checkDatasets?: DatasetCheck;
  /** Moves a folder (the trash move; falls back to copy and remove across devices). Default fs rename. */
  rename?: (from: string, to: string) => Promise<void>;
};

export type Core = CoreOps & {
  /** Load the registry and start every registered app's port. */
  start(): Promise<void>;
  stop(): Promise<void>;
  list(): Promise<AppSummary[]>;
  setFrame(name: string, frame: Frame): Promise<void>;
  /** Host `app.pin`: merge into the app's pins, save, emit `apps.changed`. */
  pin(name: string, pins: Partial<Pins>): Promise<AppSummary>;
  /** Host `app.delete`: delete an app the user already confirmed; waits for its pending operations. */
  deleteApp(name: string): Promise<void>;
  /** Host `confirm.answer`: the user's answer to a `confirm` event. Unknown or late ids are ignored. */
  answerConfirm(id: number, ok: boolean): void;
};

const HELLO = (title: string) =>
  `import { render } from "preact";\n\nrender(<h1>${title.replace(/[<>{}&]/g, "")}</h1>, document.body);\n`;

export function createOps(deps: OpsDeps): Core {
  const { paths, emit } = deps;
  const readyTimeout = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const shadowTimeout = deps.shadowTimeoutMs ?? SHADOW_TIMEOUT_MS;
  const evalTimeout = deps.evalTimeoutMs ?? SHADOW_TIMEOUT_MS;
  const confirmTimeout = deps.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS;
  const openUserData = deps.openUserData ?? realOpenUserData;
  const move = deps.rename ?? rename;
  const hub = new Hub(deps.snapshotTimeoutMs);
  const store = new AppStore(paths.appsDir, deps.checkDatasets ?? realCheckDatasets);
  let registry: Registry = { version: 2, apps: {} };
  const servers = new Map<string, AppServer>();
  const locks = new Map<string, Promise<unknown>>();
  const userData = new Map<string, UserData>();
  const confirms = new Map<number, (ok: boolean) => void>();
  let confirmId = 0;
  let candidateSeq = 0;

  const save = () => saveRegistry(paths.registry, registry);
  const newEntry = (port: number): Registry["apps"][string] => ({
    id: Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex"),
    port,
    createdAt: new Date().toISOString(),
    pins: { ...DEFAULT_PINS },
  });
  const unverified = { verified: false, checks: [] };

  async function summary(name: string): Promise<AppSummary> {
    const reg = registry.apps[name] as Registry["apps"][string];
    const json = await store.readAppJson(name);
    const w = json.window ?? {};
    return {
      name,
      id: reg.id,
      title: json.title,
      ...(json.description !== undefined && { description: json.description }),
      port: reg.port,
      url: `${appOrigin(reg.port)}/`,
      window: {
        width: w.width ?? DEFAULT_WINDOW.width,
        height: w.height ?? DEFAULT_WINDOW.height,
        ...(w.minWidth !== undefined && { minWidth: w.minWidth }),
        ...(w.minHeight !== undefined && { minHeight: w.minHeight }),
      },
      ...(reg.frame && { frame: reg.frame }),
      open: hub.isOpen(name),
      rev: shortRev(await store.head(name)),
      pins: reg.pins,
    };
  }

  async function list(): Promise<AppSummary[]> {
    return Promise.all([...servers.keys()].sort().map(summary));
  }

  async function changed(): Promise<void> {
    emit({ event: "apps.changed", apps: await list() });
  }

  hub.onOpenChange = () => {
    changed().catch((e) => console.error("apps.changed failed:", e));
  };

  /** Serialize operations on one app. */
  function locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const run = (locks.get(name) ?? Promise.resolve()).then(fn, fn);
    locks.set(
      name,
      run.catch(() => {}),
    );
    return run;
  }

  /** Bind the app's port: its saved one if free, else a free one from the range (saved in the registry). */
  function listen(name: string, preferred?: number): AppServer {
    const opts = {
      name,
      appDir: store.dir(name),
      libDir: paths.libDir,
      hub,
      readAppJson: () => store.readAppJson(name),
    };
    if (preferred !== undefined) {
      try {
        return startAppServer(opts, preferred);
      } catch {
        console.error(`port ${preferred} of app ${name} is busy; picking another`);
      }
    }
    const taken = new Set(Object.values(registry.apps).map((a) => a.port));
    const span = PORT_RANGE.to - PORT_RANGE.from + 1;
    const first = Math.floor(Math.random() * span);
    for (let i = 0; i < span; i++) {
      const port = PORT_RANGE.from + ((first + i) % span);
      if (taken.has(port)) continue;
      try {
        return startAppServer(opts, port);
      } catch {}
    }
    throw new ToolError(`no free port in ${PORT_RANGE.from}-${PORT_RANGE.to}`);
  }

  function requireApp(name: string): void {
    if (!servers.has(name)) throw new ToolError(`no app named "${name}"`);
  }

  /** Collect runtime errors and wait for `ready` (of `rev`, when given) from now on. */
  function watch(name: string, rev?: string) {
    const errors: WriteError[] = [];
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const timer = setTimeout(finish, readyTimeout);
    const off = hub.listen(name, (n) => {
      if (n.kind === "error") errors.push({ kind: n.source, message: n.message });
      else if (rev === undefined || n.rev === undefined || n.rev === rev) finish();
    });
    return {
      errors,
      done,
      stop() {
        clearTimeout(timer);
        off();
      },
    };
  }

  async function loaded(
    name: string,
    w: ReturnType<typeof watch>,
    rev: string,
    wait = true,
  ): Promise<LoadResult> {
    if (wait) await w.done;
    const open = hub.isOpen(name);
    const snapshot = open ? await hub.snapshot(name) : undefined;
    w.stop();
    return { rev, open, errors: w.errors, ...(snapshot !== undefined && { snapshot }) };
  }

  /** Ask the host to open (or focus) the window and wait for its runtime's ready, unless one is connected. */
  async function showWindow(name: string): Promise<LoadResult> {
    const rev = shortRev(await store.head(name));
    const wasOpen = hub.isOpen(name);
    const w = watch(name);
    emit({ event: "window.open", app: await summary(name) });
    return loaded(name, w, rev, !wasOpen);
  }

  async function reload(name: string, rev: string): Promise<LoadResult> {
    if (!hub.isOpen(name)) return { rev, open: false, errors: [] };
    const w = watch(name, rev);
    hub.send(name, { t: "reload", rev });
    return loaded(name, w, rev);
  }

  const describe = (e: WriteError): string =>
    `${e.path ?? ""}${e.line ? `:${e.line}:${e.column}` : ""} ${e.kind}: ${e.message}`.trim();

  /** Log a change that was not kept, for app_logs. */
  function logRejected(name: string, what: string, errors: WriteError[]): void {
    hub.log(name, "warn", `${what} not saved: ${errors.map(describe).join("; ") || "no reason given"}`);
  }

  /** The live page swaps to `rev` in place; if that fails it reloads, and the result says so. */
  async function swap(name: string, rev: string, entry: string): Promise<LoadResult> {
    const w = watch(name, rev);
    let note: Extract<RuntimeNote, { kind: "swapped" }> | undefined;
    let finish: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const timer = setTimeout(finish, shadowTimeout);
    const off = hub.listen(name, (n) => {
      if (n.kind === "swapped" && n.rev === rev) {
        note = n;
        finish();
      }
    });
    if (hub.send(name, { t: "swap", rev, entry }) === 0) {
      clearTimeout(timer);
      off();
      w.stop();
      return { rev, open: false, errors: [] };
    }
    await answered;
    clearTimeout(timer);
    off();
    if (note && !note.ok) await w.done;
    const result = await loaded(name, w, rev, false);
    if (!note) result.errors.push({ kind: "timeout", message: "the page did not confirm the swap in time" });
    else if (!note.ok)
      result.errors.push({ kind: "load", message: note.error ?? "the swap failed; the page reloaded" });
    return result;
  }

  const fromPage = (e: PageError): WriteError => ({ kind: e.source, message: e.message });

  /**
   * Steps 3 to 5 of the live loop for a candidate already staged in the working tree: try it in a shadow,
   * then commit and swap, or put the tree back. Always leaves the tree at HEAD or at the new commit.
   */
  async function decide(name: string, staged: Staged, message: string, what: string): Promise<ChangeResult> {
    const rejected = async (
      errors: WriteError[],
      extra: Partial<ChangeResult> = {},
    ): Promise<ChangeResult> => {
      await store.restore(name, staged);
      logRejected(name, what, errors);
      return {
        saved: false,
        verified: false,
        checks: [],
        rev: shortRev(await store.head(name)),
        open: hub.isOpen(name),
        errors,
        ...extra,
      };
    };
    let reply: Awaited<ReturnType<typeof tryCandidate>>;
    try {
      reply = await tryCandidate(name);
    } catch (e) {
      await store.restore(name, staged).catch(() => {});
      throw e;
    }
    if (reply.ok === false && reply.why !== "none") {
      return rejected([
        {
          kind: "timeout",
          message:
            reply.why === "closed"
              ? "the window closed before the change could be tried; nothing was saved"
              : `the hidden copy did not answer within ${shadowTimeout} ms; nothing was saved`,
        },
      ]);
    }
    if (reply.ok && !reply.reply.ok) {
      const { errors, checks, snapshot } = reply.reply;
      const failed = checks.filter((c) => !c.ok);
      const out: WriteError[] = [
        ...errors.map(fromPage),
        ...failed.map((c) => ({ kind: "check" as const, message: `${c.name}: ${c.message ?? "failed"}` })),
      ];
      if (out.length === 0) out.push({ kind: "load", message: "the hidden copy did not load" });
      return rejected(out, { verified: true, checks, ...(snapshot !== undefined && { snapshot }) });
    }
    const verified = reply.ok;
    const checks = reply.ok ? reply.reply.checks : [];
    let rev: string;
    try {
      rev = await store.commit(name, staged, message);
    } catch (e) {
      await store.restore(name, staged).catch(() => {});
      throw e;
    }
    if (staged.appJsonChanged) await changed();
    if (!hub.isOpen(name)) return { saved: true, verified, checks, rev, open: false, errors: [] };
    const entry = (await store.readAppJson(name)).entry ?? DEFAULT_ENTRY;
    const live = staged.appJsonChanged ? await reload(name, rev) : await swap(name, rev, entry);
    return { saved: true, verified, checks, ...live };
  }

  /** Step 3: the newest runtime loads the candidate in a hidden copy. `none`: no window shows the app. */
  async function tryCandidate(name: string) {
    if (!hub.isOpen(name)) return { ok: false as const, why: "none" as const };
    const entry = (await store.readAppJson(name)).entry ?? DEFAULT_ENTRY;
    const checks = (await store.readBytes(name, CHECKS_FILE)) !== undefined;
    const v = `c${++candidateSeq}`;
    return hub.request<Extract<RuntimeToCore, { t: "attempt" }>>(
      name,
      (id) => ({ t: "try", id, v, entry, checks }),
      shadowTimeout,
    );
  }

  /** Steps 1 and 2 for a write, then {@link decide}. */
  async function change(
    name: string,
    input: Parameters<CoreOps["app_write"]>[0],
    message: string,
  ): Promise<ChangeResult> {
    const outcome = await store.stage(name, input);
    if (!outcome.ok) {
      logRejected(name, "write", outcome.errors);
      return {
        saved: false,
        ...unverified,
        rev: shortRev(await store.head(name)),
        open: hub.isOpen(name),
        errors: outcome.errors,
      };
    }
    return decide(name, outcome.staged, message, "write");
  }

  // ───────────────────────────── User data ─────────────────────────────

  function dataFor(name: string): UserData {
    let ud = userData.get(name);
    if (!ud) {
      const dir = appDataDir(paths, (registry.apps[name] as Registry["apps"][string]).id);
      mkdirSync(dir, { recursive: true });
      ud = openUserData(dir);
      userData.set(name, ud);
    }
    return ud;
  }

  hub.onData = (name: string, sock: Sock | undefined, m: DataMessage) => {
    if (!registry.apps[name]) return;
    const reply = (msg: Parameters<Hub["sendTo"]>[1]) => {
      try {
        if (sock) hub.sendTo(sock, msg);
      } catch {}
    };
    try {
      const ud = dataFor(name);
      if (m.t === "data.sync") {
        const r = ud.since(typeof m.since === "number" ? m.since : 0);
        reply("reset" in r ? { t: "data.snapshot", seq: r.seq, docs: r.docs } : { t: "data.feed", ...r });
        return;
      }
      if (!Array.isArray(m.ops)) throw new Error("ops must be an array");
      const { seq, changes } = ud.write(m.ops);
      hub.send(name, { t: "data.feed", seq, changes });
      reply({ t: "data.ack", id: m.id, seq });
    } catch (e) {
      const text = (e as Error).message;
      if (m.t === "data.write") reply({ t: "data.reject", id: m.id, error: text });
      else hub.log(name, "warn", `user data unavailable: ${text}`);
    }
  };

  // ───────────────────────────── Deleting ─────────────────────────────

  /** Ask the user, through the host. No answer in time is a no. */
  function confirm(title: string, message: string, action: string): Promise<boolean> {
    const id = ++confirmId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        confirms.delete(id);
        resolve(false);
      }, confirmTimeout);
      confirms.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      emit({ event: "confirm", id, title, message, action });
    });
  }

  async function moveDir(from: string, to: string): Promise<void> {
    try {
      await move(from, to);
    } catch (e) {
      if ((e as { code?: string }).code !== "EXDEV") throw e;
      await cp(from, to, { recursive: true });
      await rm(from, { recursive: true, force: true });
    }
  }

  /** Move an app's folder and/or user data into `<trashDir>/<name> (Magic app, deleted <date>)[ n]/`. */
  async function toTrash(name: string, parts: { app?: string; data?: string }): Promise<void> {
    const app = parts.app && existsSync(parts.app) ? parts.app : undefined;
    const data = parts.data && existsSync(parts.data) ? parts.data : undefined;
    if (!app && !data) return;
    await mkdir(paths.trashDir, { recursive: true });
    const base = trashName(name, new Date().toISOString().slice(0, 10));
    let dest = "";
    for (let n = 1; ; n++) {
      dest = join(paths.trashDir, n === 1 ? base : `${base} ${n}`);
      try {
        await mkdir(dest);
        break;
      } catch (e) {
        if ((e as { code?: string }).code !== "EEXIST") throw e;
      }
    }
    // All or nothing: data first, then the folder; if the second move fails the first is moved back.
    const done: [string, string][] = [];
    try {
      for (const [from, to] of [
        [data, join(dest, "data")],
        [app, join(dest, "app")],
      ] as const) {
        if (!from) continue;
        await moveDir(from, to);
        done.push([from, to]);
      }
    } catch (e) {
      for (const [from, to] of done.reverse()) await moveDir(to, from).catch(() => {});
      await rm(dest, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }

  /**
   * Delete an app (already confirmed), after its pending operations. With `expectedId`, only that app:
   * false (nothing deleted) if the name is gone or now belongs to another app.
   */
  function removeApp(name: string, expectedId?: string): Promise<boolean> {
    return locked(name, async () => {
      const reg = registry.apps[name];
      const server = servers.get(name);
      if (expectedId !== undefined && reg?.id !== expectedId) return false;
      if (!reg || !server) throw new ToolError(`no app named "${name}"`);
      if (hub.isOpen(name)) emit({ event: "window.close", name });
      servers.delete(name);
      server.stop();
      hub.forget(name);
      userData.get(name)?.close();
      userData.delete(name);
      try {
        await toTrash(name, { app: store.dir(name), data: appDataDir(paths, reg.id) });
      } catch (e) {
        servers.set(name, listen(name, reg.port));
        throw new ToolError(`could not move "${name}" to the Trash: ${(e as Error).message}`);
      }
      delete registry.apps[name];
      await save();
      emit({ event: "app.deleted", name, id: reg.id });
      await changed();
      return true;
    });
  }

  const ops: CoreOps = {
    async app_list() {
      const apps = await list();
      return { apps: apps.map(({ name, title, open, rev }) => ({ name, title, open, rev })) };
    },

    async app_create(input) {
      const { name } = input;
      if (!isAppName(name))
        throw new ToolError(`invalid app name "${name}": lowercase letters, digits, dashes`);
      return locked(name, async () => {
        if (servers.has(name) || (await store.exists(name)))
          throw new ToolError(`app "${name}" already exists`);
        const files = input.files?.length ? input.files : [{ path: "main.tsx", content: HELLO(input.title) }];
        await store.create(
          {
            name,
            title: input.title,
            ...(input.description !== undefined && { description: input.description }),
          },
          files,
          `Create ${name}`,
        );
        const server = listen(name);
        servers.set(name, server);
        registry.apps[name] = newEntry(server.port);
        await save();
        await changed();
        if (input.open === false)
          return {
            rev: shortRev(await store.head(name)),
            open: false,
            errors: [],
            saved: true,
            ...unverified,
          };
        return { saved: true, ...unverified, ...(await showWindow(name)) };
      });
    },

    async app_read(input) {
      requireApp(input.name);
      const files = await store.list(input.name);
      if (!input.paths) return { files };
      const out: { path: string; bytes: number; content?: string }[] = [];
      for (const path of input.paths) {
        const bytes = isAppPath(path) ? await store.readBytes(input.name, path) : undefined;
        if (bytes === undefined) throw new ToolError(`no such file: ${path}`);
        const content = asText(bytes);
        out.push({ path, bytes: bytes.byteLength, ...(content !== undefined && { content }) });
      }
      return { files: out };
    },

    async app_write(input) {
      requireApp(input.name);
      return locked(input.name, () => change(input.name, input, input.message?.trim() || "Update"));
    },

    async app_snapshot(input) {
      requireApp(input.name);
      const snapshot = await hub.snapshot(input.name);
      return snapshot === undefined ? { open: hub.isOpen(input.name) } : { open: true, snapshot };
    },

    async app_logs(input) {
      requireApp(input.name);
      return { entries: hub.logs(input.name, input.after, input.limit) };
    },

    async app_open(input) {
      requireApp(input.name);
      return locked(input.name, () => showWindow(input.name));
    },

    async app_revert(input) {
      requireApp(input.name);
      return locked(input.name, async () => {
        const { staged, message } = await store.stageRevert(input.name, input.rev);
        return decide(input.name, staged, message, "revert");
      });
    },

    async app_history(input) {
      requireApp(input.name);
      return { entries: await store.history(input.name, input.limit) };
    },

    async app_eval(input) {
      requireApp(input.name);
      const r = await hub.request<Extract<RuntimeToCore, { t: "eval" }>>(
        input.name,
        (id) => ({ t: "eval", id, js: input.js }),
        evalTimeout,
      );
      if (!r.ok) {
        if (r.why === "timeout")
          return { open: true, ok: false, error: `the page did not answer within ${evalTimeout} ms` };
        return r.why === "closed"
          ? { open: false, ok: false, error: "the window closed before the page answered" }
          : { open: false, ok: false };
      }
      const m = r.reply;
      return m.ok
        ? { open: true, ok: true, value: String(m.value).slice(0, EVAL_MAX_CHARS) }
        : { open: true, ok: false, error: String(m.error) };
    },

    async grant_request() {
      // Task B: the broker asks the host and waits.
      throw new ToolError("grant_request is not implemented yet");
    },

    async app_delete(input) {
      requireApp(input.name);
      const id = (registry.apps[input.name] as Registry["apps"][string]).id;
      const title = (await store.readAppJson(input.name)).title;
      const ok = await confirm(
        `Delete ${title}?`,
        `An agent asked to delete the app "${title}". The app and its data will be moved to the Trash.`,
        "Delete",
      );
      if (!ok) return { deleted: false };
      return { deleted: await removeApp(input.name, id) };
    },
  };

  return {
    ...ops,
    list,
    async pin(name, pins) {
      requireApp(name);
      const reg = registry.apps[name] as Registry["apps"][string];
      const next: Pins = { ...reg.pins };
      if (typeof pins.spotlight === "boolean") next.spotlight = pins.spotlight;
      if (typeof pins.hotkey === "string") {
        if (pins.hotkey === "") delete next.hotkey;
        else next.hotkey = pins.hotkey;
      }
      reg.pins = next;
      await save();
      await changed();
      return summary(name);
    },
    async deleteApp(name) {
      await removeApp(name);
    },
    answerConfirm(id, ok) {
      confirms.get(id)?.(ok === true);
      confirms.delete(id);
    },
    async setFrame(name, frame) {
      const reg = registry.apps[name];
      if (!reg) throw new Error(`no app named "${name}"`);
      reg.frame = frame;
      await save();
    },
    async start() {
      // Registry follows the apps dir: adopt valid app directories, drop entries whose directory is gone.
      async function syncWithDisk(): Promise<void> {
        for (const name of Object.keys(registry.apps)) {
          if (!(await store.exists(name))) {
            console.error(`app ${name} is gone from the apps dir; dropping it from the registry`);
            const { id } = registry.apps[name] as Registry["apps"][string];
            delete registry.apps[name];
            await toTrash(name, { data: appDataDir(paths, id) }).catch((e) =>
              console.error(`could not move the data of ${name} to the Trash: ${(e as Error).message}`),
            );
          }
        }
        for (const e of await readdir(paths.appsDir, { withFileTypes: true })) {
          const name = e.name;
          if (!e.isDirectory() || name.startsWith(".") || registry.apps[name]) continue;
          if (!(await store.valid(name))) {
            console.error(`skipping ${name}: no valid app.json with a matching name`);
            continue;
          }
          try {
            await store.ensureRepo(name);
          } catch (err) {
            console.error(`skipping ${name}: cannot set up its repo: ${(err as Error).message}`);
            continue;
          }
          const server = listen(name);
          servers.set(name, server);
          registry.apps[name] = newEntry(server.port);
          console.error(`adopted app ${name} on port ${server.port}`);
        }
      }

      await mkdir(paths.appsDir, { recursive: true });
      await mkdir(paths.dataDir, { recursive: true });
      registry = await loadRegistry(paths.registry);
      await syncWithDisk();
      for (const [name, reg] of Object.entries(registry.apps)) {
        if (servers.has(name)) continue;
        const server = listen(name, reg.port);
        servers.set(name, server);
        reg.port = server.port;
      }
      await save();
    },
    async stop() {
      for (const s of servers.values()) s.stop();
      servers.clear();
      for (const ud of userData.values()) ud.close();
      userData.clear();
      for (const answer of [...confirms.values()]) answer(false);
      confirms.clear();
    },
  };
}
