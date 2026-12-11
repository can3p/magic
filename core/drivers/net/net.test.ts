// The `net` driver against local servers: what a grant reaches, and every refusal and limit.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type CoreEvent, type GrantItem, type Json, NET_LIMITS, PORT_RANGE } from "../../contracts.ts";
import { type CallContext, type DriverEnv, DriverError } from "../driver.ts";
import { driver, setResolver } from "./index.ts";

const env: DriverEnv = { home: "/home/u", paths: {} as DriverEnv["paths"] };
const APP_PORT = 41987;

let server: ReturnType<typeof Bun.serve>;
let other: ReturnType<typeof Bun.serve>;
let appPort: ReturnType<typeof Bun.serve>;
let base: string;
const seen: { path: string; cookie: string | null; ua: string | null; method: string; body: string }[] = [];
const hold: (() => void)[] = [];

/** Bun.serve on a free port outside Magic's app ports (those are refused by design). */
function serve(
  opts: Omit<Parameters<typeof Bun.serve>[0], "port" | "hostname">,
): ReturnType<typeof Bun.serve> {
  for (;;) {
    const s = Bun.serve({ ...opts, hostname: "127.0.0.1", port: 0 } as Parameters<typeof Bun.serve>[0]);
    if (s.port !== undefined && (s.port < PORT_RANGE.from || s.port > PORT_RANGE.to)) return s;
    s.stop(true);
  }
}

beforeAll(() => {
  server = serve({
    async fetch(req) {
      const u = new URL(req.url);
      seen.push({
        path: u.pathname,
        cookie: req.headers.get("cookie"),
        ua: req.headers.get("user-agent"),
        method: req.method,
        body: await req.text(),
      });
      const q = u.searchParams;
      switch (u.pathname) {
        case "/hello":
          return new Response("hi", { headers: { "set-cookie": "sid=1", "x-test": "yes" } });
        case "/json":
          return Response.json({ a: 1 });
        case "/bytes":
          return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
        case "/redirect":
          return new Response(null, {
            status: Number(q.get("status") ?? 302),
            headers: { location: q.get("to") ?? "/hello", "set-cookie": "r=1" },
          });
        case "/loop":
          return new Response(null, {
            status: 302,
            headers: { location: `/loop?n=${Number(q.get("n")) + 1}` },
          });
        case "/big":
          return new Response(new Uint8Array(NET_LIMITS.maxBytes + 1));
        case "/big-stream":
          return new Response(
            new ReadableStream({
              pull(c) {
                c.enqueue(new Uint8Array(1_000_000));
              },
            }),
          );
        case "/hang":
          return new Promise<Response>((r) => hold.push(() => r(new Response("late"))));
        default:
          return new Response("nope", { status: 404 });
      }
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  other = serve({ fetch: () => new Response("other") });
  appPort = Bun.serve({ hostname: "127.0.0.1", port: APP_PORT, fetch: () => new Response("app") });
});
afterAll(() => {
  for (const r of hold) r();
  server.stop(true);
  other.stop(true);
  appPort.stop(true);
});

const items = (hosts: string[]): GrantItem[] => driver.items(hosts, env);
const granted = () => items([`127.0.0.1:${server.port}`]);

function ctx(allowed: GrantItem[], over: Partial<CallContext> = {}): CallContext & { events: CoreEvent[] } {
  const events: CoreEvent[] = [];
  return {
    app: { name: "demo", id: "0123456789abcdef" },
    env,
    item: allowed[0] as GrantItem,
    allowed,
    emit: (e) => events.push(e),
    signal: new AbortController().signal,
    push: () => {},
    events,
    ...over,
  };
}

/** What the broker does: parse, cover (undefined → not-granted), run. */
async function call(
  name: "fetch" | "open",
  args: Json,
  allowed = granted(),
  c = ctx(allowed),
): Promise<Json> {
  const m = driver.methods[name];
  if (!m) throw new Error("no method");
  const a = m.parse(args);
  const item = await m.cover(a, allowed, env);
  if (!item) throw new DriverError("not-granted", "not covered");
  return m.run(a, { ...c, item });
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof DriverError ? e.code : `other: ${String(e)}`;
  }
}
type Res = { status: number; url: string; headers: Record<string, string>; body: Json };

describe("items", () => {
  test("hosts and host:port, lowercased, deduplicated, not sensitive", () => {
    expect(items(["Example.COM", "api.example.com:8443", "127.0.0.1", "example.com"])).toEqual([
      { driver: "net", item: "example.com", text: "Reach example.com", sensitive: false },
      { driver: "net", item: "api.example.com:8443", text: "Reach api.example.com:8443", sensitive: false },
      { driver: "net", item: "127.0.0.1", text: "Reach 127.0.0.1", sensitive: false },
    ]);
  });
  test.each([
    "https://example.com",
    "example.com/path",
    "*.example.com",
    "user@example.com",
    "",
    " ",
    "example.com:0",
    "example.com:99999",
    "::1",
    "1.2.3",
    "exa mple.com",
  ])("refuses malformed %p", (h) => {
    expect(() => items([h])).toThrow(expect.objectContaining({ code: "invalid" }));
  });
  test("refuses a non-array and non-strings", () => {
    expect(() => driver.items("example.com", env)).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() => driver.items([3], env)).toThrow(expect.objectContaining({ code: "invalid" }));
  });
  test.each(["127.0.0.1:41000", "localhost:41999", "169.254.169.254", "0.0.0.0"])("never grants %p", (h) => {
    expect(() => items([h])).toThrow(expect.objectContaining({ code: "refused" }));
  });
});

describe("fetch", () => {
  test("a granted host works; set-cookie never reaches the app; cookie and user-agent are not forwarded", async () => {
    seen.length = 0;
    const r = (await call("fetch", {
      url: `${base}/hello?secret=1#frag`,
      headers: { Cookie: "a=b", "User-Agent": "evil", "X-Ok": "1" },
    })) as Res;
    expect(r.status).toBe(200);
    expect(r.body).toBe("hi");
    expect(r.headers["x-test"]).toBe("yes");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(Object.keys(r.headers).some((k) => k.includes("cookie"))).toBe(false);
    expect(seen.at(-1)).toMatchObject({ path: "/hello", cookie: null, ua: "Magic" });
  });

  test("as json and bytes", async () => {
    expect(((await call("fetch", { url: `${base}/json`, as: "json" })) as Res).body).toEqual({ a: 1 });
    expect(((await call("fetch", { url: `${base}/bytes`, as: "bytes" })) as Res).body).toEqual({
      base64: Buffer.from([1, 2, 3]).toString("base64"),
    });
    expect(await code(call("fetch", { url: `${base}/hello`, as: "json" }))).toBe("failed");
  });

  test("an ungranted host is not covered", async () => {
    expect(await code(call("fetch", { url: `http://127.0.0.1:${other.port}/` }))).toBe("not-granted");
    // An item without a port covers only the default port.
    expect(await code(call("fetch", { url: `${base}/hello` }, items(["127.0.0.1"])))).toBe("not-granted");
  });

  test("remote hosts need https; other schemes are invalid", async () => {
    expect(await code(call("fetch", { url: "http://example.com/" }, items(["example.com"])))).toBe("refused");
    expect(await code(call("fetch", { url: "ftp://example.com/" }, items(["example.com"])))).toBe("invalid");
    expect(await code(call("fetch", { url: "https://u:p@example.com/" }, items(["example.com"])))).toBe(
      "invalid",
    );
  });

  test("an app port is refused by IP, even ungranted", async () => {
    expect(await code(call("fetch", { url: `http://127.0.0.1:${APP_PORT}/` }))).toBe("refused");
    expect(await code(call("fetch", { url: `http://localhost:${APP_PORT}/` }))).toBe("refused");
    expect(await code(call("fetch", { url: `http://[::1]:${APP_PORT}/` }))).toBe("refused");
  });

  test("an app port is refused through a granted name that resolves to it", async () => {
    const restore = setResolver(async () => [{ address: "127.0.0.1", family: 4 }]);
    try {
      const allowed = items([`app.test:${APP_PORT}`]);
      expect(await code(call("fetch", { url: `https://app.test:${APP_PORT}/` }, allowed))).toBe("refused");
    } finally {
      restore();
    }
  });

  test.each([
    ["loopback", "127.0.0.1"],
    ["private", "10.0.0.5"],
    ["metadata", "169.254.169.254"],
    ["link-local v6", "fe80::1"],
    ["mapped loopback", "::ffff:127.0.0.1"],
  ])("a remote name that resolves to %s is refused", async (_l, address) => {
    const restore = setResolver(async () => [
      { address: "93.184.216.34", family: 4 },
      { address, family: address.includes(":") ? 6 : 4 },
    ]);
    try {
      expect(await code(call("fetch", { url: "https://evil.test/" }, items(["evil.test"])))).toBe("refused");
    } finally {
      restore();
    }
  });

  test("a redirect to an app port is refused", async () => {
    for (const to of [`http://127.0.0.1:${APP_PORT}/`, `http://localhost:${APP_PORT}/`]) {
      const url = `${base}/redirect?to=${encodeURIComponent(to)}`;
      expect(
        await code(call("fetch", { url }, items([`127.0.0.1:${server.port}`, `localhost:${server.port}`]))),
      ).toBe("refused");
    }
  });

  test("a redirect to an ungranted host is refused; to a granted one is followed", async () => {
    const to = `http://127.0.0.1:${other.port}/`;
    const url = `${base}/redirect?to=${encodeURIComponent(to)}`;
    expect(await code(call("fetch", { url }))).toBe("not-granted");
    const both = items([`127.0.0.1:${server.port}`, `127.0.0.1:${other.port}`]);
    const r = (await call("fetch", { url }, both)) as Res;
    expect(r).toMatchObject({ status: 200, body: "other", url: to });
  });

  test("a redirect carries no cookies and 303 turns POST into GET", async () => {
    seen.length = 0;
    const r = (await call("fetch", { url: `${base}/redirect?status=303`, method: "POST", body: "x" })) as Res;
    expect(r.body).toBe("hi");
    expect(seen.map((s) => [s.path, s.method, s.body, s.cookie])).toEqual([
      ["/redirect", "POST", "x", null],
      ["/hello", "GET", "", null],
    ]);
  });

  test("at most NET_LIMITS.redirects redirects", async () => {
    expect(await code(call("fetch", { url: `${base}/loop?n=0` }))).toBe("limit");
  });

  test("an oversized body is refused, declared or streamed", async () => {
    expect(await code(call("fetch", { url: `${base}/big` }))).toBe("limit");
    expect(await code(call("fetch", { url: `${base}/big-stream` }))).toBe("limit");
  });

  test("at most NET_LIMITS.concurrent requests at once per app", async () => {
    const ac = new AbortController();
    const c = ctx(granted(), { signal: ac.signal });
    const pending = Array.from({ length: NET_LIMITS.concurrent }, () =>
      code(call("fetch", { url: `${base}/hang` }, granted(), c)),
    );
    await Bun.sleep(50);
    expect(await code(call("fetch", { url: `${base}/hello` }, granted(), c))).toBe("limit");
    // Another app is not limited by this one.
    const c2 = ctx(granted(), { app: { name: "b", id: "fedcba9876543210" } });
    expect(await code(call("fetch", { url: `${base}/hello` }, granted(), c2))).toBe("ok");
    ac.abort();
    expect(await Promise.all(pending)).toEqual(Array(NET_LIMITS.concurrent).fill("failed"));
    // The aborted calls freed their slots.
    expect(await code(call("fetch", { url: `${base}/hello` }))).toBe("ok");
  });

  test("invalid args", async () => {
    for (const args of [
      null,
      { url: 3 },
      { url: `${base}/`, method: "CONNECT" },
      { url: `${base}/`, body: "x" },
      { url: `${base}/`, method: "POST", body: 3 },
      { url: `${base}/`, headers: { "bad name": "x" } },
      { url: `${base}/`, headers: { a: "x\r\ny: z" } },
      { url: `${base}/`, as: "html" },
    ] as Json[]) {
      expect(await code(call("fetch", args))).toBe("invalid");
    }
  });

  test("is a read; the summary has no query; bytes is the response size", async () => {
    const m = driver.methods.fetch;
    expect(m?.kind).toBe("read");
    const a = m?.parse({ url: `${base}/hello?token=secret`, method: "post", body: "" });
    expect(m?.summary(a)).toBe(`POST ${base}/hello`);
    const r = await call("fetch", { url: `${base}/bytes`, as: "bytes" });
    expect(m?.bytes?.(a, r)).toBe(3);
  });
});

describe("open", () => {
  test("is a write and emits open.url for a granted host only", async () => {
    const m = driver.methods.open;
    expect(m?.kind).toBe("write");
    const allowed = items(["example.com"]);
    const c = ctx(allowed);
    expect(await call("open", { url: "https://example.com/a?b=1" }, allowed, c)).toBeNull();
    expect(c.events).toEqual([{ event: "open.url", name: "demo", url: "https://example.com/a?b=1" }]);
    expect(await code(call("open", { url: "https://other.com/" }, allowed))).toBe("not-granted");
    expect(await code(call("open", { url: "http://example.com/" }, allowed))).toBe("refused");
    expect(await code(call("open", { url: "javascript:alert(1)" }, allowed))).toBe("invalid");
    expect(m?.summary(m.parse({ url: "https://example.com/a?b=1" }))).toBe("OPEN https://example.com/a");
  });
});
