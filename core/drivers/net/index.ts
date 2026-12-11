// The `net` driver: HTTP requests from an app, through the core, to granted hosts only. The recipe is
// ../README.md. Items are `host` or `host:port`; every hop (the first request and each redirect) is
// checked against the allowed items and against the addresses the host resolves to, so no grant reaches
// Magic's app ports, link-local or metadata addresses, and a remote name can't be rebound to loopback.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  type Bytes,
  type CapMethods,
  type GrantItem,
  type Json,
  NET_LIMITS,
  PORT_RANGE,
} from "../../contracts.ts";
import { type Driver, DriverError, method } from "../driver.ts";

type FetchArgs = CapMethods["net"]["fetch"]["args"];
type FetchResult = CapMethods["net"]["fetch"]["result"];
type Parsed = {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  as: "text" | "json" | "bytes";
  /** Every URL contacted, in order; set by `run` so the audit summary names each host of a redirect chain. */
  hops?: URL[];
};
type Address = { address: string; family: number };

const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Request headers never forwarded: cookies, the host, hop-by-hop headers; user-agent is always "Magic". */
const DROP_REQUEST = new Set([
  "cookie",
  "cookie2",
  "host",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "user-agent",
]);
const DROP_RESPONSE = new Set(["set-cookie", "set-cookie2"]);
const MAX_URL = 8192;

let resolver = async (host: string): Promise<Address[]> => lookup(host, { all: true, verbatim: true });
/** Tests replace name resolution to point a granted name at an address; returns a restore function. */
export function setResolver(fn: (host: string) => Promise<Address[]>): () => void {
  const prev = resolver;
  resolver = fn;
  return () => {
    resolver = prev;
  };
}

// ── addresses ──

/** An IPv6 address as 16 bytes (an embedded dotted IPv4 tail allowed), or undefined. */
function v6Bytes(ip: string): number[] | undefined {
  let a = ip.toLowerCase().split("%")[0] ?? "";
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (dotted?.[1] && dotted[2]) {
    if (isIP(dotted[2]) !== 4) return undefined;
    const [w = 0, x = 0, y = 0, z = 0] = dotted[2].split(".").map(Number);
    a = `${dotted[1]}${((w << 8) | x).toString(16)}:${((y << 8) | z).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return undefined;
  const words = (h: string | undefined) => (h ? h.split(":") : []);
  const head = words(halves[0]);
  const tail = words(halves[1]);
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || head.length + fill + tail.length !== 8) return undefined;
  const all = [...head, ...Array<string>(fill).fill("0"), ...tail];
  const out: number[] = [];
  for (const w of all) {
    if (!/^[0-9a-f]{1,4}$/.test(w)) return undefined;
    const n = Number.parseInt(w, 16);
    out.push(n >> 8, n & 0xff);
  }
  return out;
}
const zeros = (b: number[], from: number, to: number) => b.slice(from, to).every((x) => x === 0);

/**
 * An address as the IPv4 address it reaches when it is one in disguise (IPv4-mapped `::ffff:0:0/96` in
 * dotted or hex form, IPv4-compatible `::/96`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), else its IPv6
 * bytes.
 */
function classify(ip: string): { v4: number[] } | { v6: number[] } | undefined {
  if (isIP(ip) === 4) return { v4: ip.split(".").map(Number) };
  const b = v6Bytes(ip);
  if (!b) return undefined;
  const tail = { v4: b.slice(12) };
  if (zeros(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return tail;
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(b, 4, 12)) return tail;
  if (zeros(b, 0, 12) && !zeros(b, 12, 15)) return tail;
  if (b[0] === 0x20 && b[1] === 0x02) return { v4: b.slice(2, 6) };
  return { v6: b };
}
function isLoopbackIp(ip: string): boolean {
  const c = classify(ip);
  if (!c) return false;
  return "v4" in c ? c.v4[0] === 127 : zeros(c.v6, 0, 15) && c.v6[15] === 1;
}
/** 0.0.0.0/8, ::, link-local (169.254.0.0/16 with the metadata address, fe80::/10). */
function isNeverIp(ip: string): boolean {
  const c = classify(ip);
  if (!c) return true;
  if ("v4" in c) return c.v4[0] === 0 || (c.v4[0] === 169 && c.v4[1] === 254);
  return zeros(c.v6, 0, 16) || (c.v6[0] === 0xfe && ((c.v6[1] ?? 0) & 0xc0) === 0x80);
}
function isPrivateIp(ip: string): boolean {
  const c = classify(ip);
  if (!c) return false;
  if ("v6" in c) return ((c.v6[0] ?? 0) & 0xfe) === 0xfc;
  const [x = 0, y = 0] = c.v4;
  return (
    x === 10 ||
    (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) ||
    (x === 100 && y >= 64 && y <= 127)
  );
}
const bare = (hostname: string): string => hostname.replace(/^\[|\]$/g, "");
const isLoopbackName = (host: string): boolean => host === "localhost" || isLoopbackIp(bare(host));
const isAppPort = (port: number): boolean => port >= PORT_RANGE.from && port <= PORT_RANGE.to;
const defaultPort = (protocol: string): number => (protocol === "https:" ? 443 : 80);
const portOf = (url: URL): number => (url.port ? Number(url.port) : defaultPort(url.protocol));

// ── items ──

function parseItem(raw: unknown): { host: string; port?: number } {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new DriverError("invalid", "net: each host must be a non-empty string");
  }
  const s = raw.trim().toLowerCase();
  const m = /^([^:]*)(?::(\d{1,5}))?$/.exec(s);
  const host = m?.[1] ?? "";
  if (!m || !(IPV4.test(host) || (HOSTNAME.test(host) && !/^[\d.]+$/.test(host)))) {
    throw new DriverError(
      "invalid",
      `net: "${raw}" is not a host or host:port (no scheme, path, wildcard or user)`,
    );
  }
  const port = m[2] === undefined ? undefined : Number(m[2]);
  if (port !== undefined && (port < 1 || port > 65535))
    throw new DriverError("invalid", `net: bad port in "${raw}"`);
  if (IPV4.test(host) && isNeverIp(host))
    throw new DriverError("refused", `net: ${host} can never be granted`);
  if (port !== undefined && isLoopbackName(host) && isAppPort(port)) {
    throw new DriverError("refused", `net: ${s} is a Magic app port and can never be granted`);
  }
  return { host, port };
}

// ── the checks every hop passes ──

/** The scheme and literal-address rules, without resolving: throws, or gives the URL's host and port. */
function staticCheck(url: URL): { host: string; port: number } {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DriverError("refused", `net: only http and https URLs (${url.protocol})`);
  }
  const host = url.hostname;
  const port = portOf(url);
  const lit = bare(host);
  if (isIP(lit) && isNeverIp(lit)) throw new DriverError("refused", `net: ${host} is never reachable`);
  if (isLoopbackName(host) && isAppPort(port)) {
    throw new DriverError("refused", `net: ${host}:${port} is a Magic app port`);
  }
  if (url.protocol === "http:" && !isLoopbackName(host) && !host.endsWith(".local")) {
    throw new DriverError("refused", `net: ${host} needs https (http only for loopback and .local)`);
  }
  return { host, port };
}

/** The allowed item that covers `url`: same host, and its port (an item without one: the default port). */
function findItem(url: URL, allowed: GrantItem[], host: string, port: number): GrantItem | undefined {
  return allowed.find((g) => {
    if (g.driver !== "net") return false;
    let it: { host: string; port?: number };
    try {
      it = parseItem(g.item);
    } catch {
      return false;
    }
    return (
      it.host === host && (it.port === undefined ? port === defaultPort(url.protocol) : it.port === port)
    );
  });
}

/**
 * Resolves the host and refuses addresses no grant may reach. Gives the checked addresses (IPv4 first):
 * the request connects to one of these, never to a fresh resolution of the name.
 */
async function addressCheck(host: string, port: number): Promise<string[]> {
  const lit = bare(host);
  let addrs: string[];
  if (isIP(lit)) addrs = [lit];
  else {
    try {
      addrs = (await resolver(host)).map((a) => a.address);
    } catch {
      throw new DriverError("failed", `net: cannot resolve ${host}`);
    }
    if (addrs.length === 0) throw new DriverError("failed", `net: cannot resolve ${host}`);
  }
  const loopName = isLoopbackName(host);
  // The app-port rule first, for every address, so its reason is the one reported.
  for (const a of addrs) {
    if (isLoopbackIp(a) && isAppPort(port)) {
      throw new DriverError("refused", `net: ${host}:${port} is a Magic app port (${a})`);
    }
  }
  for (const a of addrs) {
    if (isNeverIp(a))
      throw new DriverError("refused", `net: ${host} resolves to ${a}, which is never reachable`);
    if (!loopName && isLoopbackIp(a))
      throw new DriverError("refused", `net: ${host} resolves to loopback (${a})`);
    // A name (not an address the user named) that resolves into a private network is rebinding;
    // .local names live there by design.
    if (!isIP(lit) && !loopName && !host.endsWith(".local") && isPrivateIp(a)) {
      throw new DriverError("refused", `net: ${host} resolves to a private address (${a})`);
    }
  }
  return [...addrs.filter((a) => isIP(a) === 4), ...addrs.filter((a) => isIP(a) !== 4)];
}

/** Every check for one hop; throws `not-granted` when no allowed item covers it. */
async function checkHop(url: URL, allowed: GrantItem[]): Promise<string[]> {
  const { host, port } = staticCheck(url);
  if (!findItem(url, allowed, host, port))
    throw new DriverError("not-granted", `net: ${url.host} is not granted`);
  return addressCheck(host, port);
}

// ── pinned connections ──

type TlsOptions = { serverName?: string; ca?: string | string[] };
let testTls: TlsOptions = {};
/** Tests trust a self-signed certificate here (`{ ca }`); production never calls it. Returns a restore. */
export function setTestTls(opts: TlsOptions): () => void {
  const prev = testTls;
  testTls = opts;
  return () => {
    testTls = prev;
  };
}
/** Connection errors after which the next checked address is tried (nothing was sent). */
const UNREACHABLE = new Set(["ECONNREFUSED", "ConnectionRefused", "ENETUNREACH", "EHOSTUNREACH"]);

/**
 * Fetches `url` from one of the checked `addrs`, never resolving the name again: the URL carries the
 * address, `Host` the name, and for https the certificate is verified against the name (SNI included).
 */
async function pinnedFetch(url: URL, addrs: string[], init: RequestInit): Promise<Response> {
  const named = !isIP(bare(url.hostname));
  let last: unknown;
  for (const addr of addrs) {
    const target = new URL(url);
    target.hostname = isIP(addr) === 6 ? `[${addr}]` : addr;
    const headers = { ...(init.headers as Record<string, string>), host: url.host };
    const tls =
      url.protocol === "https:" ? { ...testTls, ...(named ? { serverName: url.hostname } : {}) } : {};
    try {
      return await fetch(target, { ...init, headers, tls } as RequestInit);
    } catch (e) {
      last = e;
      const code = (e as { code?: string }).code;
      if (!code || !UNREACHABLE.has(code)) throw e;
    }
  }
  throw last;
}

// ── args ──

function parseUrl(raw: unknown): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL) {
    throw new DriverError("invalid", `net: url must be a string of at most ${MAX_URL} characters`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DriverError("invalid", `net: not a URL: ${raw.slice(0, 200)}`);
  }
  if (url.username || url.password) {
    throw new DriverError("invalid", "net: URLs with a user or password are not allowed");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DriverError("invalid", `net: only http and https URLs (${url.protocol})`);
  }
  url.hash = "";
  return url;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseFetch(args: Json): Parsed {
  if (!isRecord(args)) throw new DriverError("invalid", "net.fetch: expected { url, … }");
  const a = args as Partial<Record<keyof FetchArgs, unknown>>;
  const url = parseUrl(a.url);
  const m = a.method ?? "GET";
  if (typeof m !== "string" || !METHODS.has(m.toUpperCase())) {
    throw new DriverError("invalid", `net.fetch: method must be one of ${[...METHODS].join(", ")}`);
  }
  const method = m.toUpperCase();
  const headers: Record<string, string> = {};
  if (a.headers !== undefined) {
    if (!isRecord(a.headers))
      throw new DriverError("invalid", "net.fetch: headers must be an object of strings");
    const entries = Object.entries(a.headers);
    if (entries.length > 100) throw new DriverError("invalid", "net.fetch: at most 100 headers");
    for (const [k, v] of entries) {
      if (!TOKEN.test(k) || typeof v !== "string" || /[\r\n\0]/.test(v) || v.length > 8192) {
        throw new DriverError("invalid", `net.fetch: bad header ${k.slice(0, 100)}`);
      }
      const name = k.toLowerCase();
      if (!DROP_REQUEST.has(name) && !name.startsWith("proxy-")) headers[name] = v;
    }
  }
  let body: string | Uint8Array | undefined;
  if (a.body !== undefined) {
    if (typeof a.body === "string") body = a.body;
    else if (isRecord(a.body) && typeof a.body.base64 === "string")
      body = Buffer.from(a.body.base64, "base64");
    else throw new DriverError("invalid", "net.fetch: body must be a string or { base64 }");
    const size = typeof body === "string" ? Buffer.byteLength(body) : body.byteLength;
    if (size > NET_LIMITS.maxBytes) throw new DriverError("limit", "net.fetch: request body over 10 MB");
    if (method === "GET" || method === "HEAD") {
      throw new DriverError("invalid", `net.fetch: a ${method} request has no body`);
    }
  }
  const as = a.as ?? "text";
  if (as !== "text" && as !== "json" && as !== "bytes") {
    throw new DriverError("invalid", "net.fetch: as must be text, json or bytes");
  }
  return { url, method, headers, body, as };
}

/** The URL without its query, for the audit log. */
const where = (url: URL): string => `${url.protocol}//${url.host}${url.pathname}`;

// ── run ──

const inFlight = new Map<string, number>();
const sizes = new WeakMap<object, number>();
const tooBig = () => new DriverError("limit", `net.fetch: response over ${NET_LIMITS.maxBytes} bytes`);

async function readCapped(res: Response): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") ?? Number.NaN);
  if (declared > NET_LIMITS.maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooBig();
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > NET_LIMITS.maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooBig();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function decode(bytes: Uint8Array, as: Parsed["as"], url: URL, status: number): Json {
  if (as === "bytes") return { base64: Buffer.from(bytes).toString("base64") } satisfies Bytes;
  const text = new TextDecoder().decode(bytes);
  if (as === "text") return text;
  try {
    return JSON.parse(text) as Json;
  } catch {
    throw new DriverError("failed", `net.fetch: response from ${url.host} is not JSON (status ${status})`);
  }
}

async function doFetch(args: Parsed, allowed: () => GrantItem[], signal: AbortSignal): Promise<FetchResult> {
  let { url, method, body } = args;
  const headers = { ...args.headers };
  for (let hop = 0; ; hop++) {
    // The grants as they are now: a revoke while an earlier hop was in flight counts.
    const addrs = await checkHop(url, allowed());
    args.hops = [...(args.hops ?? []), url];
    const res = await pinnedFetch(url, addrs, {
      method,
      headers: { ...headers, "user-agent": "Magic" },
      body: body as BodyInit | undefined,
      redirect: "manual",
      signal,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location !== null) {
      await res.body?.cancel().catch(() => {});
      if (hop >= NET_LIMITS.redirects) {
        throw new DriverError("limit", `net.fetch: more than ${NET_LIMITS.redirects} redirects`);
      }
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new DriverError("failed", "net.fetch: bad redirect location");
      }
      if (next.username || next.password) {
        throw new DriverError("refused", "net.fetch: redirect to a URL with a user or password");
      }
      next.hash = "";
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        if (method !== "HEAD") method = "GET";
        body = undefined;
        delete headers["content-type"];
      }
      if (next.origin !== url.origin) {
        // Credentials and app headers stay with the origin they were meant for.
        for (const name of Object.keys(headers)) {
          const keep =
            name === "accept" ||
            name === "accept-language" ||
            (name === "content-type" && body !== undefined);
          if (!keep) delete headers[name];
        }
      }
      url = next;
      continue;
    }
    const bytes = method === "HEAD" ? new Uint8Array() : await readCapped(res);
    const out: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      const name = k.toLowerCase();
      if (!DROP_RESPONSE.has(name)) out[name] = v;
    });
    const result: FetchResult = {
      status: res.status,
      url: url.href,
      headers: out,
      body: decode(bytes, args.as, url, res.status),
    };
    sizes.set(result, bytes.byteLength);
    return result;
  }
}

export const driver: Driver = {
  key: "net",
  items(request) {
    if (!Array.isArray(request)) throw new DriverError("invalid", "net: expected an array of hosts");
    const seen = new Map<string, GrantItem>();
    for (const raw of request) {
      const { host, port } = parseItem(raw);
      const item = port === undefined ? host : `${host}:${port}`;
      if (!seen.has(item)) seen.set(item, { driver: "net", item, text: `Reach ${item}`, sensitive: false });
    }
    return [...seen.values()];
  },
  methods: {
    fetch: method<Parsed>({
      kind: "read",
      parse: parseFetch,
      async cover(args, allowed) {
        const { host, port } = staticCheck(args.url);
        const item = findItem(args.url, allowed, host, port);
        if (item) await addressCheck(host, port);
        return item;
      },
      async run(args, ctx) {
        const n = inFlight.get(ctx.app.id) ?? 0;
        if (n >= NET_LIMITS.concurrent) {
          throw new DriverError("limit", `net.fetch: at most ${NET_LIMITS.concurrent} requests at once`);
        }
        inFlight.set(ctx.app.id, n + 1);
        const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(NET_LIMITS.timeoutMs)]);
        try {
          return (await doFetch(args, () => ctx.allowed, signal)) as Json;
        } catch (e) {
          if (e instanceof DriverError) throw e;
          if (signal.aborted && !ctx.signal.aborted) {
            throw new DriverError("limit", `net.fetch: no answer within ${NET_LIMITS.timeoutMs / 1000} s`);
          }
          throw new DriverError("failed", `net.fetch: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
          const left = (inFlight.get(ctx.app.id) ?? 1) - 1;
          if (left > 0) inFlight.set(ctx.app.id, left);
          else inFlight.delete(ctx.app.id);
        }
      },
      summary: (args) => `${args.method} ${(args.hops ?? [args.url]).map(where).join(" -> ")}`,
      bytes: (_args, result) =>
        typeof result === "object" && result !== null ? sizes.get(result) : undefined,
    }),
    open: method<{ url: URL }>({
      kind: "write",
      parse(args) {
        if (!isRecord(args)) throw new DriverError("invalid", "net.open: expected { url }");
        return { url: parseUrl(args.url) };
      },
      async cover(args, allowed) {
        const { host, port } = staticCheck(args.url);
        const item = findItem(args.url, allowed, host, port);
        if (item) await addressCheck(host, port);
        return item;
      },
      async run(args, ctx) {
        ctx.emit({ event: "open.url", name: ctx.app.name, url: args.url.href });
        return null;
      },
      summary: (args) => `OPEN ${where(args.url)}`,
    }),
  },
};
