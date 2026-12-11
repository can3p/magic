// CoreOps: what each MCP tool does, plus the app lifecycle the host needs (ports, registry, summaries).
import { mkdir, readdir } from "node:fs/promises";
import {
  type AppSummary,
  appOrigin,
  type CoreEvent,
  type CoreOps,
  DEFAULT_PINS,
  DEFAULT_WINDOW,
  type Frame,
  isAppName,
  isAppPath,
  type LoadResult,
  type Paths,
  PORT_RANGE,
  READY_TIMEOUT_MS,
  type Registry,
  ToolError,
  type WriteError,
} from "./contracts.ts";
import { Hub } from "./hub.ts";
import { loadRegistry, saveRegistry } from "./registry.ts";
import { type AppServer, startAppServer } from "./serve.ts";
import { AppStore, shortRev } from "./store.ts";

export type OpsDeps = {
  paths: Paths;
  /** Core → host events (stdout in the real core). */
  emit: (event: CoreEvent) => void;
  readyTimeoutMs?: number;
  snapshotTimeoutMs?: number;
};

export type Core = CoreOps & {
  /** Load the registry and start every registered app's port. */
  start(): Promise<void>;
  stop(): Promise<void>;
  list(): Promise<AppSummary[]>;
  setFrame(name: string, frame: Frame): Promise<void>;
};

const HELLO = (title: string) =>
  `import { render } from "preact";\n\nrender(<h1>${title.replace(/[<>{}&]/g, "")}</h1>, document.body);\n`;

export function createOps(deps: OpsDeps): Core {
  const { paths, emit } = deps;
  const readyTimeout = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const hub = new Hub(deps.snapshotTimeoutMs);
  const store = new AppStore(paths.appsDir);
  let registry: Registry = { version: 2, apps: {} };
  const servers = new Map<string, AppServer>();
  const locks = new Map<string, Promise<unknown>>();

  const save = () => saveRegistry(paths.registry, registry);
  const newEntry = (port: number): Registry["apps"][string] => ({
    id: Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex"),
    port,
    createdAt: new Date().toISOString(),
    pins: { ...DEFAULT_PINS },
  });
  // M2 stubs (task B): replaced by the shadow → commit flow.
  const unverified = { verified: false, checks: [] };
  const notYet = async (): Promise<never> => {
    throw new ToolError("not implemented yet");
  };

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
        const content = isAppPath(path) ? await store.read(input.name, path) : undefined;
        if (content === undefined) throw new ToolError(`no such file: ${path}`);
        out.push({ path, bytes: Buffer.byteLength(content), content });
      }
      return { files: out };
    },

    async app_write(input) {
      requireApp(input.name);
      return locked(input.name, async () => {
        const outcome = await store.write(input.name, input, input.message?.trim() || "Update");
        if (!outcome.ok) {
          const rev = shortRev(await store.head(input.name));
          return { saved: false, ...unverified, rev, open: hub.isOpen(input.name), errors: outcome.errors };
        }
        return { saved: true, ...unverified, ...(await reload(input.name, outcome.rev)) };
      });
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
        const { rev } = await store.revert(input.name, input.rev);
        return { saved: true, ...unverified, ...(await reload(input.name, rev)) };
      });
    },

    app_history: notYet,
    app_eval: notYet,
    app_delete: notYet,
  };

  return {
    ...ops,
    list,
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
            delete registry.apps[name];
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
    },
  };
}
