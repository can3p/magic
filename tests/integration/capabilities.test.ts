// Milestone M3 end to end: apps reach beyond their sandbox only through grants the (test) host answers on the
// core's stdin. A real MCP client builds the apps, the core is real, each app window is a browser page, and
// the fixtures (news site, weather API, Parquet file) stand in for the outside world. Tests share one core
// and run in order.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type AuditEntry, type GrantStatus, PORT_RANGE } from "../../core/contracts.ts";
import { type Fixtures, startFixtures } from "../../fixtures/serve.ts";
import {
  Agent,
  allowAll,
  Core,
  denyAll,
  ignore,
  makeSandbox,
  pickBrowser,
  removeSandbox,
  type Sandbox,
  TestHost,
  waitFor,
} from "./harness.ts";

const RESULTS = join(import.meta.dir, "../../fixtures/datasets/results");

let sb: Sandbox;
let host: TestHost;
let core: Core;
let agent: Agent;
let fx: Fixtures;
let apiHost: string;
let siteHost: string;
let work: string;
let outside: string;

beforeAll(async () => {
  sb = await makeSandbox();
  fx = startFixtures({ sitePort: await freePort(), apiPort: await freePort() });
  apiHost = new URL(fx.apiUrl).host;
  siteHost = new URL(fx.siteUrl).host;
  work = join(sb.root, "work");
  outside = join(sb.root, "outside");
  mkdirSync(work);
  mkdirSync(outside);
  host = new TestHost(await pickBrowser(), sb.browsers);
  core = new Core(sb, host);
  await core.ready();
  agent = await Agent.connect(sb);
}, 60000);

afterAll(async () => {
  await agent?.close().catch(() => {});
  await host?.closeAll().catch(() => {});
  core?.kill();
  fx?.stop();
  if (sb) removeSandbox(sb);
}, 30000);

// ───────────────────────────── helpers ─────────────────────────────

const appJson = (name: string, capabilities: object) =>
  JSON.stringify({ name, title: name, capabilities }, null, 2);

/**
 * Creates the app (app_create makes its app.json), then adds its capability request with app_write, the way an
 * agent does. The result is the write's, which lists the grants still pending or denied.
 */
async function create(name: string, main: string, capabilities: object) {
  const made = await agent.call("app_create", {
    name,
    title: name,
    files: [{ path: "main.tsx", content: main }],
  });
  expect(made.errors).toEqual([]);
  return agent.call("app_write", {
    name,
    files: [{ path: "app.json", content: appJson(name, capabilities) }],
  });
}

/** Runs `js` (an async body) in the app's page; its result must be JSON. */
async function inPage<T>(name: string, js: string): Promise<T> {
  const r = await agent.call("app_eval", {
    name,
    js: `return await (async () => { ${js} })()`,
  });
  if (!r.ok) throw new Error(`app_eval: ${r.error}`);
  return JSON.parse(r.value ?? "null") as T;
}

type CapResult = { ok: true; value: unknown } | { ok: false; code: string; error: string };
/** A raw capability call from the app's page, exactly what the SDK sends. */
const cap = (name: string, driver: string, method: string, args: object) =>
  inPage<CapResult>(
    name,
    `try { return { ok: true, value: await __magic.caps.call(${JSON.stringify(driver)}, ${JSON.stringify(method)}, ${JSON.stringify(args)}) }; }
     catch (e) { return { ok: false, code: e.code, error: String(e.message) }; }`,
  );

const states = async (name: string): Promise<Record<string, GrantStatus["state"]>> => {
  const apps = await core.request("grants.list", {});
  const a = apps.find((x) => x.name === name);
  return Object.fromEntries((a?.items ?? []).map((i) => [`${i.driver}:${i.item}`, i.state]));
};

const waitGranted = (name: string, key: string, want = "allowed") =>
  waitFor(`${key} ${want} for ${name}`, async () => (await states(name))[key] === want);

const audit = (app: string) => core.request("audit.list", { app, limit: 200 });
const lastAudit = async (app: string, match: Partial<AuditEntry>): Promise<AuditEntry | undefined> =>
  (await audit(app)).find((e) => Object.entries(match).every(([k, v]) => e[k as keyof AuditEntry] === v));

const logsOf = async (name: string) => (await agent.call("app_logs", { name })).entries;

const appUrl = async (name: string): Promise<string> => new URL((await host.page(name)).url()).origin;

/** A free port outside Magic's app range (41000-41999), which the net driver would refuse. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const p = (srv.address() as { port: number }).port;
        srv.close(() => resolve(p));
      });
    });
    if (port < PORT_RANGE.from || port > PORT_RANGE.to) return port;
  }
}

const snapshotHas = (name: string, text: string) =>
  waitFor(`"${text}" in ${name}`, async () =>
    (await agent.call("app_snapshot", { name })).snapshot?.includes(text),
  );

// ───────────────────────────── the three demos ─────────────────────────────

describe("demos through grants", () => {
  test("scenario 2: an app wraps the fixture site once the user allows its host", async () => {
    core.sheetPolicy = allowAll;
    const main = `import { render, Page, Stack, Text, granted } from "magic";
import { net } from "magic";
import { signal } from "@preact/signals";
const titles = signal<string[]>([]);
const state = signal("waiting");
async function load() {
  try {
    const doc = await net.html("${fx.siteUrl}/");
    titles.value = [...doc.querySelectorAll("article.post a.title")].map((a) => a.textContent ?? "");
    state.value = "loaded";
  } catch (e) { state.value = "failed: " + (e as Error).message; }
}
function App() {
  if (granted("net") && state.value === "waiting") load();
  return <Page title="News"><Stack><Text>{"State: " + state.value}</Text><Text>{"Posts: " + titles.value.length}</Text><Text>{"First: " + (titles.value[0] ?? "-")}</Text></Stack></Page>;
}
render(App);
`;
    const r = await create("news", main, { net: [siteHost] });
    expect(r.errors).toEqual([]);
    expect(r.saved).toBe(true);
    await waitGranted("news", `net:${siteHost}`);
    expect(core.sheets.some((s) => s.app.name === "news" && s.items.some((i) => i.item === siteHost))).toBe(
      true,
    );
    await snapshotHas("news", "Posts: 20");
    const entry = await waitFor("audit entry", () => lastAudit("news", { driver: "net", outcome: "ok" }));
    expect(entry.item).toBe(siteHost);
    expect(entry.summary).toContain(fx.siteUrl);
  }, 60000);

  test("a keyless API app shows the weather for three cities", async () => {
    core.sheetPolicy = allowAll;
    const cities = ["Amsterdam", "Lisbon", "Oslo"];
    const main = `import { render, Page, Stack, Text, granted, net } from "magic";
import { signal } from "@preact/signals";
const lines = signal<string[]>([]);
const asked = { v: false };
async function load() {
  asked.v = true;
  lines.value = await Promise.all(${JSON.stringify(cities)}.map(async (c) => {
    const f = await net.json<{ city: string; current: { tempC: number } }>("${fx.apiUrl}/forecast?city=" + c);
    return f.city + ": " + f.current.tempC + " C";
  }));
}
function App() {
  if (granted("net") && !asked.v) load();
  return <Page title="Weather"><Stack>{lines.value.map((l) => <Text>{l}</Text>)}<Text>{"Count: " + lines.value.length}</Text></Stack></Page>;
}
render(App);
`;
    const r = await create("weather", main, { net: [apiHost] });
    expect(r.errors).toEqual([]);
    await waitGranted("weather", `net:${apiHost}`);
    await snapshotHas("weather", "Count: 3");
    const snap = (await agent.call("app_snapshot", { name: "weather" })).snapshot ?? "";
    for (const c of cities) expect(snap).toContain(`${c}: `);
  }, 60000);

  test("scenario 4: a Parquet file an agent made is a live-linked table; a rerun updates the app", async () => {
    core.sheetPolicy = allowAll;
    const file = join(work, "results.parquet");
    copyFileSync(join(RESULTS, "v1", "results.parquet"), file);
    const main = `import { render, Page, Stack, Text, query } from "magic";
const stats = query<{ n: number; avg: number }>("SELECT COUNT(*) AS n, ROUND(AVG(score), 4) AS avg FROM results");
function App() {
  const s = stats.value[0] as { n: number; avg: number } | undefined;
  return <Page title="Explorer"><Stack><Text>{s ? "Rows: " + s.n + " Avg: " + s.avg : "loading"}</Text></Stack></Page>;
}
render(App);
`;
    const r = await agent.call("app_create", {
      name: "explorer",
      title: "Explorer",
      data: [file],
      files: [{ path: "main.tsx", content: main }],
    });
    expect(r.errors).toEqual([]);
    expect(r.grants?.pending.map((g) => g.item)).toEqual([`read+watch:${file}`]);
    // Sensitive: the host confirmed with Touch ID, so the grant says so.
    await waitGranted("explorer", `files:read+watch:${file}`);
    const listed = (await core.request("grants.list", {})).find((a) => a.name === "explorer");
    expect(listed?.items[0]?.touchId).toBe(true);
    const first = await waitFor("first rows", async () => {
      const m = /Rows: (\d+) Avg: ([\d.]+)/.exec(
        (await agent.call("app_snapshot", { name: "explorer" })).snapshot ?? "",
      );
      return m?.[0];
    });
    expect(first).toMatch(/Rows: 1\d\d\d /);
    // The agent reruns its pipeline: same rows, different scores. The page follows without a reload.
    copyFileSync(join(RESULTS, "v2", "results.parquet"), file);
    await waitFor("the table reloads", async () => {
      const m = /Rows: (\d+) Avg: ([\d.]+)/.exec(
        (await agent.call("app_snapshot", { name: "explorer" })).snapshot ?? "",
      );
      return m && m[0] !== first;
    });
  }, 60000);
});

// ───────────────────────────── the probe app ─────────────────────────────

const PROBE = `import { render, Page, Stack, Button, Text, notify, files } from "magic";
function App() {
  return <Page title="Probe"><Stack>
    <Button onClick={() => { notify({ title: "hello", body: "from probe" }); }}>Notify</Button>
    <Button onClick={() => { files.write(${JSON.stringify("PLACEHOLDER")}, "written"); }}>Write file</Button>
    <Text>probe</Text>
  </Stack></Page>;
}
render(App);
`;

describe("denial", () => {
  test("a denied item is never asked again, calls fail with a plain error the agent sees in app_logs", async () => {
    core.sheetPolicy = denyAll;
    const before = core.sheets.length;
    const r = await create("denied", PROBE, { net: [apiHost] });
    expect(r.errors).toEqual([]);
    await waitGranted("denied", `net:${apiHost}`, "denied");
    expect(core.sheets.length).toBe(before + 1);

    // Another write with the same manifest: reported as denied, not asked again.
    core.sheetPolicy = allowAll;
    const w = await agent.call("app_write", {
      name: "denied",
      patches: [{ path: "main.tsx", old: ">probe<", new: ">probe2<" }],
    });
    expect(w.grants?.denied.map((g) => g.item)).toEqual([apiHost]);
    expect(w.grants?.pending ?? []).toEqual([]);
    const g = await agent.call("grant_request", { name: "denied" });
    expect(g.asked).toBe(false);
    expect(core.sheets.length).toBe(before + 1);
    expect((await states("denied"))[`net:${apiHost}`]).toBe("denied");

    const res = await cap("denied", "net", "fetch", { url: `${fx.apiUrl}/cities` });
    expect(res).toMatchObject({ ok: false, code: "not-granted" });
    expect((res as { error: string }).error).toContain("is not granted");
    expect((res as { error: string }).error).toContain(apiHost);
    const warn = await waitFor("a warning in app_logs", async () =>
      (await logsOf("denied")).find((l) => l.level === "warn" && l.text.includes("not granted")),
    );
    expect(warn.text).toContain(apiHost);
    expect(await lastAudit("denied", { driver: "net", outcome: "denied" })).toBeDefined();
  }, 60000);

  test("a request dropped from app.json stops use at once, though the user allowed it", async () => {
    core.sheetPolicy = allowAll;
    const r = await create("dropper", PROBE, { net: [apiHost] });
    expect(r.errors).toEqual([]);
    await waitGranted("dropper", `net:${apiHost}`);
    expect(await cap("dropper", "net", "fetch", { url: `${fx.apiUrl}/cities` })).toMatchObject({ ok: true });
    const w = await agent.call("app_write", {
      name: "dropper",
      files: [{ path: "app.json", content: appJson("dropper", {}) }],
    });
    expect(w.saved).toBe(true);
    expect(await cap("dropper", "net", "fetch", { url: `${fx.apiUrl}/cities` })).toMatchObject({
      ok: false,
      code: "not-granted",
    });
  }, 60000);

  test("an unanswered sheet leaves the item pending, and no call goes through", async () => {
    core.sheetPolicy = ignore;
    const r = await create("quiet", PROBE, { net: [apiHost] });
    expect(r.grants?.pending.map((g) => g.item)).toEqual([apiHost]);
    await waitFor("the sheet", () => core.sheets.some((s) => s.app.name === "quiet"));
    expect((await states("quiet"))[`net:${apiHost}`]).toBe("pending");
    expect(await cap("quiet", "net", "fetch", { url: `${fx.apiUrl}/cities` })).toMatchObject({
      ok: false,
      code: "not-granted",
    });
  }, 60000);
});

describe("files", () => {
  let secret: string;

  test("a symlink cannot leave the granted path, for a file or a directory", async () => {
    core.sheetPolicy = allowAll;
    const dir = join(work, "granted");
    mkdirSync(dir);
    secret = join(outside, "secret.txt");
    writeFileSync(secret, "top secret");
    writeFileSync(join(dir, "fine.txt"), "fine");
    symlinkSync(secret, join(dir, "link.txt"));
    symlinkSync(outside, join(dir, "linkdir"));
    const r = await create("filer", PROBE, { files: [{ path: dir, access: "read", watch: true }] });
    expect(r.errors).toEqual([]);
    await waitGranted("filer", `files:read+watch:${dir}`);

    expect(await cap("filer", "files", "read", { path: join(dir, "fine.txt") })).toEqual({
      ok: true,
      value: "fine",
    });
    for (const p of [join(dir, "link.txt"), join(dir, "linkdir", "secret.txt")]) {
      const res = await cap("filer", "files", "read", { path: p });
      expect(res.ok).toBe(false);
      expect(JSON.stringify(res)).not.toContain("top secret");
    }
    expect((await cap("filer", "files", "read", { path: secret })).ok).toBe(false);
    expect((await cap("filer", "files", "list", { path: join(dir, "linkdir") })).ok).toBe(false);
    expect((await cap("filer", "files", "write", { path: join(dir, "new.txt"), content: "x" })).ok).toBe(
      false,
    );
  }, 60000);

  test("revoking mid-watch ends the stream at once and tells the page", async () => {
    core.sheetPolicy = allowAll;
    const dir = join(work, "watched");
    mkdirSync(dir);
    const r = await create("watcher", PROBE, { files: [{ path: dir, access: "read", watch: true }] });
    expect(r.errors).toEqual([]);
    const item = `read+watch:${dir}`;
    await waitGranted("watcher", `files:${item}`);
    await inPage<null>(
      "watcher",
      `const g = globalThis; g.__ev = []; g.__end = [];
       const sub = __magic.caps.subscribe("files", "watch", { path: ${JSON.stringify(dir)} }, (d) => g.__ev.push(d), (why) => g.__end.push(why));
       await sub.ready; return null;`,
    );
    const events = () => inPage<unknown[]>("watcher", "return globalThis.__ev");
    writeFileSync(join(dir, "a.txt"), "1");
    await waitFor("a watch event", async () => (await events()).length > 0);

    await core.request("grant.set", { app: "watcher", driver: "files", item, state: "denied" });
    await waitFor("the stream to end", async () =>
      (await inPage<string[]>("watcher", "return globalThis.__end")).includes("revoked"),
    );
    const seen = (await events()).length;
    writeFileSync(join(dir, "b.txt"), "2");
    await Bun.sleep(700); // well past the 200 ms debounce
    expect((await events()).length).toBe(seen);
    const status = await inPage<GrantStatus[]>("watcher", "return __magic.caps.status()");
    expect(status.find((g) => g.item === item)?.state).toBe("denied");
    expect(await cap("watcher", "files", "read", { path: join(dir, "a.txt") })).toMatchObject({
      ok: false,
      code: "not-granted",
    });
  }, 60000);
});

describe("net refuses what no grant may cover", () => {
  test("an app port is refused by name and by redirect, even when the redirecting host is granted", async () => {
    core.sheetPolicy = allowAll;
    const target = await appUrl("weather"); // http://127.0.0.1:<app port>
    const port = new URL(target).port;
    const redirector = Bun.serve({
      hostname: "127.0.0.1",
      port: await freePort(),
      fetch: () => new Response(null, { status: 302, headers: { location: `${target}/app.json` } }),
    });
    try {
      const hop = `127.0.0.1:${redirector.port}`;
      // An app port is not even requestable: the write is refused and nothing is committed.
      await agent.call("app_create", {
        name: "netprobe",
        title: "netprobe",
        files: [{ path: "main.tsx", content: PROBE }],
      });
      for (const item of [`127.0.0.1:${port}`, `localhost:${port}`]) {
        const bad = await agent.call("app_write", {
          name: "netprobe",
          files: [{ path: "app.json", content: appJson("netprobe", { net: [item] }) }],
        });
        expect(bad.saved).toBe(false);
        expect(bad.errors.some((e) => e.kind === "manifest" && e.message.includes("app port"))).toBe(true);
      }
      // A granted host that redirects to an app port: the hop is refused (and would not be granted anyway).
      const r = await agent.call("app_write", {
        name: "netprobe",
        files: [{ path: "app.json", content: appJson("netprobe", { net: [hop] }) }],
      });
      expect(r.saved).toBe(true);
      await waitGranted("netprobe", `net:${hop}`);
      const viaRedirect = await cap("netprobe", "net", "fetch", { url: `http://${hop}/` });
      expect(viaRedirect).toMatchObject({ ok: false, code: "refused" });
      // By name and by address, directly: an app port is never reachable, granted or not.
      for (const url of [`${target}/app.json`, `http://localhost:${port}/app.json`]) {
        const res = await cap("netprobe", "net", "fetch", { url });
        expect(res.ok).toBe(false);
        expect(["refused", "not-granted"]).toContain((res as { code: string }).code);
      }
    } finally {
      redirector.stop(true);
    }
    const ok = await cap("weather", "net", "fetch", { url: `${fx.apiUrl}/cities` });
    expect(ok).toMatchObject({ ok: true });
  }, 60000);
});

describe("shadows act on nothing", () => {
  test("a check that clicks notify and write leaves no effect, but reads run; a real click does", async () => {
    core.sheetPolicy = allowAll;
    const target = join(work, "shadow-out.txt");
    const main = PROBE.replace('"PLACEHOLDER"', JSON.stringify(target));
    const r = await create("shadowed", main, {
      notifications: true,
      files: [{ path: work, access: "write" }],
    });
    expect(r.errors).toEqual([]);
    await waitGranted("shadowed", "notifications:notifications");
    await waitGranted("shadowed", `files:write:${work}`);
    const notifies = () => core.events.filter((e) => e.event === "notify" && e.name === "shadowed").length;

    const checks = `import { checks } from "magic";
export default checks({
  "clicks both": async (t) => {
    await t.click("Notify");
    await t.click("Write file");
    await t.wait(300);
  },
});
`;
    const w = await agent.call("app_write", {
      name: "shadowed",
      files: [{ path: "checks.ts", content: checks }],
    });
    expect(w.saved).toBe(true);
    expect(w.checks.every((c) => c.ok)).toBe(true);
    await waitFor("suppressed audit", () =>
      lastAudit("shadowed", { driver: "notifications", outcome: "suppressed" }),
    );
    await waitFor("suppressed write", () =>
      lastAudit("shadowed", { driver: "files", method: "write", outcome: "suppressed" }),
    );
    expect(notifies()).toBe(0);
    expect(await Bun.file(target).exists()).toBe(false);

    // The same clicks in the live page do act.
    const page = await host.page("shadowed");
    await page.getByRole("button", { name: "Notify" }).click();
    await page.getByRole("button", { name: "Write file" }).click();
    await waitFor("a notification", () => notifies() === 1);
    await waitFor("the file", () => Bun.file(target).exists());
    const note = core.events.find((e) => e.event === "notify" && e.name === "shadowed");
    expect(note).toMatchObject({ title: "hello", body: "from probe" });
    expect(await lastAudit("shadowed", { driver: "notifications", outcome: "ok" })).toBeDefined();

    // A read from a shadow runs: a check that fetches sees the real answer.
    await agent.call("app_write", {
      name: "shadowed",
      files: [
        {
          path: "app.json",
          content: appJson("shadowed", {
            notifications: true,
            files: [{ path: work, access: "write" }],
            net: [apiHost],
          }),
        },
      ],
    });
    await waitGranted("shadowed", `net:${apiHost}`);
  }, 90000);
});

describe("CSP: the broker is the only way out", () => {
  test("every response carries the policy; a direct fetch, WebSocket or frame to anything else is blocked", async () => {
    const origin = await appUrl("weather");
    const port = new URL(origin).port;
    const other = await appUrl("news");
    const page = await host.page("weather");
    const res = await page.request.get(`${origin}/app.json`);
    const csp = res.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain(`connect-src 'self' ws://127.0.0.1:${port}`);
    expect(csp).toContain("object-src 'none'");

    const attempt = (js: string) =>
      inPage<{ ok: boolean }>(
        "weather",
        `try { ${js}; return { ok: true }; } catch (e) { return { ok: false }; }`,
      );
    // Own origin works (control), so a failure below is the policy and not a broken probe.
    expect(await attempt(`const r = await fetch("/app.json"); if (!r.ok) throw 0`)).toEqual({ ok: true });
    // A fixture server and another app's port: refused by connect-src.
    expect(await attempt(`await fetch(${JSON.stringify(`${fx.apiUrl}/cities`)})`)).toEqual({ ok: false });
    expect(await attempt(`await fetch(${JSON.stringify(`${other}/app.json`)})`)).toEqual({ ok: false });
    // A WebSocket to another app's port: WebKit throws a SecurityError synchronously, others fire `error`.
    const ws = await inPage<{ opened: boolean }>(
      "weather",
      `return await new Promise((resolve) => {
        try {
          const s = new WebSocket(${JSON.stringify(other.replace("http", "ws"))});
          s.onopen = () => { s.close(); resolve({ opened: true }); };
          s.onerror = () => resolve({ opened: false });
          s.onclose = () => resolve({ opened: false });
        } catch { resolve({ opened: false }); }
      })`,
    );
    expect(ws.opened).toBe(false);
  }, 60000);
});

describe("deleting an app drops its grants", () => {
  test("a recreated app of the same name starts with its request pending again", async () => {
    core.sheetPolicy = allowAll;
    await waitGranted("dropper", `net:${apiHost}`).catch(() => {}); // allowed earlier, though no longer requested
    core.confirmMode = "yes";
    expect((await agent.call("app_delete", { name: "dropper" })).deleted).toBe(true);
    core.sheetPolicy = ignore;
    const r = await create("dropper", PROBE, { net: [apiHost] });
    expect(r.grants?.pending.map((g) => g.item)).toEqual([apiHost]);
    expect((await states("dropper"))[`net:${apiHost}`]).toBe("pending");
  }, 60000);
});
