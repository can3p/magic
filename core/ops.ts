// CoreOps: what each MCP tool does, plus the app lifecycle the host needs (ports, registry, summaries), the
// try → decide → swap flow for every change, user-data routing and app deletion.
import { existsSync, mkdirSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Broker } from "./broker.ts";
import {
  type AppGrants,
  type AppJson,
  type AppSummary,
  type AuditEntry,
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
  type FilesRequest,
  type Frame,
  GRANT_TIMEOUT_MS,
  type GrantItem,
  type GrantState,
  type GrantStatus,
  grantKey,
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
import type { Driver, DriverEnv } from "./drivers/driver.ts";
import { DRIVERS } from "./drivers/index.ts";
import { GrantStore } from "./grants.ts";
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
  /** Capability drivers by key. Default `DRIVERS` (core/drivers/index.ts). */
  drivers?: Partial<Record<string, Driver>>;
  /** How long grant_request waits for the user. Default GRANT_TIMEOUT_MS. */
  grantTimeoutMs?: number;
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
  /**
   * Host `grant.answer`: the grant sheet's decisions. Throws on a malformed request; a request id the
   * core never sent (or already answered), an item not in that request, a decision that isn't a boolean
   * and a sensitive allow without `touchId: true` change nothing.
   */
  answerGrant(params: unknown): void;
  /** Host `grant.set`, from the Apps × Grants window. Throws on anything malformed or unknown. */
  setGrant(params: unknown): Promise<void>;
  /** Host `grants.list`. */
  listGrants(): Promise<AppGrants[]>;
  /** Host `audit.list`. Throws on malformed params. */
  auditList(params: unknown): AuditEntry[];
};

/** The table name `app_create` gives a `data` file: `results.parquet` → `results`. */
export function tableNameFor(path: string): string {
  const base = path.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  let n = (dot > 0 ? base.slice(0, dot) : base).toLowerCase().replace(/[^a-z0-9_]/g, "_");
  if (!/^[a-z]/.test(n)) n = `t_${n}`;
  return n.slice(0, 40);
}

/** `files` requests for `app_create`'s `data`: read and watch, linked as a table named after the file. */
export function dataRequests(data: string[]): FilesRequest[] {
  const used = new Set<string>();
  return data.map((path) => {
    const base = tableNameFor(path);
    let as = base;
    for (let n = 2; used.has(as); n++) as = `${base.slice(0, 40 - `_${n}`.length)}_${n}`;
    used.add(as);
    return { path, access: "read", watch: true, as };
  });
}

const plainItem = ({ driver, item, text, sensitive }: GrantItem): GrantItem => ({
  driver,
  item,
  text,
  sensitive,
});
const GRANT_STATES: GrantState[] = ["allowed", "denied", "pending"];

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
  const drivers: Partial<Record<string, Driver>> = deps.drivers ?? DRIVERS;
  const grantTimeout = deps.grantTimeoutMs ?? GRANT_TIMEOUT_MS;
  const env: DriverEnv = { home: process.env.HOME ?? "", paths };
  /** Open from start() to stop(). */
  let grantDb: GrantStore | undefined;
  const grants = (): GrantStore => {
    if (!grantDb) throw new Error("the core is not running");
    return grantDb;
  };
  /** Each app's requested items: those of its committed app.json. */
  const requested = new Map<string, GrantItem[]>();
  /** Unanswered `grant.request`s by id; a newer one for the same app replaces an older one. */
  const grantRequests = new Map<
    number,
    { name: string; appId: string; keys: Set<string>; waiters: (() => void)[] }
  >();
  let grantRequestId = 0;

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
    const st = status(name);
    const counts =
      st.length > 0
        ? (Object.fromEntries(GRANT_STATES.map((g) => [g, st.filter((i) => i.state === g).length])) as Record<
            GrantState,
            number
          >)
        : undefined;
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
      ...(counts && { grants: counts }),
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
    await afterCommit(name, staged.appJsonChanged);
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
    return (
      (await manifestRejected(name, outcome.staged, "write")) ??
      decide(name, outcome.staged, message, "write")
    );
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

  // ───────────────────────────── Grants ─────────────────────────────

  /** The grant items an app.json requests, and its manifest errors (unknown keys, bad requests). */
  function itemsOf(json: unknown): { items: GrantItem[]; errors: WriteError[] } {
    const items = new Map<string, GrantItem>();
    const errors: WriteError[] = [];
    const bad = (message: string) => errors.push({ path: "app.json", kind: "manifest", message });
    const caps = (json as { capabilities?: unknown } | null)?.capabilities;
    if (caps === undefined) return { items: [], errors };
    if (!caps || typeof caps !== "object" || Array.isArray(caps)) {
      bad("capabilities must be an object");
      return { items: [], errors };
    }
    for (const [key, request] of Object.entries(caps)) {
      const driver = Object.hasOwn(drivers, key) ? drivers[key] : undefined;
      if (!driver) {
        bad(`capabilities.${key}: no such capability (there are: ${Object.keys(drivers).join(", ")})`);
        continue;
      }
      try {
        for (const i of driver.items(request, env)) items.set(grantKey(i), plainItem(i));
      } catch (e) {
        bad(`capabilities.${key}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { items: [...items.values()], errors };
  }

  /** Re-read the app's requested items from its committed app.json. */
  async function refreshRequested(name: string): Promise<void> {
    const { items, errors } = itemsOf(await store.readAppJson(name));
    for (const e of errors) console.error(`app ${name}: ${e.message}`);
    requested.set(name, items);
  }

  /** Every requested item of the app with the user's decision on it. */
  function status(name: string): GrantStatus[] {
    const reg = registry.apps[name];
    const items = requested.get(name) ?? [];
    if (!reg || items.length === 0) return [];
    const decided = grantDb?.get(reg.id) ?? new Map();
    return items.map((i) => {
      const d = decided.get(grantKey(i));
      return d ? { ...i, state: d.state, at: d.at, touchId: d.touchId } : { ...i, state: "pending" };
    });
  }

  /** What a change result says about grants: present when anything is pending or denied. */
  function grantsOf(name: string): Pick<ChangeResult, "grants"> {
    const st = status(name);
    const pending = st.filter((g) => g.state === "pending").map(plainItem);
    const denied = st.filter((g) => g.state === "denied").map(plainItem);
    return pending.length + denied.length > 0 ? { grants: { pending, denied } } : {};
  }

  /** After any change to an app's grants or requests: end what is no longer allowed, tell everyone. */
  async function grantsChanged(name: string): Promise<void> {
    broker.refresh(name);
    hub.send(name, { t: "cap.changed", grants: status(name) });
    emit({ event: "grants.changed", name });
    await changed();
  }

  /**
   * Emit a `grant.request` for the app's pending items, replacing an unanswered one for the app (whose
   * waiters move to the new one). Returns its id, or undefined when nothing is pending.
   */
  async function ask(name: string, waiter?: () => void): Promise<number | undefined> {
    const reg = registry.apps[name] as Registry["apps"][string];
    const pending = status(name).filter((g) => g.state === "pending");
    if (pending.length === 0) return undefined;
    const waiters = waiter ? [waiter] : [];
    for (const [id, r] of [...grantRequests])
      if (r.appId === reg.id) {
        waiters.push(...r.waiters);
        grantRequests.delete(id);
      }
    const id = ++grantRequestId;
    grantRequests.set(id, { name, appId: reg.id, keys: new Set(pending.map(grantKey)), waiters });
    const title = (await store.readAppJson(name)).title;
    emit({ event: "grant.request", id, app: { name, id: reg.id, title }, items: pending.map(plainItem) });
    return id;
  }

  /** Drop an app's unanswered requests, releasing whoever waits on them. */
  function dropRequests(appId: string): void {
    for (const [id, r] of [...grantRequests])
      if (r.appId === appId) {
        grantRequests.delete(id);
        for (const w of r.waiters) w();
      }
  }

  /** After a commit: refresh the requested items; if app.json asks for new ones and a window shows the app, ask. */
  async function afterCommit(name: string, appJsonChanged: boolean): Promise<void> {
    if (!appJsonChanged) return;
    const before = new Set((requested.get(name) ?? []).map(grantKey));
    await refreshRequested(name);
    await grantsChanged(name);
    const fresh = status(name).some((g) => g.state === "pending" && !before.has(grantKey(g)));
    if (fresh && hub.isOpen(name)) await ask(name);
  }

  /** The manifest check of a staged change: on errors the tree is put back and the change refused. */
  async function manifestRejected(
    name: string,
    staged: Staged,
    what: string,
  ): Promise<ChangeResult | undefined> {
    if (!staged.appJsonChanged) return undefined;
    let json: unknown;
    try {
      json = JSON.parse((await store.read(name, "app.json")) ?? "");
    } catch {
      return undefined; // the static checks already refused it
    }
    const { errors } = itemsOf(json);
    if (errors.length === 0) return undefined;
    await store.restore(name, staged);
    logRejected(name, what, errors);
    return {
      saved: false,
      ...unverified,
      rev: shortRev(await store.head(name)),
      open: hub.isOpen(name),
      errors,
    };
  }

  const broker = new Broker({
    drivers,
    env,
    appId: (name) => registry.apps[name]?.id,
    status,
    audit: (e) => grantDb?.audit(e),
    emit,
    log: (name, level, text) => hub.log(name, level, text),
    send: (sock, msg) => hub.sendTo(sock, msg),
  });
  hub.onCap = (name, sock, m) => {
    if (registry.apps[name]) broker.message(name, sock, m);
  };
  hub.onHello = (name, sock) => {
    if (!registry.apps[name]) return;
    try {
      hub.sendTo(sock, { t: "cap.changed", grants: status(name) });
    } catch {}
  };
  hub.onClose = (name, sock) => broker.disconnect(name, sock);

  const str = (v: unknown): v is string => typeof v === "string";
  const record = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("params must be an object");
    return v as Record<string, unknown>;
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
      broker.forget(name);
      try {
        await toTrash(name, { app: store.dir(name), data: appDataDir(paths, reg.id) });
      } catch (e) {
        servers.set(name, listen(name, reg.port));
        throw new ToolError(`could not move "${name}" to the Trash: ${(e as Error).message}`);
      }
      delete registry.apps[name];
      await save();
      grants().dropApp(reg.id);
      requested.delete(name);
      dropRequests(reg.id);
      emit({ event: "app.deleted", name, id: reg.id });
      emit({ event: "grants.changed", name });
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
        const data = input.data ?? [];
        if (!Array.isArray(data) || data.some((d) => typeof d !== "string" || d === ""))
          throw new ToolError("data must be a list of file paths");
        const appJson: AppJson = {
          name,
          title: input.title,
          ...(input.description !== undefined && { description: input.description }),
          ...(data.length > 0 && { capabilities: { files: dataRequests(data) } }),
        };
        const manifest = itemsOf(appJson).errors;
        if (manifest.length > 0) throw new ToolError(manifest.map((e) => e.message).join("\n"));
        await store.create(appJson, files, `Create ${name}`);
        const server = listen(name);
        servers.set(name, server);
        registry.apps[name] = newEntry(server.port);
        await save();
        await refreshRequested(name);
        await changed();
        if (input.open === false)
          return {
            rev: shortRev(await store.head(name)),
            open: false,
            errors: [],
            saved: true,
            ...unverified,
            ...grantsOf(name),
          };
        const shown = await showWindow(name);
        if (shown.open) await ask(name);
        return { saved: true, ...unverified, ...shown, ...grantsOf(name) };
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
      return locked(input.name, async () => ({
        ...(await change(input.name, input, input.message?.trim() || "Update")),
        ...grantsOf(input.name),
      }));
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
        const result =
          (await manifestRejected(input.name, staged, "revert")) ??
          (await decide(input.name, staged, message, "revert"));
        return { ...result, ...grantsOf(input.name) };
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

    async grant_request(input) {
      requireApp(input.name);
      let answered: () => void = () => {};
      const done = new Promise<void>((resolve) => {
        answered = resolve;
      });
      const id = await ask(input.name, () => answered());
      if (id === undefined) return { asked: false, items: status(input.name) };
      const timer = setTimeout(answered, grantTimeout);
      await done;
      clearTimeout(timer);
      return { asked: true, items: status(input.name) };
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
    answerGrant(params) {
      const p = record(params);
      if (!Number.isInteger(p.id) || !Array.isArray(p.decisions))
        throw new Error("grant.answer needs an integer id and a decisions array");
      const r = grantRequests.get(p.id as number);
      if (!r) return;
      grantRequests.delete(p.id as number);
      const release = () => {
        for (const w of r.waiters) w();
      };
      if (registry.apps[r.name]?.id !== r.appId) return release();
      const current = new Map(status(r.name).map((g) => [grantKey(g), g]));
      let any = false;
      for (const d of p.decisions as unknown[]) {
        if (!d || typeof d !== "object") continue;
        const { driver, item, allow, touchId } = d as Record<string, unknown>;
        if (!str(driver) || !str(item) || typeof allow !== "boolean") continue;
        const key = grantKey({ driver: driver as GrantItem["driver"], item });
        const g = current.get(key);
        if (!g || !r.keys.has(key)) continue;
        if (allow && g.sensitive && touchId !== true) continue;
        grants().set(r.appId, g, allow ? "allowed" : "denied", allow && touchId === true);
        any = true;
      }
      if (any)
        grantsChanged(r.name)
          .catch((e) => console.error("grants.changed failed:", e))
          .finally(release);
      else release();
    },
    async setGrant(params) {
      const p = record(params);
      const { app, driver, item, state, touchId } = p;
      if (!str(app) || !str(driver) || !str(item) || !GRANT_STATES.includes(state as GrantState))
        throw new Error(
          "grant.set needs app, driver and item strings and a state of allowed, denied or pending",
        );
      if (touchId !== undefined && typeof touchId !== "boolean") throw new Error("touchId must be a boolean");
      requireApp(app);
      const g = status(app).find(
        (s) => grantKey(s) === grantKey({ driver: driver as GrantItem["driver"], item }),
      );
      if (!g) throw new Error(`${app} does not request ${driver}:${item}`);
      // Every allow from the Apps × Grants window needs Touch ID, sensitive or not (docs/architecture.md).
      if (state === "allowed" && touchId !== true)
        throw new Error(`allowing ${driver}:${item} here needs Touch ID (touchId: true)`);
      const reg = registry.apps[app] as Registry["apps"][string];
      grants().set(reg.id, g, state as GrantState, state === "allowed" && touchId === true);
      await grantsChanged(app);
    },
    async listGrants() {
      const out: AppGrants[] = [];
      for (const name of [...servers.keys()].sort()) {
        const items = status(name);
        if (items.length === 0) continue;
        const reg = registry.apps[name] as Registry["apps"][string];
        out.push({ name, id: reg.id, title: (await store.readAppJson(name)).title, items });
      }
      return out;
    },
    auditList(params) {
      const p = record(params ?? {});
      const { app, before, limit } = p;
      if (app !== undefined && !str(app)) throw new Error("audit.list: app must be a string");
      if (before !== undefined && !Number.isInteger(before))
        throw new Error("audit.list: before must be an integer");
      if (
        limit !== undefined &&
        (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 1000)
      )
        throw new Error("audit.list: limit must be an integer from 1 to 1000");
      return grants().auditList({
        ...(app !== undefined && { app }),
        ...(before !== undefined && { before: before as number }),
        ...(limit !== undefined && { limit: limit as number }),
      });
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
            grants().dropApp(id);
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
      grantDb = new GrantStore(paths.grants);
      await syncWithDisk();
      for (const [name, reg] of Object.entries(registry.apps)) {
        if (servers.has(name)) continue;
        const server = listen(name, reg.port);
        servers.set(name, server);
        reg.port = server.port;
      }
      await save();
      for (const name of servers.keys()) await refreshRequested(name);
    },
    async stop() {
      for (const name of servers.keys()) broker.forget(name);
      for (const s of servers.values()) s.stop();
      servers.clear();
      for (const ud of userData.values()) ud.close();
      userData.clear();
      for (const answer of [...confirms.values()]) answer(false);
      confirms.clear();
      for (const r of grantRequests.values()) for (const w of r.waiters) w();
      grantRequests.clear();
      grantDb?.close();
      grantDb = undefined;
    },
  };
}
