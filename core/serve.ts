// One Bun.serve per app, on 127.0.0.1 and the app's own port: the generated index.html, the app's files
// (TS/TSX/JSX transpiled per request), /lib/ and the runtime WebSocket. Never imports or runs app code.
// Every HTML document starts with HARDEN_SCRIPT (WebRTC removal). Every response carries cspFor(port); requests from another origin or site (another app's port is the
// same site), or naming a Host other than 127.0.0.1 or localhost at this port (DNS rebinding), are refused,
// so no other page can read the app's files. Service worker scripts are never served, and the WebSocket
// also needs the app's runtime key (see KEY_PARAM).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import {
  type AppJson,
  appOrigin,
  cspFor,
  HARDEN_SCRIPT,
  indexHtml,
  isAppPath,
  LIB_PREFIX,
  RESOLVE_EXTENSIONS,
  RUNTIME_KEY_PARAM,
  RUNTIME_WS_PATH,
  VERSION_PARAM,
} from "./contracts.ts";
import type { Hub } from "./hub.ts";
import { isTranspiled, transpile } from "./transpile.ts";

export type AppServerOptions = {
  name: string;
  appDir: string;
  libDir: string;
  hub: Hub;
  readAppJson: () => Promise<AppJson>;
};

export type AppServer = { port: number; stop(): void };

const TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  ts: "text/javascript; charset=utf-8",
  tsx: "text/javascript; charset=utf-8",
  jsx: "text/javascript; charset=utf-8",
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
};
const contentType = (path: string): string =>
  TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

const HEADERS = { "Cache-Control": "no-store" };

/** HTML that may come before {@link HARDEN_SCRIPT}: a BOM, HTML whitespace and a doctype; none of it can run. */
const BEFORE_HARDEN = /^\uFEFF?[\t\n\f\r ]*(?:<!doctype[^>]*>)?/i;
/**
 * An app's HTML with {@link HARDEN_SCRIPT} first in `<head>`, so it runs before any of the app's scripts.
 * The app's own `<html>` tag that follows only adds its attributes, and its `<head>` tag is ignored.
 */
export function withHardening(html: string): string {
  const keep = BEFORE_HARDEN.exec(html)?.[0] ?? "";
  return `${keep}<html><head><script>${HARDEN_SCRIPT}</script>${html.slice(keep.length)}`;
}
const notFound = () => new Response("not found", { status: 404, headers: HEADERS });

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Is `abs` (after symlinks) inside `root`? */
async function inside(root: string, abs: string): Promise<boolean> {
  try {
    const [r, a] = await Promise.all([realpath(root), realpath(abs)]);
    return a.startsWith(r + sep);
  } catch {
    return false;
  }
}

async function serveLib(libDir: string, rest: string): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(rest);
  } catch {
    return notFound();
  }
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === ".." || s === ".") || rel.includes("\\") || rel.includes("\0"))
    return notFound();
  const abs = join(libDir, rel);
  if (!(await isFile(abs)) || !(await inside(libDir, abs))) return notFound();
  return new Response(Bun.file(abs), { headers: { ...HEADERS, "Content-Type": contentType(rel) } });
}

async function serveApp(appDir: string, rest: string, v?: string): Promise<Response> {
  let rel: string;
  try {
    rel = decodeURIComponent(rest);
  } catch {
    return notFound();
  }
  if (!isAppPath(rel)) return notFound();
  const candidates = [rel, ...RESOLVE_EXTENSIONS.map((e) => rel + e)];
  for (const c of candidates) {
    const abs = join(appDir, c);
    if (!(await isFile(abs)) || !(await inside(appDir, abs))) continue;
    if (isTranspiled(c)) {
      const r = transpile(c, await Bun.file(abs).text(), v);
      if ("error" in r) {
        const where = r.error.line ? `:${r.error.line}:${r.error.column}` : "";
        return new Response(`${c}${where} ${r.error.message}`, { status: 500, headers: HEADERS });
      }
      return new Response(r.js, { headers: { ...HEADERS, "Content-Type": TYPES.js as string } });
    }
    const type = contentType(c);
    if (type === TYPES.html)
      return new Response(withHardening(await Bun.file(abs).text()), {
        headers: { ...HEADERS, "Content-Type": type },
      });
    return new Response(Bun.file(abs), { headers: { ...HEADERS, "Content-Type": type } });
  }
  return notFound();
}

/** The `?v=` of a request (a rev or a candidate id), if it looks like one. */
function versionOf(url: URL): string | undefined {
  const v = url.searchParams.get(VERSION_PARAM);
  return v && /^[0-9A-Za-z]{1,40}$/.test(v) ? v : undefined;
}

/** Fetch metadata a page on another origin sends; "same-origin" and "none" (the host) pass. */
const FOREIGN_SITES = new Set(["cross-site", "same-site"]);

/** Is `req` from somewhere other than the app's own page (or the host, or a headerless client)? */
function foreign(req: Request, port: number): boolean {
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== appOrigin(port)) return true;
  return FOREIGN_SITES.has(req.headers.get("sec-fetch-site") ?? "");
}

/** Is the Host header this server's own? Anything else is DNS rebinding: a foreign name resolving here. */
function ownHost(req: Request, port: number): boolean {
  const host = req.headers.get("host");
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/**
 * The runtime key: the secret a runtime's WebSocket upgrade must carry, since any local process can forge
 * an Origin. One per app port and per core run, never served: it reaches the window only in the fragment
 * of {@link windowUrl}, which the core hands the host; the runtime keeps it in sessionStorage, strips it
 * from the address and sends it as `?magic-key=` on the WebSocket URL.
 */
export const KEY_PARAM = RUNTIME_KEY_PARAM;
const RUN_SECRET = randomBytes(32);
export const runtimeKey = (port: number): string =>
  createHmac("sha256", RUN_SECRET).update(String(port)).digest("hex");
/** The address an app window opens: the app's page with the runtime key in the fragment. */
export const windowUrl = (port: number): string => `${appOrigin(port)}/#${KEY_PARAM}=${runtimeKey(port)}`;
/** The runtime WebSocket URL with the key, for clients other than the runtime (tests). */
export const runtimeWsUrl = (port: number): string =>
  `ws://127.0.0.1:${port}${RUNTIME_WS_PATH}?${KEY_PARAM}=${runtimeKey(port)}`;

/** Does `url` carry the runtime key of `port`? Compared in constant time. */
function keyed(url: URL, port: number): boolean {
  const given = Buffer.from(url.searchParams.get(KEY_PARAM) ?? "");
  const want = Buffer.from(runtimeKey(port));
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * Is `req` the fetch of a service worker script (or one of its imports)? A service worker could answer
 * the page's navigations with responses that lack the CSP, and would outlive any fix to the app's code,
 * so none is ever served. Dedicated and shared workers stay: what they load carries the CSP.
 */
function serviceWorker(req: Request): boolean {
  return (
    req.headers.get("service-worker") === "script" || req.headers.get("sec-fetch-dest") === "serviceworker"
  );
}

/** Start the app's server on `port`; throws if the port is taken. */
export function startAppServer(opts: AppServerOptions, port: number): AppServer {
  const { name, appDir, libDir, hub, readAppJson } = opts;
  const server = Bun.serve<{ name: string }>({
    hostname: "127.0.0.1",
    port,
    async fetch(req, srv) {
      let res: Response | undefined;
      try {
        res = await route(req, srv);
      } catch (e) {
        res = new Response(`internal error: ${(e as Error).message}`, { status: 500, headers: HEADERS });
      }
      res?.headers.set("Content-Security-Policy", cspFor(srv.port as number));
      return res;
    },
    websocket: {
      open: (ws) => hub.connect(name, ws),
      message: (ws, data) => hub.message(name, typeof data === "string" ? data : data.toString(), ws),
      close: (ws) => hub.disconnect(name, ws),
    },
  });
  /** The response to `req`, without the CSP; undefined once upgraded to a WebSocket. */
  async function route(req: Request, srv: Bun.Server<{ name: string }>): Promise<Response | undefined> {
    const port = srv.port as number;
    if (!ownHost(req, port)) return new Response("forbidden host", { status: 403 });
    if (foreign(req, port)) return new Response("forbidden origin", { status: 403 });
    if (serviceWorker(req)) return new Response("no service workers", { status: 403 });
    const url = new URL(req.url);
    if (url.pathname === RUNTIME_WS_PATH) {
      if (req.headers.get("origin") !== appOrigin(port))
        return new Response("forbidden origin", { status: 403 });
      if (!keyed(url, port)) return new Response("forbidden", { status: 403 });
      if (srv.upgrade(req, { data: { name } })) return undefined;
      return new Response("expected a WebSocket", { status: 426 });
    }
    if (req.method !== "GET" && req.method !== "HEAD")
      return new Response("method not allowed", { status: 405 });
    const v = versionOf(url);
    if (url.pathname === "/")
      return new Response(indexHtml(await readAppJson(), v), {
        headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" },
      });
    if (url.pathname.startsWith(LIB_PREFIX)) return serveLib(libDir, url.pathname.slice(LIB_PREFIX.length));
    return serveApp(appDir, url.pathname.slice(1), v);
  }
  return { port: server.port as number, stop: () => void server.stop(true) };
}
