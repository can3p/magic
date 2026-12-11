// The contracts between Magic's parts: the app format, host↔core IPC, core↔runtime WebSocket messages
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
  /** Where deleted apps go. Default `~/.Trash`. */
  trashDir: "MAGIC_TRASH_DIR",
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
  /** Deleted apps are moved here ({@link trashName}). Default `~/.Trash`. */
  trashDir: string;
  /** `<dataDir>/grants.db`: the user's grant decisions and the audit log (machine-local, never travels). */
  grants: string;
};

/** An app's machine-local data (its `user.db`), keyed by the app's id so a reused name starts empty. */
export const appDataDir = (p: Pick<Paths, "dataDir">, id: string): string => `${p.dataDir}/apps/${id}`;
/** File name of an app's user data in {@link appDataDir}. */
export const USER_DB = "user.db";

/**
 * Folder a deleted app becomes in the trash: holds `app/` (the app folder, git included) and `data/`
 * (its {@link appDataDir}, if any). `date` is YYYY-MM-DD; a clash gets ` 2`, ` 3`, … appended.
 */
export const trashName = (name: string, date: string): string => `${name} (Magic app, deleted ${date})`;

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
    trashDir: env[ENV.trashDir] ?? `${home}/.Trash`,
    grants: `${dataDir}/grants.db`,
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
  /** What the app asks to reach outside its sandbox. A request, never a grant ({@link Capabilities}). */
  capabilities?: Capabilities;
};

export const DEFAULT_ENTRY = "main.tsx";
export const DEFAULT_WINDOW = { width: 480, height: 640 } as const;

/**
 * Files under `data/` may be binary (written with `encoding: "base64"`); every other file is UTF-8 text.
 * Bundled datasets live in `data/<dataset>/` ({@link DatasetJson}).
 */
export const DATA_PREFIX = "data/";
export const isDataPath = (p: string): boolean => p.startsWith(DATA_PREFIX);

/** `checks.ts` at the app's root, if present, is run in the shadow after every change ({@link Checks}). */
export const CHECKS_FILE = "checks.ts";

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
/** Max size of one file under `data/`. */
export const MAX_DATA_FILE_BYTES = 20_000_000;
export const MAX_APP_BYTES = 50_000_000;

// ───────────────────────────── Bundled datasets ─────────────────────────────

/** Dataset and collection names: they become SQL table names in the page, so they share one namespace. */
export const TABLE_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * `data/<name>/dataset.json`. The core validates it on every write that touches `data/<name>/`: the
 * shape, that `file` exists in the same folder, and that the `id` column is present and unique.
 * Datasets are read-only at runtime; the SDK loads each as a table named `name`.
 */
export type DatasetJson = {
  /** Equals the folder name; matches {@link TABLE_NAME}. */
  name: string;
  /** The data file, relative to `data/<name>/`. */
  file: string;
  /** `csv`: a header row, comma-separated, RFC 4180 quoting. `json`: an array of flat objects. */
  format: "sqlite" | "csv" | "json";
  /** For `sqlite`: the table to read. Default: `name`. */
  table?: string;
  /** The stable id column: user data refers to rows by it, across dataset versions. */
  id: string;
  /** Bumped whenever the data changes. */
  version: string | number;
  rows?: number;
  columns?: { name: string; type?: "text" | "integer" | "real" }[];
  /** Where the data came from (URL or a sentence). */
  source?: string;
  license?: string;
  /** How it was made: a path under `data/<name>/recipe/`. */
  recipe?: string;
};

// ───────────────────────────── Capabilities ─────────────────────────────
// An app reaches outside its sandbox only through capabilities. `app.json` declares requests (portable);
// each driver turns its key into grant items, which the user allows or denies in Magic's own UI (host
// only); the core's broker checks every call against (granted ∩ requested) and audits it.
// docs/architecture.md "Capabilities" has the life of a call and of a grant; core/drivers/README.md the
// driver recipe.

/** Drivers built so far. A new driver adds its key here and a `core/drivers/<key>/`. */
export const DRIVER_KEYS = ["net", "files", "notifications"] as const;
export type DriverKey = (typeof DRIVER_KEYS)[number];

/** A `files` request: one file or directory (a directory covers its subtree). */
export type FilesRequest = {
  /** Absolute, or starting with `~/`. */
  path: string;
  /** Default `read`. */
  access?: "read" | "write";
  /** May the app watch it for changes? Default false. */
  watch?: boolean;
  /**
   * A linked source: the file (CSV, JSON, SQLite or Parquet) appears in `query()` as a table of this
   * name ({@link TABLE_NAME}), reloaded when it changes if `watch` is set, else loaded once.
   */
  as?: string;
};

/** `app.json` `capabilities`. Unknown keys are refused by the static checks. */
export type Capabilities = {
  /** Hosts, `host` or `host:port`, lowercase. https for remote hosts; http only for loopback and `.local`. */
  net?: string[];
  files?: FilesRequest[];
  notifications?: boolean;
};

/**
 * The unit a user allows or denies. `item` is stable within its driver and is what grants are keyed by
 * (net: `host[:port]`; files: `<access>[+watch]:<absolute path>`, e.g.
 * `read+watch:/Users/me/work/results.parquet`; notifications: `notifications`).
 */
export type GrantItem = {
  driver: DriverKey;
  item: string;
  /** What the sheet says, e.g. "Reach api.example.com" or "Read and watch ~/work/results.parquet". */
  text: string;
  /** Needs Touch ID (or the login password) to allow: every `files` item. */
  sensitive: boolean;
};
export type GrantRef = Pick<GrantItem, "driver" | "item">;
export const grantKey = (g: GrantRef): string => `${g.driver}:${g.item}`;

/** No decision yet is `pending`; a revoke sets `denied`. */
export type GrantState = "allowed" | "denied" | "pending";

/** One requested item of an app and the user's decision on it. */
export type GrantStatus = GrantItem & {
  state: GrantState;
  /** ISO time of the decision. */
  at?: string;
  /** Was the allow confirmed with Touch ID or the password? */
  touchId?: boolean;
};

/** An app's requested items, as the Apps × Grants window lists them. Granted-but-no-longer-requested items are not listed. */
export type AppGrants = { name: string; id: string; title: string; items: GrantStatus[] };

/** What the broker records for each call. */
export type AuditEntry = {
  seq: number;
  ts: number;
  app: string;
  appId: string;
  driver: DriverKey;
  method: string;
  /** The item that covered the call, if one did. */
  item?: string;
  outcome: "ok" | "denied" | "error" | "suppressed";
  /** Written by the driver: method and URL without its query, a path, a notification title. */
  summary: string;
  bytes?: number;
};
/** Audit entries older than this are dropped. */
export const AUDIT_KEEP_DAYS = 90;

/** How long `grant_request` waits for the user's answer. */
export const GRANT_TIMEOUT_MS = 120000;

/** Why a capability call failed. */
export type CapErrorCode =
  | "not-granted" // no allowed item covers the call
  | "invalid" // bad arguments, unknown driver or method
  | "refused" // never allowed, granted or not (an app port, `~/Library`)
  | "limit" // size, rate or concurrency limit
  | "failed"; // the driver ran and failed (network error, file missing)

/** `net` limits, per app. */
export const NET_LIMITS = { maxBytes: 10_000_000, timeoutMs: 30000, concurrent: 6, redirects: 5 } as const;
/** `files` limits. */
export const FILES_LIMITS = {
  maxReadBytes: 50_000_000,
  maxWriteBytes: 10_000_000,
  watchDebounceMs: 200,
} as const;
/** `notifications` limits, per app. */
export const NOTIFY_LIMITS = { title: 100, body: 500, perMinute: 5 } as const;

/** Binary payloads in capability values are `{ base64 }`. */
export type Bytes = { base64: string };

/**
 * Each driver method's args and result on the wire (`cap.call` args → `cap.result` value). The core
 * driver parses exactly these; the SDK wrapper sends exactly these.
 */
export type CapMethods = {
  net: {
    /** `as` default `text`: body is a string; `json`: parsed; `bytes`: {@link Bytes}. */
    fetch: {
      args: {
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string | Bytes;
        as?: "text" | "json" | "bytes";
      };
      result: { status: number; url: string; headers: Record<string, string>; body: Json };
    };
    /** Opens the default browser (core event `open.url`); `write`, so a shadow never does. */
    open: { args: { url: string }; result: null };
  };
  files: {
    read: { args: { path: string; as?: "text" | "bytes" }; result: string | Bytes };
    stat: { args: { path: string }; result: FileStat };
    list: { args: { path: string }; result: FileEntry[] };
    /** Streaming: the first answer is the stat; each event a {@link FileEvent}. */
    watch: { args: { path: string }; result: FileStat };
    write: { args: { path: string; content: string | Bytes }; result: null };
  };
  notifications: {
    notify: { args: { title: string; body?: string }; result: null };
  };
};
/** The method names of {@link CapMethods}, so a test can hold each driver to them. */
export const CAP_METHOD_NAMES: { [K in DriverKey]: (keyof CapMethods[K])[] } = {
  net: ["fetch", "open"],
  files: ["read", "stat", "list", "watch", "write"],
  notifications: ["notify"],
};
/** Paths in `files` args and results are absolute (`~/` accepted in args). */
export type FileStat = { path: string; size: number; mtime: number; dir: boolean };
export type FileEntry = { name: string; size: number; mtime: number; dir: boolean };
export type FileEvent = { path: string; kind: "change" | "delete" };

/**
 * The Content-Security-Policy on every response from an app's port. It confines reach, not code: app
 * code is untrusted anyway, so `unsafe-eval` (app_eval) adds nothing, while `connect-src` keeps the page
 * from reaching any other host or another app's port. The only way out is the broker.
 */
export function cspFor(port: number): string {
  return [
    "default-src 'self'",
    `script-src 'self' '${HARDEN_SCRIPT_HASH}' '${IMPORT_MAP_HASH}' 'unsafe-eval' 'wasm-unsafe-eval'`,
    `connect-src 'self' ws://127.0.0.1:${port}`,
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

// ───────────────────────────── Serving ─────────────────────────────

/** Ports apps are given, kept per app in the registry so its origin (and storage) stays the same. */
export const PORT_RANGE = { from: 41000, to: 41999 } as const;
/**
 * Every app is served at `http://127.0.0.1:<port>/`, bound to 127.0.0.1 only.
 *
 * Module URLs carry a version: the page is `/?v=<v>`, its entry `/<entry>?v=<v>`, and the core rewrites
 * every relative import specifier in a transpiled module to carry the importer's `v` (`./timer` →
 * `./timer?v=<v>`), so loading a new `v` evaluates the app's modules afresh while `/lib/` stays one
 * instance. `v` is a short rev, or a candidate id ({@link CANDIDATE}) for a change not yet committed.
 * Files are always read from the working tree; `v` only defeats the module cache.
 */
export const VERSION_PARAM = "v";
/** `/?v=<candidate>&shadow=1`: the page is a shadow (see {@link CoreToRuntime} `try`). */
export const SHADOW_PARAM = "shadow";
/** Candidate ids: `c` + digits, never a valid rev. */
export const CANDIDATE = /^c[0-9]{1,12}$/;

export const appOrigin = (port: number): string => `http://127.0.0.1:${port}`;

/** Built SDK, Preact and runtime, the same on every app's port. */
export const LIB_PREFIX = "/lib/";
/** Core endpoints on every app's port. */
export const RUNTIME_PREFIX = "/__magic/";
/** WebSocket for {@link RuntimeToCore}/{@link CoreToRuntime}. Accepted only with `Origin: appOrigin(port)`. */
export const RUNTIME_WS_PATH = "/__magic/ws";
/** The runtime key: in the window URL's fragment (`#magic-key=`), then on the WebSocket URL (`?magic-key=`). */
export const RUNTIME_KEY_PARAM = "magic-key";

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

/** The import map every app page carries inline, allowed by the CSP by its hash (as is {@link HARDEN_SCRIPT}). */
export const IMPORT_MAP = JSON.stringify({
  imports: Object.fromEntries(
    Object.entries(LIB_FILES.imports).map(([spec, file]) => [spec, `${LIB_PREFIX}${file}`]),
  ),
});
/**
 * `sha256-<base64>` of {@link IMPORT_MAP}, written out so this file stays free of node APIs (the runtime
 * and SDK bundle it). `contracts.test.ts` recomputes it: change both with LIB_FILES.
 */
export const IMPORT_MAP_HASH = "sha256-/fwCRXcJllB7zEAjjBLTj8NeMUhhfa114Q27AorN7F8=";

/**
 * The script that removes WebRTC (RTCPeerConnection and kin: a two-way channel through a TURN server that
 * the CSP does not govern) from an app's windows. It runs twice in the top frame, idempotently: as the
 * host's preload, and as the first element of every HTML document an app port serves (the core puts it
 * first in `<head>`; {@link cspFor} allows it by {@link HARDEN_SCRIPT_HASH}). Each API becomes a frozen
 * `undefined` on the window.
 *
 * A frame the page creates synchronously (the initial about:blank window of an iframe, frame or object)
 * gets no served document, so the script also hooks the DOM insertion paths (Node, ParentNode/ChildNode
 * methods, innerHTML/outerHTML, insertAdjacentHTML, document.write, Range.insertNode): after the original
 * runs, every child window of the node's document is stripped and gets the same hooks (so its methods
 * cannot be borrowed to add an unstripped frame). The contentWindow/contentDocument getters strip before
 * returning, and a capturing `load` listener on the document (registered first, so it runs before the
 * page's) strips frames before an about:blank frame's synchronous load event reaches page code. A marker
 * property on each window keeps it idempotent; cross-origin windows throw and are skipped.
 *
 * blob: and data: frames need nothing more: frame-src 'self' refuses them. srcdoc frames inherit the
 * page's CSP, which refuses their inline scripts; a srcdoc document that loads a script from the app's
 * own origin is not covered here.
 */
export const HARDEN_SCRIPT =
  '(function(){var N=["RTCPeerConnection","webkitRTCPeerConnection","RTCDataChannel","RTCSessionDescription","RTCIceCandidate"],M="__magicHardened",G=["contentWindow","contentDocument"],P=["before","after","replaceWith"],' +
  'C={Node:["appendChild","insertBefore","replaceChild"],Element:["append","prepend","before","after","replaceWith","replaceChildren","insertAdjacentElement","insertAdjacentHTML","setHTMLUnsafe"],CharacterData:P,DocumentType:P,Document:["append","prepend","replaceChildren","write","writeln"],HTMLDocument:["write","writeln"],DocumentFragment:["append","prepend","replaceChildren"],ShadowRoot:["setHTMLUnsafe"],Range:["insertNode","surroundContents"]},' +
  'S={Element:["innerHTML","outerHTML"],ShadowRoot:["innerHTML"]},F={HTMLIFrameElement:G,HTMLFrameElement:G,HTMLObjectElement:G};' +
  "function strip(w){for(var i=0;i<N.length;i++){try{delete w[N[i]];}catch(e){}try{Object.defineProperty(w,N[i],{value:undefined,writable:false,configurable:false,enumerable:false});}catch(e){}}}" +
  "function harden(w){try{if(!w||w[M])return;strip(w);Object.defineProperty(w,M,{value:true});hook(w);sweep(w.document);}catch(e){}}" +
  "function sweep(d){try{var v=d&&d.defaultView;if(v)for(var i=0;i<v.length;i++)harden(v[i]);}catch(e){}}" +
  "function docOf(x){try{if(x&&x.startContainer)x=x.startContainer;return x&&(x.nodeType===9?x:x.ownerDocument);}catch(e){}}" +
  "function each(w,t,f){for(var c in t){var p=w[c]&&w[c].prototype;for(var i=0;p&&i<t[c].length;i++){var d=Object.getOwnPropertyDescriptor(p,t[c][i]);if(d)f(p,t[c][i],d);}}}" +
  "function hook(w){" +
  'each(w,C,function(p,n,d){var o=d.value;if(typeof o!=="function")return;d.value=function(){try{return o.apply(this,arguments);}finally{sweep(docOf(this));}};Object.defineProperty(p,n,d);});' +
  "each(w,S,function(p,n,d){var o=d.set;if(!o)return;d.set=function(x){try{o.call(this,x);}finally{sweep(docOf(this));}};Object.defineProperty(p,n,d);});" +
  "each(w,F,function(p,n,d){var o=d.get;if(!o)return;d.get=function(){var r=o.call(this);harden(r&&r.nodeType===9?r.defaultView:r);return r;};Object.defineProperty(p,n,d);});" +
  'try{w.document.addEventListener("load",function(e){sweep(docOf(e.target));},true);}catch(e){}}' +
  "harden(window);})();";
/** `sha256-<base64>` of {@link HARDEN_SCRIPT}; `contracts.test.ts` recomputes it: change both together. */
export const HARDEN_SCRIPT_HASH = "sha256-haRPrZctL17T66CZc46MvVjPBdMMyIXm1fxON5gIFGA=";

/**
 * `GET /` on an app's port returns this page (the app has no index.html of its own). The runtime runs
 * before the entry module, so it can catch the entry's load errors; {@link HARDEN_SCRIPT} runs before both.
 */
export function indexHtml(app: AppJson, v?: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html>
<html><head><script>${HARDEN_SCRIPT}</script><meta charset="utf-8"><title>${esc(app.title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script type="importmap">${IMPORT_MAP}</script>
<script src="${LIB_PREFIX}${LIB_FILES.runtime}"></script>
</head><body><script type="module" src="/${esc(app.entry ?? DEFAULT_ENTRY)}${v ? `?${VERSION_PARAM}=${encodeURIComponent(v)}` : ""}"></script></body></html>
`;
}

// ───────────────────────────── Registry (machine-local) ─────────────────────────────

export type Frame = { x: number; y: number; width: number; height: number };

/** Machine-local launch entries. `spotlight`: a stub app in `~/Applications/Magic Apps/` (default on). */
export type Pins = { spotlight: boolean; hotkey?: string };
export const DEFAULT_PINS: Pins = { spotlight: true };

/** App ids: 16 random hex chars for new apps; apps registered before ids existed keep their name. */
export const APP_ID = /^(?:[0-9a-f]{16}|[a-z][a-z0-9-]{0,39})$/;

/**
 * `<dataDir>/registry.json`, owned and written by the core only. It follows the apps dir: at start the
 * core adds every `<appsDir>/<name>/` with a valid app.json whose name matches (giving it an id, a port,
 * and a git repo with a first commit if it has none) and drops entries whose directory is gone, moving
 * their user data to the trash. A version 1 registry is upgraded in place: id = name, default pins.
 */
export type Registry = {
  version: 2;
  apps: Record<string, { id: string; port: number; frame?: Frame; createdAt: string; pins: Pins }>;
};

/** What the host and `app_list` know about an app. */
export type AppSummary = {
  name: string;
  /** Stable for the life of this install of the app; keys its partition and user data. */
  id: string;
  title: string;
  description?: string;
  port: number;
  /** `windowUrl(port)`: the app's page with `#magic-key=<runtime key>` (the host opens it; never log it) */
  url: string;
  /** Initial size from app.json; `frame`, when set, wins. */
  window: { width: number; height: number; minWidth?: number; minHeight?: number };
  frame?: Frame;
  /** Is a runtime connected (a window shows the app)? */
  open: boolean;
  /** Short sha of the app's HEAD. */
  rev: string;
  pins: Pins;
  /** Counts of the app's requested grant items by state (absent: it requests none). */
  grants?: Record<GrantState, number>;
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
  /** Change an app's pins (merged into the current ones); the core saves them and emits apps.changed. */
  "app.pin": { params: { name: string; pins: Partial<Pins> }; result: AppSummary };
  /** Delete an app the user already confirmed deleting in the host's own UI (see app_delete). */
  "app.delete": { params: { name: string }; result: null };
  /** The user's answer to a {@link CoreEvent} `confirm`. */
  "confirm.answer": { params: { id: number; ok: boolean }; result: null };
  /**
   * The user's answers to a `grant.request`, from the grant sheet. Only items of that request count.
   * An allow of a sensitive item without `touchId: true`, or a decision that isn't a boolean, leaves the
   * item pending. Items with no decision stay pending.
   */
  "grant.answer": {
    params: { id: number; decisions: (GrantRef & { allow: boolean; touchId?: boolean })[] };
    result: null;
  };
  /** Every app with requested items, for the Apps × Grants window. */
  "grants.list": { params: Record<string, never>; result: AppGrants[] };
  /**
   * Change one item from the Apps × Grants window: `allowed` (every item needs `touchId: true` here),
   * `denied` (a revoke: ends its streams at once) or `pending` (forget the decision).
   */
  "grant.set": { params: GrantRef & { app: string; state: GrantState; touchId?: boolean }; result: null };
  /** Audit entries, newest first, optionally of one app, before `before` (a seq). Default limit 100. */
  "audit.list": { params: { app?: string; before?: number; limit?: number }; result: AuditEntry[] };
};

/** How long the core waits for a `confirm.answer`; no answer is a no. */
export const CONFIRM_TIMEOUT_MS = 60000;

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
  /** Something the launcher and menu bar show changed (created, deleted, title, open state, pins). */
  | { event: "apps.changed"; apps: AppSummary[] }
  /**
   * Ask the user, in a native dialog the app can't draw, to allow an action an agent requested (today:
   * deleting an app). The host answers with `confirm.answer`. `action` is the confirm button's label.
   */
  | { event: "confirm"; id: number; title: string; message: string; action: string }
  /** The app is gone: remove its stub and hotkey, clear its partition's storage where possible. */
  | { event: "app.deleted"; name: string; id: string }
  /**
   * Show the grant sheet over the app's window (centered on screen if the app has no window): one row per item, Allow / Deny,
   * Touch ID before allowing a sensitive one. Answered with `grant.answer` (same id). A newer request
   * for the same app replaces an unanswered one.
   */
  | {
      event: "grant.request";
      id: number;
      app: { name: string; id: string; title: string };
      items: GrantItem[];
    }
  /** Grants changed (an answer, a set, an app.json change): the Apps × Grants window re-reads. */
  | { event: "grants.changed"; name: string }
  /** A native notification from an app (granted `notifications`); clicking it opens the app. */
  | { event: "notify"; name: string; title: string; body: string }
  /** Open `url` in the default browser (`net.open`, for a granted host only). */
  | { event: "open.url"; name: string; url: string };

export type CoreToHost = CoreResponse | CoreEvent;

/** Storage partition of an app's BrowserView, by app id (so a reused name starts empty). */
export const partition = (id: string): string => `persist:${id}`;

// ───────────────────────────── Core ↔ runtime WebSocket ─────────────────────────────
// One connection per app window, at RUNTIME_WS_PATH on the app's own port. JSON text frames.

export type LogLevel = "log" | "info" | "warn" | "error" | "debug";
export type ErrorSource = "load" | "window" | "promise" | "render";

/** One error seen while loading a page or a shadow. */
export type PageError = { source: ErrorSource; message: string; stack?: string };

/** The result of one check in `checks.ts`. */
export type CheckResult = { name: string; ok: boolean; message?: string; ms: number };

export type RuntimeToCore =
  /**
   * First message after connecting. `rev` is the page's `v` (from `?v=`), if any. A shadow never
   * connects: it talks to its parent page's runtime, which speaks for it.
   */
  | { t: "hello"; rev?: string }
  /** The entry module ran and the first render settled (or failed: errors were sent before this). */
  | { t: "ready"; rev?: string }
  /** Answer to `try`: the shadow loaded `v`, rendered, and ran checks (`ok` only if all of that passed). */
  | {
      t: "attempt";
      id: number;
      ok: boolean;
      errors: PageError[];
      checks: CheckResult[];
      /** The shadow's snapshot after its checks ran, when it rendered. */
      snapshot?: string;
    }
  /** Answer to `swap`: the live page now runs `rev`, or failed and is reloading as `/?v=<rev>`. */
  | { t: "swapped"; rev: string; ok: boolean; error?: string }
  /** Answer to `eval`. `value` is JSON (or `String(x)` when not serializable), cut to EVAL_MAX_CHARS. */
  | { t: "eval"; id: number; ok: true; value: string }
  | { t: "eval"; id: number; ok: false; error: string }
  /** Ask for the user-data feed after `since` (0: everything). Sent after every (re)connect. */
  | { t: "data.sync"; since: number }
  /** Write user data. All ops apply or none; answered by `data.ack` or `data.reject` with the same id. */
  | { t: "data.write"; id: number; ops: DataOp[] }
  /**
   * Call a capability; answered by `cap.result` with the same id. `shadow`: sent by a live page on
   * behalf of its shadow, whose `write` methods are answered `null` without effect. Streaming methods
   * (`files.watch`) answer with a `sub` and then push `cap.event`s until `cap.unsub` or `cap.end`.
   */
  | { t: "cap.call"; id: number; driver: string; method: string; args: Json; shadow?: boolean }
  | { t: "cap.unsub"; sub: number }
  /** console.* calls; args are stringified and each cut to 2000 chars. */
  | { t: "log"; level: LogLevel; text: string; ts: number }
  /** Uncaught errors, unhandled rejections, module load failures, render errors from the SDK's boundary. */
  | { t: "error"; source: ErrorSource; message: string; stack?: string; ts: number }
  /** Answer to a snapshot request. */
  | { t: "snapshot"; id: number; text: string };

// ───────────────────────────── User data ─────────────────────────────
// User data is JSON documents in named collections, written only through these ops. The core keeps them
// in `appDataDir(id)/USER_DB` (SQLite: the documents, and an append-only change feed whose seq never
// repeats) and pushes every change to every runtime of the app. Not in git; never travels with the code.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
/** Document ids: 1–128 chars, no control characters. Overlay collections use the dataset row's id. */
export const DOC_ID_MAX = 128;
/** Max size of one document, as JSON. */
export const DOC_MAX_BYTES = 256_000;

export type DataOp =
  | { op: "put"; collection: string; id: string; doc: Json }
  | { op: "delete"; collection: string; id: string };

export type StoredDoc = { collection: string; id: string; doc: Json };
export type Change = { seq: number; ts: number } & DataOp;

/**
 * The SDK's view of user data, provided by the runtime on `__magic.data`. In a shadow it is an
 * in-memory fork of the parent page's: writes apply locally and reach nobody.
 */
export type DataTransport = {
  /** Resolves after the first feed or snapshot has been applied. */
  ready: Promise<void>;
  /** Every document as of `seq`. */
  current(): { seq: number; docs: StoredDoc[] };
  /** Called with each batch of changes applied after `current()`; `reset` means re-read `current()`. */
  subscribe(fn: (changes: Change[], reset: boolean) => void): () => void;
  /** Apply ops (all or none). Rejects with the core's reason. Subscribers see the changes. */
  write(ops: DataOp[]): Promise<void>;
};

/**
 * The SDK's view of capabilities, provided by the runtime on `__magic.caps`. In a shadow, calls go
 * through the parent page flagged `shadow`. Not a trust boundary: the core checks every call.
 */
export type CapTransport = {
  /** Rejects with a {@link CapError}. */
  call(driver: DriverKey, method: string, args: Json): Promise<Json>;
  /** A streaming method: `ready` resolves with the first answer; `onEvent` gets each `cap.event`. */
  subscribe(
    driver: DriverKey,
    method: string,
    args: Json,
    onEvent: (data: Json) => void,
    onEnd?: (reason: string) => void,
  ): { ready: Promise<Json>; close(): void };
  /** The app's requested items and their states, as last sent by `cap.changed`. */
  status(): GrantStatus[];
  onStatus(fn: (grants: GrantStatus[]) => void): () => void;
};

/**
 * What a failed capability call rejects with, in the page. The runtime and the SDK are separate bundles,
 * so test `e.name === "CapError"` and `e.code`, not `instanceof`.
 */
export class CapError extends Error {
  override name = "CapError";
  constructor(
    readonly code: CapErrorCode,
    message: string,
  ) {
    super(message);
  }
}

// ───────────────────────────── Checks ─────────────────────────────

/**
 * What a check gets. Names match the snapshot's accessible names; every call waits up to 1 s for its
 * target and throws if it is not there.
 */
export type CheckContext = {
  /** Wait until `text` appears in the snapshot. */
  see(text: string): Promise<void>;
  /** Click the button, link, tab or checkbox with this accessible name. */
  click(name: string): Promise<void>;
  /** Type into the field labelled `label` (replacing its value), firing input events. */
  type(label: string, text: string): Promise<void>;
  snapshot(): string;
  wait(ms: number): Promise<void>;
};
/** `checks.ts` default-exports one of these (the SDK's `checks()` helper only types it). */
export type Checks = Record<string, (t: CheckContext) => void | Promise<void>>;
export const CHECK_TIMEOUT_MS = 2000;
export const CHECKS_TOTAL_MS = 5000;

/**
 * What the runtime puts on `globalThis.__magic` for the SDK. The SDK's error boundary reports render
 * errors through it, `store()` keeps local UI state through it (in the partition's localStorage, so it
 * survives reloads, swaps and relaunches), and collections read and write user data through `data`.
 */
export type RuntimeGlobal = {
  reportError(error: unknown, source: ErrorSource): void;
  state: { get(key: string): unknown; set(key: string, value: unknown): void };
  data: DataTransport;
  caps: CapTransport;
  /** True in a shadow page. */
  shadow: boolean;
  /**
   * The SDK registers how to unmount what `render` mounted; the runtime calls it before a swap, then
   * imports the new entry, which calls `render` again.
   */
  onDispose(fn: () => void): void;
};

export type CoreToRuntime =
  /** Reload the page as `/?v=<rev>` (app.json changed, or a swap failed). */
  | { t: "reload"; rev: string }
  /**
   * Load candidate `v` in a shadow: a hidden same-origin iframe at `/?v=<v>&shadow=1` whose runtime
   * keeps `store()` state and user data in memory, starting from copies of the live page's. Wait for
   * its ready, run `checks.ts` if `checks` (2 s each, 5 s in all), take a snapshot, answer `attempt`,
   * remove the iframe. Nothing the shadow does is saved or sent to the core.
   */
  | { t: "try"; id: number; v: string; entry: string; checks: boolean }
  /**
   * Swap in place to `rev`: dispose the current generation (the SDK's root, and timers and listeners
   * that app modules started), import `/<entry>?v=<rev>`, answer `swapped`. `store()` values and user
   * data survive; on failure, reload.
   */
  | { t: "swap"; rev: string; entry: string }
  /** Run `js` (an expression or a function body; `await` allowed) in the live page; answer `eval`. */
  | { t: "eval"; id: number; js: string }
  /** User-data changes after the runtime's `since`, in seq order (also pushed after every write). */
  | { t: "data.feed"; seq: number; changes: Change[] }
  /** Instead of a feed, when `since` is unknown or too old: every document, as of `seq`. */
  | { t: "data.snapshot"; seq: number; docs: StoredDoc[] }
  | { t: "data.ack"; id: number; seq: number }
  | { t: "data.reject"; id: number; error: string }
  | { t: "cap.result"; id: number; ok: true; value: Json; sub?: number }
  | { t: "cap.result"; id: number; ok: false; code: CapErrorCode; error: string }
  | { t: "cap.event"; sub: number; data: Json }
  /** A stream ended (revoked, the file vanished, the driver failed). */
  | { t: "cap.end"; sub: number; reason: string }
  /** The app's requested items and their states; sent after `hello` and on every change. */
  | { t: "cap.changed"; grants: GrantStatus[] }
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
 *   tablist
 *     tab "Trips" selected
 *   tabpanel "Trips"
 *   dialog "New trip" modal
 *   table "Stops"
 *     columnheader "City | Country | Days"
 *     row "Lisbon | Portugal | 2"
 * A table row is one line, its cells joined by ` | `; a row holding controls prints as `row` with one
 * `cell` line per cell beneath it. Hidden nodes are skipped; text is collapsed; the whole is cut to SNAPSHOT_MAX_CHARS with a final
 * `… (cut)` line.
 */
export const SNAPSHOT_FORMAT = "a11y-text-v1";
export const SNAPSHOT_MAX_CHARS = 4000;

/** How long app_write/app_open/app_create wait for `ready` after a reload or open. */
export const READY_TIMEOUT_MS = 8000;
/** How long the core waits for a shadow's `attempt`, and for `swapped`. */
export const SHADOW_TIMEOUT_MS = 10000;
/** app_eval results are cut to this many chars. */
export const EVAL_MAX_CHARS = 4000;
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

/** A file write: whole contents. `base64` only under `data/` (binary datasets such as SQLite files). */
export type FileWrite = { path: string; content: string; encoding?: "utf8" | "base64" };
/** A string replacement: `old` must occur exactly once in the file's current content. */
export type FilePatch = { path: string; old: string; new: string };

export type WriteError = {
  path?: string;
  line?: number;
  column?: number;
  /**
   * "transpile", "patch", "path", "dataset" and "manifest" (app.json, its capabilities) are static:
   * nothing was tried. The others come from the
   * shadow ("check": a check failed; "timeout": the shadow didn't answer) or the reloaded page.
   */
  kind: "transpile" | "patch" | "path" | "dataset" | "manifest" | "check" | "timeout" | ErrorSource;
  message: string;
};

export type ToolInputs = {
  app_list: Record<string, never>;
  /**
   * Creates the directory, app.json and files (a hello-world main.tsx if none), commits, opens it.
   * `data`: files the agent made for the app to explore; each becomes a read + watch `files` request
   * linked as a table named after the file (`results.parquet` → `results`).
   */
  app_create: {
    name: string;
    title: string;
    description?: string;
    files?: FileWrite[];
    open?: boolean;
    data?: string[];
  };
  /** Without paths: the file list. With paths: those files' contents. */
  app_read: { name: string; paths?: string[] };
  /**
   * All-or-nothing. Static checks (paths, patches, transpile, datasets), then, if a window shows the app,
   * the candidate is tried in a shadow; only if that passes is it committed and swapped in.
   */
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
  /** A new commit whose tree is `rev`'s (history is never rewritten), tried and swapped like a write. */
  app_revert: { name: string; rev: string };
  /** Newest first, `limit` default 20. */
  app_history: { name: string; limit?: number };
  app_eval: { name: string; js: string };
  /** Asks the user to confirm in Magic's own dialog; moves the app and its data to the Trash. */
  app_delete: { name: string };
  /** Asks the user (grant sheet) about the app's pending items and waits up to GRANT_TIMEOUT_MS. */
  grant_request: { name: string };
};

/** The result of anything that reloads or opens an app. */
export type LoadResult = {
  rev: string;
  /** Was a window showing the app when the call returned? false: no snapshot; app_open shows it. */
  open: boolean;
  errors: WriteError[];
  snapshot?: string;
};

/** The result of a change: a write, a revert, or a create. */
export type ChangeResult = LoadResult & {
  /** Committed? false: nothing changed on disk or in the window, `errors` says why. */
  saved: boolean;
  /** Was the change tried in a shadow (a window showed the app)? false: static checks only. */
  verified: boolean;
  checks: CheckResult[];
  /** Present when the app requests items the user hasn't allowed. */
  grants?: { pending: GrantItem[]; denied: GrantItem[] };
};

export type LogEntry = { seq: number; ts: number; level: LogLevel; text: string };
export type HistoryEntry = { rev: string; message: string; ts: number };

export type ToolResults = {
  app_list: { apps: Pick<AppSummary, "name" | "title" | "open" | "rev">[] };
  app_create: ChangeResult;
  app_read: { files: { path: string; bytes: number; content?: string }[] };
  app_write: ChangeResult;
  app_snapshot: { open: boolean; snapshot?: string };
  app_logs: { entries: LogEntry[] };
  app_open: LoadResult;
  app_revert: ChangeResult;
  app_history: { entries: HistoryEntry[] };
  /** `open: false`: no window shows the app, nothing ran. */
  app_eval: { open: boolean; ok: boolean; value?: string; error?: string };
  /** false: the user declined, or didn't answer in time. */
  app_delete: { deleted: boolean };
  /** Every requested item with its state after the answer. `asked`: false when nothing was pending. */
  grant_request: { asked: boolean; items: GrantStatus[] };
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
    properties: { path: str(), content: str(), encoding: { type: "string", enum: ["utf8", "base64"] } },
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
      properties: {
        name,
        title: str(),
        description: str(),
        files,
        open: { type: "boolean" },
        data: {
          type: "array",
          items: str("Absolute path of a file to explore (CSV, JSON, SQLite, Parquet)"),
        },
      },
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
      "Write files and/or apply patches (old must match once), all or nothing. Tried in a hidden copy first (load, render, checks.ts); kept only if that passes, then swapped in live keeping state. Returns errors, check results and a text snapshot.",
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
    description:
      "Restore an app's code to an earlier rev (a sha or HEAD~n) as a new commit, tried and swapped in like a write. User data is untouched.",
    inputSchema: { type: "object", properties: { name, rev: str() }, required: ["name", "rev"] },
  },
  app_history: {
    description: "An app's committed changes, newest first: rev, message, time.",
    inputSchema: {
      type: "object",
      properties: { name, limit: { type: "integer" } },
      required: ["name"],
    },
  },
  app_eval: {
    description:
      "Run JavaScript in the open app's page (an expression, or a body with return; await allowed). Returns the result as JSON.",
    inputSchema: { type: "object", properties: { name, js: str() }, required: ["name", "js"] },
  },
  app_delete: {
    description:
      "Delete an app. The user must confirm in Magic; the app and its data go to the Trash. Only when the user asks.",
    inputSchema: { type: "object", properties: { name }, required: ["name"] },
  },
  grant_request: {
    description:
      "Ask the user to allow the capabilities in the app's app.json that are still pending, and wait for the answer. You can't approve them yourself.",
    inputSchema: { type: "object", properties: { name }, required: ["name"] },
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
