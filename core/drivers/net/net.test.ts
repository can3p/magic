// The `net` driver against local servers: what a grant reaches, and every refusal and limit.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { platform } from "node:os";
import { type CoreEvent, type GrantItem, type Json, NET_LIMITS, PORT_RANGE } from "../../contracts.ts";
import { type CallContext, type DriverEnv, DriverError } from "../driver.ts";
import { driver, setResolver, setTestTls } from "./index.ts";
import { LOCALHOST_CERT, LOCALHOST_KEY, WRONG_CERT, WRONG_KEY } from "./test-certs.ts";

const env: DriverEnv = { home: "/home/u", paths: {} as DriverEnv["paths"] };
const APP_PORT = 41987;

let server: ReturnType<typeof Bun.serve>;
let other: ReturnType<typeof Bun.serve>;
let appPort: ReturnType<typeof Bun.serve>;
let base: string;
type Seen = {
  path: string;
  cookie: string | null;
  ua: string | null;
  method: string;
  body: string;
  headers: Record<string, string>;
};
const seen: Seen[] = [];
const otherSeen: Record<string, string>[] = [];
const hold: (() => void)[] = [];

/** Bun.serve on a free port outside Magic's app ports (those are refused by design). */
function serve(
  opts: Omit<Parameters<typeof Bun.serve>[0], "port" | "hostname">,
  hostname = "127.0.0.1",
): ReturnType<typeof Bun.serve> {
  for (;;) {
    const s = Bun.serve({ ...opts, hostname, port: 0 } as Parameters<typeof Bun.serve>[0]);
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
        headers: Object.fromEntries(req.headers),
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
        case "/slow-redirect":
          return new Promise<Response>((r) =>
            hold.push(() =>
              r(new Response(null, { status: 302, headers: { location: q.get("to") ?? "/" } })),
            ),
          );
        case "/loop": {
          const n = Number(q.get("n"));
          if (n >= Number(q.get("max") ?? Number.POSITIVE_INFINITY)) return new Response(`done ${n}`);
          return new Response(null, {
            status: 302,
            headers: { location: `/loop?n=${n + 1}&max=${q.get("max") ?? ""}` },
          });
        }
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
  other = serve({
    fetch: (req) => {
      otherSeen.push(Object.fromEntries(req.headers));
      return new Response("other");
    },
  });
  appPort = Bun.serve({ hostname: "127.0.0.1", port: APP_PORT, fetch: () => new Response("app") });
});
afterAll(() => {
  for (const r of hold) r();
  server.stop(true);
  other.stop(true);
  appPort.stop(true);
});

async function until(f: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !f(); i++) await Bun.sleep(10);
}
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
  return m.run(a, Object.create(c, { item: { value: item } }));
}
/** Runs `fn` with name resolution answering `map[host]` (a list of addresses). */
async function resolving<T>(map: Record<string, string[]>, fn: () => Promise<T>): Promise<T> {
  const restore = setResolver(async (host) =>
    (map[host] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
  );
  try {
    return await fn();
  } finally {
    restore();
  }
}
async function message(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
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
      const p = call("fetch", { url: `https://app.test:${APP_PORT}/` }, allowed);
      expect(await message(p)).toContain("is a Magic app port");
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
    ["hex-mapped loopback", "::ffff:7f00:1"],
    ["NAT64 loopback", "64:ff9b::7f00:1"],
    ["NAT64 metadata", "64:ff9b::169.254.169.254"],
    ["NAT64 private", "64:ff9b::a00:5"],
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

  test("a redirect hop is checked against the grants as they are now, not as the call started", async () => {
    const to = `http://127.0.0.1:${other.port}/`;
    const url = `${base}/slow-redirect?to=${encodeURIComponent(to)}`;
    const start = items([`127.0.0.1:${server.port}`, `127.0.0.1:${other.port}`]);
    let live = start;
    const c = ctx(start, {});
    Object.defineProperty(c, "allowed", { get: () => live });
    const before = otherSeen.length;
    const r = code(call("fetch", { url }, start, c));
    await until(() => seen.some((s) => s.path === "/slow-redirect"));
    live = start.slice(0, 1); // the user revokes the second host while the first is still answering
    for (const f of hold.splice(0)) f();
    expect(await r).toBe("not-granted");
    expect(otherSeen.length).toBe(before);
  });

  test("the summary names every host a redirect contacted", async () => {
    const to = `http://127.0.0.1:${other.port}/y?secret=1`;
    const url = `${base}/redirect?to=${encodeURIComponent(to)}`;
    const both = items([`127.0.0.1:${server.port}`, `127.0.0.1:${other.port}`]);
    const m = driver.methods.fetch as NonNullable<(typeof driver.methods)[string]>;
    const a = m.parse({ url });
    expect(m.summary(a)).toBe(`GET http://127.0.0.1:${server.port}/redirect`);
    await m.run(a, { ...ctx(both), item: both[0] as GrantItem });
    expect(m.summary(a)).toBe(
      `GET http://127.0.0.1:${server.port}/redirect -> http://127.0.0.1:${other.port}/y`,
    );
  });

  test("a disguised loopback address in the URL is still an app port", async () => {
    for (const h of ["[::ffff:7f00:1]", "[::ffff:127.0.0.1]", "[64:ff9b::7f00:1]"]) {
      expect(await message(call("fetch", { url: `http://${h}:${APP_PORT}/` }))).toContain("app port");
    }
  });

  test("a redirect to a granted name that resolves to a private address is refused", async () => {
    const url = `${base}/redirect?to=${encodeURIComponent("https://priv.test/")}`;
    const allowed = items([`127.0.0.1:${server.port}`, "priv.test"]);
    const p = resolving({ "priv.test": ["10.0.0.9"] }, () => call("fetch", { url }, allowed));
    expect(await message(p)).toContain("private address");
  });

  test.each(["file:///etc/passwd", "data:text/plain,hi"])("a redirect to %s is refused", async (to) => {
    const url = `${base}/redirect?to=${encodeURIComponent(to)}`;
    expect(await code(call("fetch", { url }))).toBe("refused");
  });

  test("http to a .local item is allowed, also on a private address", async () => {
    const allowed = items(["printer.local:8080"]);
    const m = driver.methods.fetch;
    const a = m?.parse({ url: "http://printer.local:8080/status" });
    const item = await resolving({ "printer.local": ["192.168.1.20"] }, async () =>
      m?.cover(a, allowed, env),
    );
    expect(item?.item).toBe("printer.local:8080");
  });

  test("a redirect carries no cookies and 303 turns POST into GET", async () => {
    seen.length = 0;
    const r = (await call("fetch", {
      url: `${base}/redirect?status=303`,
      method: "POST",
      body: "x",
      headers: { Cookie: "a=b" },
    })) as Res;
    expect(r.body).toBe("hi");
    expect(seen.map((s) => [s.path, s.method, s.body, s.cookie])).toEqual([
      ["/redirect", "POST", "x", null],
      ["/hello", "GET", "", null],
    ]);
  });

  test("a cross-origin redirect sends only safe headers; a same-origin one keeps them", async () => {
    const headers = {
      Authorization: "Bearer t",
      "X-Api-Key": "k",
      "X-Custom": "c",
      Accept: "text/plain",
      "Accept-Language": "fr",
      "Content-Type": "text/plain",
    };
    seen.length = 0;
    otherSeen.length = 0;
    const to = encodeURIComponent(`http://127.0.0.1:${other.port}/`);
    const both = items([`127.0.0.1:${server.port}`, `127.0.0.1:${other.port}`]);
    await call(
      "fetch",
      { url: `${base}/redirect?status=307&to=${to}`, method: "POST", body: "x", headers },
      both,
    );
    expect(seen[0]?.headers["x-api-key"]).toBe("k");
    const got = otherSeen[0] ?? {};
    for (const h of ["authorization", "x-api-key", "x-custom", "cookie"]) expect(got[h]).toBeUndefined();
    expect(got).toMatchObject({
      accept: "text/plain",
      "accept-language": "fr",
      "content-type": "text/plain",
    });
    expect(got["user-agent"]).toBe("Magic");
    // 303 drops the body, and content-type with it.
    otherSeen.length = 0;
    await call(
      "fetch",
      { url: `${base}/redirect?status=303&to=${to}`, method: "POST", body: "x", headers },
      both,
    );
    expect(otherSeen[0]?.["content-type"]).toBeUndefined();
    // Same origin: the app's headers are kept.
    seen.length = 0;
    await call("fetch", { url: `${base}/redirect?status=302`, headers: { "X-Api-Key": "k" } });
    expect(seen.map((x) => x.headers["x-api-key"])).toEqual(["k", "k"]);
  });

  test("exactly NET_LIMITS.redirects redirects are followed; one more is a limit", async () => {
    const r = (await call("fetch", { url: `${base}/loop?n=0&max=${NET_LIMITS.redirects}` })) as Res;
    expect(r.body).toBe(`done ${NET_LIMITS.redirects}`);
    const more = call("fetch", { url: `${base}/loop?n=0&max=${NET_LIMITS.redirects + 1}` });
    expect(await code(more)).toBe("limit");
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

describe("pinning: the request goes to the checked address, never a fresh lookup", () => {
  test("a name that resolves public for the check and loopback afterwards never reaches loopback", async () => {
    let connections = 0;
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open: () => {
          connections++;
        },
        data: () => {},
      },
    });
    let calls = 0;
    const restore = setResolver(async () => [
      { address: calls++ === 0 ? "203.0.113.7" : "127.0.0.1", family: 4 },
    ]);
    try {
      const allowed = items([`flip.test:${listener.port}`]);
      const c = ctx(allowed, { signal: AbortSignal.timeout(500) });
      expect(await code(call("fetch", { url: `https://flip.test:${listener.port}/` }, allowed, c))).not.toBe(
        "ok",
      );
      await Bun.sleep(50);
      expect(connections).toBe(0);
    } finally {
      restore();
      listener.stop(true);
    }
  });

  // macOS has no 127.0.0.2 on lo0 by default; Linux routes all of 127/8.
  test.skipIf(platform() === "darwin")("connects to the resolved address with the name as Host", async () => {
    const only2 = serve({ fetch: (req) => new Response(`host=${req.headers.get("host")}`) }, "127.0.0.2");
    try {
      // The system resolves localhost to 127.0.0.1, where nothing listens on this port.
      const allowed = items([`localhost:${only2.port}`]);
      const r = (await resolving({ localhost: ["127.0.0.2"] }, () =>
        call("fetch", { url: `http://localhost:${only2.port}/` }, allowed),
      )) as Res;
      expect(r.body).toBe(`host=localhost:${only2.port}`);
      expect(r.url).toBe(`http://localhost:${only2.port}/`);
    } finally {
      only2.stop(true);
    }
  });

  test("https connects to the address and verifies the certificate against the name", async () => {
    const tlsServer = (cert: string, key: string) =>
      serve({ tls: { cert, key }, fetch: (req) => new Response(`tls host=${req.headers.get("host")}`) });
    const good = tlsServer(LOCALHOST_CERT, LOCALHOST_KEY);
    const wrong = tlsServer(WRONG_CERT, WRONG_KEY);
    const restore = setTestTls({ ca: [LOCALHOST_CERT, WRONG_CERT] });
    try {
      const allowed = items([`localhost:${good.port}`, `localhost:${wrong.port}`]);
      const r = (await resolving({ localhost: ["127.0.0.1"] }, () =>
        call("fetch", { url: `https://localhost:${good.port}/` }, allowed),
      )) as Res;
      expect(r.body).toBe(`tls host=localhost:${good.port}`);
      const bad = resolving({ localhost: ["127.0.0.1"] }, () =>
        call("fetch", { url: `https://localhost:${wrong.port}/` }, allowed),
      );
      expect(await code(bad)).toBe("failed");
    } finally {
      restore();
      good.stop(true);
      wrong.stop(true);
    }
  });
});

describe("open", () => {
  test("has the fetch address checks", async () => {
    const allowed = items(["evil.test", `localhost:${server.port}`]);
    const p = resolving({ "evil.test": ["10.0.0.1"] }, () =>
      call("open", { url: "https://evil.test/" }, allowed),
    );
    expect(await message(p)).toContain("private address");
    const q = resolving({ "evil.test": ["127.0.0.1"] }, () =>
      call("open", { url: "https://evil.test/" }, allowed),
    );
    expect(await message(q)).toContain("loopback");
    expect(await code(call("open", { url: `http://localhost:${APP_PORT}/` }, allowed))).toBe("refused");
  });

  test("is a write and emits open.url for a granted host only", async () => {
    const restore = setResolver(async () => [{ address: "93.184.216.34", family: 4 }]);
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
    restore();
  });
});
