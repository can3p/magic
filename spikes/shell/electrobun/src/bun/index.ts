// Q1 spike: checks Electrobun against the criteria in docs/open-questions.md and records each result in
// ~/magic-spike/report-<version>.json. The workflow reads the reports and takes screenshots.
import { dlopen, FFIType } from "bun:ffi";
import { mkdirSync, writeFileSync } from "node:fs";
import { BrowserView, BrowserWindow, Tray, Updater } from "electrobun/main";

type Result = { ok: boolean; detail: string };
const results: Record<string, Result> = {};
const dir = `${process.env.HOME}/magic-spike`;
mkdirSync(dir, { recursive: true });
let version = "unknown";

function record(key: string, ok: boolean, detail: unknown) {
  results[key] = { ok, detail: typeof detail === "string" ? detail : JSON.stringify(detail) };
  writeFileSync(`${dir}/report-${version}.json`, JSON.stringify(results, null, 2));
  console.log(`spike: ${ok ? "ok  " : "FAIL"} ${key}: ${results[key]?.detail}`);
}

async function attempt(key: string, fn: () => Promise<unknown> | unknown) {
  try {
    record(key, true, (await fn()) ?? "");
  } catch (e) {
    record(key, false, String((e as Error)?.stack ?? e));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Pages post {origin, n} where n counts loads in that origin's localStorage.
const pageReports: { origin: string; n: number; tag: string }[] = [];
async function waitReport(tag: string, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = pageReports.find((p) => p.tag === tag);
    if (r) return r;
    await sleep(200);
  }
  throw new Error(`no report from page ${tag} in ${ms}ms`);
}

const PAGE = (title: string) => `<!doctype html><html><head><title>${title}</title></head>
<body style="font: 24px -apple-system; padding: 2rem"><h1>${title}</h1><p id="o"></p><script>
  const n = Number(localStorage.getItem("n") || 0) + 1;
  localStorage.setItem("n", String(n));
  document.getElementById("o").textContent = location.origin + " · load " + n;
  fetch("/report", { method: "POST", body: JSON.stringify({ origin: location.origin, n, tag: new URLSearchParams(location.search).get("tag") }) });
</script></body></html>`;

async function main() {
  const local = await Updater.getLocalInfo();
  version = local.version;
  record("version", true, { version: local.version, channel: local.channel, pid: process.pid });

  // Dynamic responses from the Bun process: per-app origins on localhost (no custom scheme API).
  const requests: string[] = [];
  const handler = async (req: Request) => {
      const url = new URL(req.url);
      requests.push(`${req.method} ${req.headers.get("host")}${url.pathname}${url.search}`);
      if (req.method === "POST" && url.pathname === "/report") {
        pageReports.push(await req.json());
        return new Response("ok");
      }
      const host = req.headers.get("host") ?? "";
      return new Response(PAGE(`served for ${host}`), { headers: { "content-type": "text/html" } });
  };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  const server2 = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  const port = server.port;
  const port2 = server2.port;
  const events: string[] = [];
  const watch = (name: string, w: BrowserWindow | BrowserView) => {
    const v = ("webview" in w ? w.webview : w) as unknown as { on: (e: string, f: (ev: unknown) => void) => void };
    for (const e of ["did-navigate", "dom-ready", "did-fail-load", "will-navigate"]) {
      try {
        v.on(e, (ev) => events.push(`${name} ${e} ${JSON.stringify((ev as { data?: unknown })?.data ?? "")}`.slice(0, 300)));
      } catch {}
    }
  };
  const open = (name: string, url: string, x: number, y: number) => {
    const w = new BrowserWindow({ title: name, url, frame: { x, y, width: 380, height: 220 } });
    watch(name, w);
    return w;
  };

  await attempt("views-scheme-window", () => {
    new BrowserWindow({ title: "views", url: "views://mainview/index.html", frame: { x: 40, y: 60, width: 420, height: 260 } });
    return "window created";
  });

  let main: BrowserWindow | undefined;
  for (const [i, [name, url]] of [
    ["localhost", `http://localhost:${port}/?tag=localhost`],
    ["loopback-ip", `http://127.0.0.1:${port}/?tag=loopback-ip`],
    ["subdomain", `http://hello.localhost:${port}/?tag=subdomain`],
  ].entries()) {
    await attempt(`origin-${name}`, async () => {
      const w = open(name ?? "", url ?? "", 40 + i * 400, 60);
      if (name === "loopback-ip") main = w;
      return await waitReport(name ?? "", 10000);
    });
  }

  await attempt("localstorage-persists-across-reload", async () => {
    main?.webview.loadURL(`http://127.0.0.1:${port}/?tag=reload`);
    const r = await waitReport("reload");
    if (r.n < 2) throw new Error(`expected n>=2 after reload, got ${r.n}`);
    return r;
  });

  await attempt("second-port-isolated", async () => {
    open("port2", `http://127.0.0.1:${port2}/?tag=port2`, 40, 320);
    const r = await waitReport("port2");
    if (r.n !== 1) throw new Error(`other port saw the first port's storage: n=${r.n}`);
    return r;
  });

  await attempt("partition-isolates-same-origin", async () => {
    const host = new BrowserWindow({ title: "partition", html: "<body></body>", frame: { x: 440, y: 320, width: 380, height: 220 } });
    const view = new BrowserView({
      windowId: host.id,
      partition: "persist:spike-p1",
      url: `http://127.0.0.1:${port}/?tag=part1`,
      frame: { x: 0, y: 0, width: 380, height: 220 },
    } as never);
    watch("partition", view);
    const r = await waitReport("part1");
    if (r.n !== 1) throw new Error(`partition shared the default store: n=${r.n}`);
    return r;
  });

  await attempt("window-frame-api", () => {
    const w = hello as unknown as Record<string, unknown>;
    const methods = ["getFrame", "setFrame", "setPosition", "setSize", "setAlwaysOnTop", "on"].filter(
      (m) => typeof w[m] === "function",
    );
    return { methods };
  });

  await attempt("tray", () => {
    const tray = new Tray({ title: `Magic ${version}` });
    tray.setMenu([
      { type: "normal", label: "Open launcher", action: "open" },
      { type: "divider" },
      { type: "normal", label: "Quit", action: "quit" },
    ]);
    if (!tray.id) throw new Error("tray id 0: native tray not created");
    return { id: tray.id };
  });

  await attempt("ffi-system-framework", () => {
    const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
      CFAbsoluteTimeGetCurrent: { args: [], returns: FFIType.f64 },
    });
    const t = cf.symbols.CFAbsoluteTimeGetCurrent();
    cf.close();
    return { CFAbsoluteTimeGetCurrent: t };
  });

  record("server-requests", true, requests);
  record("webview-events", true, events);
  record("ready", true, "screenshot now");
  await sleep(4000);

  if (version === "0.0.1") {
    await attempt("updater-check", async () => {
      const u = await Updater.checkForUpdate();
      if (!u.updateAvailable) throw new Error(`no update: ${JSON.stringify(u)}`);
      return u;
    });
    await attempt("updater-download", async () => {
      const tries: string[] = [];
      const started = Date.now();
      for (let i = 0; i < 24; i++) {
        await Updater.downloadUpdate();
        const info = Updater.updateInfo();
        tries.push(`${Math.round((Date.now() - started) / 1000)}s: ready=${info.updateReady} ${info.error}`);
        if (info.updateReady) return { tries, info };
        await sleep(5000);
      }
      throw new Error(`never ready: ${tries.join(" | ")}`);
    });
    await attempt("updater-apply", async () => {
      record("applying", true, "the app should relaunch as 0.0.2");
      await Updater.applyUpdate();
      return "applyUpdate returned";
    });
  } else {
    record("done", true, "running after update");
    await sleep(2000);
    process.exit(0);
  }
}

main().catch((e) => record("main", false, String(e?.stack ?? e)));
