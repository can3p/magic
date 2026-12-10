// The M1 contracts between Magic's parts: the app format, host↔core IPC, core↔runtime WebSocket messages
// and the MCP tool schemas. Types and constants only, plus a few pure helpers every side needs the same
// way. docs/architecture.md explains them; change both together.

// ───────────────────────────── Paths and environment ─────────────────────────────

/** Environment variables that move Magic's directories (tests point them at a temp dir). */
export const ENV = {
  /** Where apps live. Default `~/Magic/apps`. */
  appsDir: "MAGIC_APPS_DIR",
  /** Machine-local state: registry, socket, token, logs. Default below. */
  dataDir: "MAGIC_DATA_DIR",
  /** The built `/lib/` files (SDK, Preact, runtime). Default `<repo>/sdk/dist`; the host sets it. */
  libDir: "MAGIC_LIB_DIR",
  /** Command `magic mcp` runs to start Magic when the socket is down. Default `open -b dev.magic.app`. */
  launch: "MAGIC_LAUNCH",
  /** Magic's version, set by the host for the core it spawns; the core reports it. Default "0.0.0-dev". */
  version: "MAGIC_VERSION",
} as const;

export const BUNDLE_ID = "dev.magic.app";

export type Paths = {
  appsDir: string;
  dataDir: string;
  /** `<dataDir>/registry.json`, a {@link Registry}. */
  registry: string;
  /** `<dataDir>/core.sock`, the MCP bridge's Unix socket. */
  socket: string;
  /** `<dataDir>/core.token`, mode 0600, the bridge's {@link BridgeHello} token. */
  token: string;
  /** Built `/lib/` files and REFERENCE.md. Default `<repo>/sdk/dist`. */
  libDir: string;
};

export function paths(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Paths {
  const home = env.HOME ?? "";
  const dataDir =
    env[ENV.dataDir] ??
    (platform === "darwin"
      ? `${home}/Library/Application Support/Magic`
      : `${env.XDG_DATA_HOME ?? `${home}/.local/share`}/magic`);
  return {
    appsDir: env[ENV.appsDir] ?? `${home}/Magic/apps`,
    dataDir,
    registry: `${dataDir}/registry.json`,
    socket: `${dataDir}/core.sock`,
    token: `${dataDir}/core.token`,
    libDir: env[ENV.libDir] ?? `${import.meta.dir}/../sdk/dist`,
  };
}

// ───────────────────────────── App format ─────────────────────────────

/** App names: the directory name, the storage partition and the MCP `name` argument. */
export const APP_NAME = /^[a-z][a-z0-9-]{0,39}$/;
export const isAppName = (s: string): boolean => APP_NAME.test(s);

/**
 * `~/Magic/apps/<name>/app.json`. Portable: nothing machine-local (port, window frame) goes here.
 * Every other file in the directory is the app's source; the directory is a git repo.
 */
export type AppJson = {
  /** Equals the directory name. */
  name: string;
  /** Window and launcher title. */
  title: string;
  /** One line for the launcher. */
  description?: string;
  /** Entry module, relative, default `main.tsx`. It renders into `document.body` (see the SDK). */
  entry?: string;
  /** Initial window size in points; the user's later size and position live in the registry. */
  window?: { width?: number; height?: number; minWidth?: number; minHeight?: number };
};

export const DEFAULT_ENTRY = "main.tsx";
export const DEFAULT_WINDOW = { width: 480, height: 640 } as const;

/**
 * App file paths: relative, `/`-separated, no `..`, no leading `.` segment (so no `.git`), and not under
 * the reserved prefixes {@link LIB_PREFIX} or {@link RUNTIME_PREFIX}. Max 256 chars.
 */
export function isAppPath(p: string): boolean {
  if (p.length === 0 || p.length > 256 || p.startsWith("/") || p.includes("\\")) return false;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === ".." || s.startsWith("."))) return false;
  return segs[0] !== "lib" && segs[0] !== "__magic";
}

/** Source extensions the core transpiles (TS/TSX/JSX → JS, JSX via `preact/jsx-runtime`). */
export const TRANSPILED = [".ts", ".tsx", ".jsx"] as const;
/** Tried in order when an import has no extension (`./timer` → `./timer.tsx`). */
export const RESOLVE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"] as const;
/** Max size of one app file and of one app (all files). */
export const MAX_FILE_BYTES = 1_000_000;
export const MAX_APP_BYTES = 20_000_000;

// ───────────────────────────── Serving ─────────────────────────────

/** Ports apps are given, kept per app in the registry so its origin (and storage) stays the same. */
export const PORT_RANGE = { from: 41000, to: 41999 } as const;
/** Every app is served at `http://127.0.0.1:<port>/`, bound to 127.0.0.1 only. */
export const appOrigin = (port: number): string => `http://127.0.0.1:${port}`;

/** Built SDK, Preact and runtime, the same on every app's port. */
export const LIB_PREFIX = "/lib/";
/** Core endpoints on every app's port. */
export const RUNTIME_PREFIX = "/__magic/";
/** WebSocket for {@link RuntimeToCore}/{@link CoreToRuntime}. Accepted only with `Origin: appOrigin(port)`. */
export const RUNTIME_WS_PATH = "/__magic/ws";

/**
 * Files in the lib dir ({@link ENV.libDir}), built by `sdk/build.ts` with shared chunks so there is one
 * Preact instance. The import map in every app's `index.html` maps each specifier to its file; apps
 * import nothing else except relative paths.
 */
export const LIB_FILES = {
  runtime: "runtime.js", // runtime/index.ts as a classic script (IIFE); loaded first by index.html
  reference: "REFERENCE.md", // copied from sdk/REFERENCE.md; served as the magic://sdk resource
  imports: {
    magic: "magic.js", // the SDK, sdk/index.ts
    preact: "preact.js",
    "preact/hooks": "preact-hooks.js",
    "preact/jsx-runtime": "preact-jsx-runtime.js",
    "@preact/signals": "signals.js",
  },
} as const;

/**
 * `GET /` on an app's port returns this page (the app has no index.html of its own). The runtime runs
 * before the entry module, so it can catch the entry's load errors.
 */
export function indexHtml(app: AppJson): string {
  const imports = Object.fromEntries(
    Object.entries(LIB_FILES.imports).map(([spec, file]) => [spec, `${LIB_PREFIX}${file}`]),
  );
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(app.title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script type="importmap">${JSON.stringify({ imports })}</script>
<script src="${LIB_PREFIX}${LIB_FILES.runtime}"></script>
</head><body><script type="module" src="/${esc(app.entry ?? DEFAULT_ENTRY)}"></script></body></html>
`;
}

// ───────────────────────────── Registry (machine-local) ─────────────────────────────

export type Frame = { x: number; y: number; width: number; height: number };

/**
 * `<dataDir>/registry.json`, owned and written by the core only. It follows the apps dir: at start the
 * core adds every `<appsDir>/<name>/` with a valid app.json whose name matches (giving it a port, and a
 * git repo with a first commit if it has none) and drops entries whose directory is gone.
 */
export type Registry = {
  version: 1;
  apps: Record<string, { port: number; frame?: Frame; createdAt: string }>;
};

/** What the host and `app_list` know about an app. */
export type AppSummary = {
  name: string;
  title: string;
  description?: string;
  port: number;
  /** `appOrigin(port) + "/"` */
  url: string;
  /** Initial size from app.json; `frame`, when set, wins. */
  window: { width: number; height: number; minWidth?: number; minHeight?: number };
  frame?: Frame;
  /** Is a runtime connected (a window shows the app)? */
  open: boolean;
  /** Short sha of the app's HEAD. */
  rev: string;
};

// ───────────────────────────── Host ↔ core IPC ─────────────────────────────
// The host spawns the core (`bun core/main.ts`) with the environment above and talks to it over the
// core's stdin/stdout: one JSON object per line. The core logs to stderr only. Without a host (tests),
// whoever spawned the core plays the host.

/** Host → core requests. Each gets one {@link CoreResponse} with the same id. */
export type HostMethods = {
  "apps.list": { params: Record<string, never>; result: AppSummary[] };
  /** The user moved or resized a window; the core saves it in the registry. */
  "window.frame": { params: { name: string; frame: Frame }; result: null };
  /** The core closes its servers and socket, then exits 0. */
  shutdown: { params: Record<string, never>; result: null };
};

export type HostRequest = {
  [M in keyof HostMethods]: { id: number; method: M; params: HostMethods[M]["params"] };
}[keyof HostMethods];

export type CoreResponse = { id: number; result: unknown } | { id: number; error: { message: string } };

/** Core → host events. No reply; the host acts and the runtime's connection confirms it. */
export type CoreEvent =
  /** First line on stdout. */
  | { event: "ready"; version: string; socket: string }
  /** Open the app's window (BrowserWindow + partitioned BrowserView), or focus it if open. */
  | { event: "window.open"; app: AppSummary }
  /** Close the app's window if open. */
  | { event: "window.close"; name: string }
  /** Something the launcher and menu bar show changed (created, title, open state). */
  | { event: "apps.changed"; apps: AppSummary[] };

export type CoreToHost = CoreResponse | CoreEvent;

/** Storage partition of an app's BrowserView. */
export const partition = (name: string): string => `persist:${name}`;

// ───────────────────────────── Core ↔ runtime WebSocket ─────────────────────────────
// One connection per app window, at RUNTIME_WS_PATH on the app's own port. JSON text frames.

export type LogLevel = "log" | "info" | "warn" | "error" | "debug";
export type ErrorSource = "load" | "window" | "promise" | "render";

export type RuntimeToCore =
  /** First message after connecting. `rev` is the rev the page was loaded for (from `?rev=`), if any. */
  | { t: "hello"; rev?: string }
  /** The entry module ran and the first render settled (or failed: errors were sent before this). */
  | { t: "ready"; rev?: string }
  /** console.* calls; args are stringified and each cut to 2000 chars. */
  | { t: "log"; level: LogLevel; text: string; ts: number }
  /** Uncaught errors, unhandled rejections, module load failures, render errors from the SDK's boundary. */
  | { t: "error"; source: ErrorSource; message: string; stack?: string; ts: number }
  /** Answer to a snapshot request. */
  | { t: "snapshot"; id: number; text: string };

/**
 * What the runtime puts on `globalThis.__magic` for the SDK. The SDK's error boundary reports render
 * errors through it, and its store helper keeps local UI state through it (in the partition's
 * localStorage, so it survives reloads and relaunches).
 */
export type RuntimeGlobal = {
  reportError(error: unknown, source: ErrorSource): void;
  state: { get(key: string): unknown; set(key: string, value: unknown): void };
};

export type CoreToRuntime =
  /** Files changed: reload the page as `/?rev=<rev>`. M2 swaps in place instead. */
  | { t: "reload"; rev: string }
  /** Send a {@link SNAPSHOT_FORMAT} text of the page. */
  | { t: "snapshot"; id: number };

/**
 * The accessibility-text snapshot: one node per line, indented two spaces per level, `role "name"` plus
 * state, e.g.
 *   heading "Pomodoro" level=1
 *   text "25:00"
 *   button "Start"
 *   textbox "Task" value="write docs"
 *   checkbox "Done" checked
 *   list (3)
 *     listitem "Buy milk"
 * Hidden nodes are skipped; text is collapsed; the whole is cut to SNAPSHOT_MAX_CHARS with a final
 * `… (cut)` line.
 */
export const SNAPSHOT_FORMAT = "a11y-text-v1";
export const SNAPSHOT_MAX_CHARS = 4000;

/** How long app_write/app_open/app_create wait for `ready` after a reload or open. */
export const READY_TIMEOUT_MS = 8000;
/** Log and error entries the core keeps per app (a ring buffer, lost on core restart). */
export const LOG_BUFFER = 500;

// ───────────────────────────── MCP bridge (`magic mcp`) ─────────────────────────────
// `magic mcp` is a stdio MCP server for agents. It connects to Paths.socket, sends one BridgeHello line,
// reads one BridgeWelcome line, then pipes MCP's newline-delimited JSON-RPC both ways unchanged. If the
// socket is down it runs ENV.launch (default `open -b BUNDLE_ID`) and retries for up to
// BRIDGE_LAUNCH_TIMEOUT_MS. The core creates the token (32 random bytes, hex) at start if missing.

export type BridgeHello = { magic: "bridge/1"; token: string };
export type BridgeWelcome = { ok: true; version: string } | { ok: false; error: string };
export const BRIDGE_LAUNCH_TIMEOUT_MS = 20000;

// ───────────────────────────── MCP tools ─────────────────────────────

export const MCP_SERVER = {
  name: "magic",
  resourceSdk: "magic://sdk",
  /**
   * Sent to clients at initialize; Claude Desktop puts it in the model's context. It decides whether
   * "make me a pomodoro timer" becomes a Magic app or the client's own web page, so it says when to use
   * Magic. Keep it short: every session pays for it.
   */
  instructions:
    "Magic builds real desktop apps on the user's Mac: each gets its own window, keeps its data, and can be relaunched later without you. When the user asks you to make, build or change an app, tool, timer, tracker, calculator or similar small program, build it in Magic with app_create (read magic://sdk first) rather than as a chat artifact or web page, unless they ask for one of those. Iterate with app_write; each call returns errors and a text snapshot of the window.",
} as const;

/** A file write: whole contents. */
export type FileWrite = { path: string; content: string };
/** A string replacement: `old` must occur exactly once in the file's current content. */
export type FilePatch = { path: string; old: string; new: string };

export type WriteError = {
  path?: string;
  line?: number;
  column?: number;
  /** "transpile" rejects the write (nothing is saved); the others come from the reloaded page. */
  kind: "transpile" | "patch" | "path" | ErrorSource;
  message: string;
};

export type ToolInputs = {
  app_list: Record<string, never>;
  /** Creates the directory, app.json and files (a hello-world main.tsx if none), commits, opens it. */
  app_create: { name: string; title: string; description?: string; files?: FileWrite[]; open?: boolean };
  /** Without paths: the file list. With paths: those files' contents. */
  app_read: { name: string; paths?: string[] };
  /** All-or-nothing: paths, patches and transpile are checked first; then one commit and a reload. */
  app_write: {
    name: string;
    files?: FileWrite[];
    patches?: FilePatch[];
    delete?: string[];
    message?: string;
  };
  app_snapshot: { name: string };
  /** Entries after `after` (a seq from an earlier call), newest `limit` (default 50). */
  app_logs: { name: string; after?: number; limit?: number };
  app_open: { name: string };
  /** A new commit whose tree is `rev`'s (history is never rewritten), then a reload. */
  app_revert: { name: string; rev: string };
};

/** The result of anything that reloads or opens an app. */
export type LoadResult = {
  rev: string;
  /** Was a window showing the app when the call returned? false: no snapshot; app_open shows it. */
  open: boolean;
  errors: WriteError[];
  snapshot?: string;
};

export type LogEntry = { seq: number; ts: number; level: LogLevel; text: string };

export type ToolResults = {
  app_list: { apps: Pick<AppSummary, "name" | "title" | "open" | "rev">[] };
  app_create: LoadResult;
  app_read: { files: { path: string; bytes: number; content?: string }[] };
  app_write: LoadResult & { saved: boolean };
  app_snapshot: { open: boolean; snapshot?: string };
  app_logs: { entries: LogEntry[] };
  app_open: LoadResult;
  app_revert: LoadResult;
};

export type ToolName = keyof ToolInputs;

/** Git revs app_revert accepts: a hex sha prefix, or HEAD~n. Anything else is refused before git. */
export const REV = /^(?:[0-9a-f]{4,40}|HEAD(?:~[0-9]{1,3})?)$/;

type JsonSchema = Record<string, unknown>;
const str = (description?: string): JsonSchema => ({ type: "string", ...(description && { description }) });
const name = str("App name: lowercase letters, digits, dashes");
const files = {
  type: "array",
  items: {
    type: "object",
    properties: { path: str(), content: str() },
    required: ["path", "content"],
  },
};

/**
 * Tool descriptions and input schemas as the MCP server lists them. Kept short on purpose: they are
 * read by every agent on every session.
 */
export const TOOLS: Record<ToolName, { description: string; inputSchema: JsonSchema }> = {
  app_list: {
    description: "List Magic apps with their open state and current rev.",
    inputSchema: { type: "object", properties: {} },
  },
  app_create: {
    description:
      "Build a new desktop app on the user's Mac and open its window; use it whenever the user asks for an app or tool. Preact + TSX, see magic://sdk. Returns errors and a text snapshot.",
    inputSchema: {
      type: "object",
      properties: { name, title: str(), description: str(), files, open: { type: "boolean" } },
      required: ["name", "title"],
    },
  },
  app_read: {
    description: "List an app's files, or read the given paths.",
    inputSchema: {
      type: "object",
      properties: { name, paths: { type: "array", items: str() } },
      required: ["name"],
    },
  },
  app_write: {
    description:
      "Write files and/or apply patches (old must match once), all or nothing. Reloads the app; returns errors and a text snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        name,
        files,
        patches: {
          type: "array",
          items: {
            type: "object",
            properties: { path: str(), old: str(), new: str() },
            required: ["path", "old", "new"],
          },
        },
        delete: { type: "array", items: str() },
        message: str("Commit message"),
      },
      required: ["name"],
    },
  },
  app_snapshot: {
    description: "Accessibility-text snapshot of an open app.",
    inputSchema: { type: "object", properties: { name }, required: ["name"] },
  },
  app_logs: {
    description:
      "Console output and errors of an app, newest last. Pass after=<last seq> to get only new ones.",
    inputSchema: {
      type: "object",
      properties: { name, after: { type: "integer" }, limit: { type: "integer" } },
      required: ["name"],
    },
  },
  app_open: {
    description: "Open or focus an app's window. Returns errors and a text snapshot.",
    inputSchema: { type: "object", properties: { name }, required: ["name"] },
  },
  app_revert: {
    description: "Restore an app to an earlier rev (a sha or HEAD~n) as a new commit, and reload it.",
    inputSchema: { type: "object", properties: { name, rev: str() }, required: ["name", "rev"] },
  },
};

// ───────────────────────────── Core operations (core ↔ its MCP server) ─────────────────────────────

/**
 * What the core does for each tool. Implemented by the core (`core/ops.ts`), called by the MCP server
 * (`core/mcp/`), which only validates input shapes against TOOLS and renders results as text.
 */
export type CoreOps = { [K in ToolName]: (input: ToolInputs[K]) => Promise<ToolResults[K]> };

/** An expected failure (unknown app, bad name, app exists): the MCP server returns it with isError. */
export class ToolError extends Error {
  override name = "ToolError";
}

/** `core/mcp/index.ts` exports `startBridge`: listen on Paths.socket for `magic mcp` connections. */
export type StartBridge = (opts: { ops: CoreOps; paths: Paths; version: string }) => Promise<{
  close(): Promise<void>;
}>;
