// Magic's host: per-app windows, launcher, menu bar, updater. Runs on Electrobun 2; checked on macOS by
// .github/workflows/host-mac.yml. Everything testable without Electrobun is in host/*.ts.
//
// Electrobun calls used here, unproven on a Linux box: Tray.setMenu/on("tray-clicked"), BrowserWindow.on
// ("move"|"resize"|"close"), getFrame/setFrame/setPosition/focus/close, BrowserView({windowId, partition,
// url, frame, autoResize}), Screen.getAllDisplays, Updater.*, Utils.quit, Utils.showNotification,
// Utils.showMessageBox, ApplicationMenu.setApplicationMenu/on("application-menu-clicked").
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { ApplicationMenu, BrowserView, BrowserWindow, Screen, Tray, Updater, Utils } from "electrobun/main";
import {
  type AppSummary,
  ENV,
  type Frame,
  partition,
  paths,
  type Registry,
} from "../../../../core/contracts.ts";
import { CoreClient } from "../../../core-client.ts";
import { FrameTracker } from "../../../frame-tracker.ts";
import { ACTION, buildApplicationMenu, buildMenu, parseOpenAction } from "../../../menu.ts";
import onboardingHtml from "../../../onboarding/index.html" with { type: "text" };
import {
  CLAUDE_DESKTOP_APP,
  isFirstLaunch,
  markOnboarded,
  onboardingRoutes,
} from "../../../onboarding/onboarding.ts";
import {
  type Chrome,
  createFrame,
  NO_CHROME,
  placeWindow,
  type Screen as ScreenRect,
  updateChrome,
} from "../../../placement.ts";
import {
  checkFailed,
  checkStarted,
  downloadDone,
  downloadFailed,
  initialUpdate,
  notificationFor,
  noUpdate,
  restartText,
  type UpdateState,
  updateFound,
  updateView,
} from "../../../update-state.ts";
import launcherHtml from "../launcher/index.html" with { type: "text" };

const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const REPORT = process.env.MAGIC_HOST_REPORT === "1";
const P = paths();
mkdirSync(P.dataDir, { recursive: true });

const log = (msg: string) => {
  const line = `${new Date().toISOString()} ${msg}\n`;
  process.stderr.write(line);
  try {
    appendFileSync(`${P.dataDir}/host.log`, line);
  } catch {}
};

// ───────────── debug report (host-mac.yml reads it) ─────────────
const report: Record<string, unknown> = {};
let version = "unknown";
function note(key: string, value: unknown) {
  report[key] = value;
  if (!REPORT) return;
  const body = JSON.stringify(report, null, 2);
  try {
    writeFileSync(`${P.dataDir}/host-report.json`, body);
    writeFileSync(`${P.dataDir}/host-report-${version}.json`, body);
  } catch {}
}

// ───────────── resources: the core bundle and the lib dir sit beside the bun entry ─────────────
const resources = process.env.MAGIC_RESOURCES ?? `${import.meta.dir}/..`;
const coreEntry = process.env.MAGIC_CORE_ENTRY ?? `${resources}/core/main.js`;
const magicJs = process.env.MAGIC_CLI_ENTRY ?? `${resources}/cli/magic.js`;
const libDir = process.env[ENV.libDir] ?? `${resources}/lib`;

// ───────────── state ─────────────
let apps: AppSummary[] = [];
const windows = new Map<string, { win: BrowserWindow; view: BrowserView }>();
let cascade = 0;
let lastMoveEvent: unknown;
let chrome: Chrome = NO_CHROME;
let launcher: BrowserWindow | undefined;
let onboarding: BrowserWindow | undefined;
let update: UpdateState = initialUpdate("unknown");
let tray: Tray | undefined;
let quitting = false;

const tracker = new FrameTracker((name, frame) => {
  core.request("window.frame", { name, frame }).catch((e) => log(`window.frame ${name}: ${e}`));
});

const coreEnv: Record<string, string | undefined> = { ...process.env, [ENV.libDir]: libDir };
const core = new CoreClient({
  command: process.execPath,
  args: [coreEntry],
  env: coreEnv,
  log,
  onEvent: (ev) => {
    switch (ev.event) {
      case "ready":
        note("core", {
          ready: true,
          version: ev.version,
          socket: ev.socket,
          socketExists: existsSync(ev.socket),
        });
        break;
      case "window.open":
        openAppWindow(ev.app);
        break;
      case "window.close":
        windows.get(ev.name)?.win.close();
        break;
      case "apps.changed":
        setApps(ev.apps);
        break;
    }
  },
  onRestart: () => {
    log("core restarted");
    for (const { win } of windows.values()) win.close();
    refreshApps();
  },
  onFatal: (reason) => {
    log(`core is gone: ${reason}`);
    note("coreFatal", reason);
    if (!quitting)
      void Utils.showNotification({ title: "Magic", body: "Magic's core stopped. Quit and reopen Magic." });
  },
});

// ───────────── apps and windows ─────────────
function setApps(next: AppSummary[]) {
  apps = next;
  updateTray();
  note(
    "apps",
    apps.map((a) => ({ name: a.name, open: a.open, port: a.port })),
  );
}

function refreshApps() {
  core.request("apps.list", {}).then(setApps, (e) => log(`apps.list: ${e}`));
}

function screens(): ScreenRect[] {
  try {
    const rects = (Screen.getAllDisplays() as unknown as { workArea?: ScreenRect; bounds?: ScreenRect }[])
      .map((d) => d.workArea ?? d.bounds)
      .filter((r): r is ScreenRect => !!r);
    if (rects.length > 0) return rects;
  } catch (e) {
    log(`screens: ${e}`);
  }
  return [{ x: 0, y: 0, width: 1440, height: 900 }];
}

function openAppWindow(app: AppSummary) {
  const existing = windows.get(app.name);
  if (existing) {
    existing.win.focus();
    return;
  }
  const requested = placeWindow(app, screens(), cascade++);
  // getFrame and move events report the outer frame (title bar included); the constructor takes the
  // content frame. Create with the measured difference removed so the outer frame round-trips.
  const frame = createFrame(requested, chrome);
  const win = new BrowserWindow({ title: app.title, html: "<body></body>", frame });
  const view = new BrowserView({
    windowId: win.id,
    partition: partition(app.name),
    url: app.url,
    frame: { x: 0, y: 0, width: frame.width, height: frame.height },
    autoResize: true,
  } as never);
  windows.set(app.name, { win, view });
  const created = win.getFrame() as Frame;
  const info: Record<string, unknown> = {
    opened: true,
    requested,
    created: frame,
    actual: created,
    chrome,
    url: app.url,
  };
  note(`window:${app.name}`, info);
  setTimeout(() => {
    try {
      const actual = win.getFrame() as Frame;
      info.actualLater = actual;
      if (near(actual, requested) || windows.get(app.name)?.win !== win)
        return note(`window:${app.name}`, info);
      chrome = updateChrome(requested, actual, chrome);
      const fix = createFrame(requested, chrome);
      win.setFrame(fix.x, fix.y, fix.width, fix.height);
      info.correctedWith = fix;
      info.chromeAfter = chrome;
      setTimeout(() => {
        try {
          let now = win.getFrame() as Frame;
          if (!near(now, requested)) {
            // setFrame takes outer coordinates after all: undo the correction and set the outer frame.
            chrome = NO_CHROME;
            win.setFrame(requested.x, requested.y, requested.width, requested.height);
            info.fellBackToOuterSetFrame = true;
            now = win.getFrame() as Frame;
          }
          info.corrected = now;
        } catch (e) {
          info.correctError = String(e);
        }
        note(`window:${app.name}`, info);
      }, 300);
    } catch (e) {
      info.correctError = String(e);
    }
    note(`window:${app.name}`, info);
  }, 300);

  const onFrame = (e?: unknown) => {
    lastMoveEvent = (e as { data?: unknown })?.data;
    const f = win.getFrame() as Frame;
    const entry = windows.get(app.name);
    if (!entry || entry.win !== win) return;
    resizeView(view, f);
    tracker.update(app.name, { x: f.x, y: f.y, width: f.width, height: f.height });
  };
  win.on("move", onFrame);
  win.on("resize", onFrame);
  win.on("close", () => {
    if (windows.get(app.name)?.win === win) windows.delete(app.name);
    tracker.flush();
  });
}

function resizeView(view: BrowserView, f: Frame) {
  // autoResize normally does this; set it explicitly in case it does not follow window resizes.
  const v = view as unknown as { setFrame?: (x: number, y: number, w: number, h: number) => void };
  v.setFrame?.(0, 0, f.width, f.height);
}

function quitApp(name: string) {
  windows.get(name)?.win.close();
}

// ───────────── launcher: a window on a tiny loopback server (no RPC needed) ─────────────
const launcherToken = crypto.randomUUID();
const launcherServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const prefix = `/${launcherToken}`;
    if (!url.pathname.startsWith(prefix)) return new Response("not found", { status: 404 });
    const path = url.pathname.slice(prefix.length) || "/";
    if (req.method === "GET" && (path === "/" || path === "")) {
      return new Response(launcherHtml, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (req.method === "GET" && path === "/apps") {
      return Response.json(apps.map((a) => ({ ...a, open: windows.has(a.name) || a.open })));
    }
    if (req.method === "GET" && path === "/update") return Response.json(updateView(update));
    if (req.method === "POST" && path === "/update/check") {
      void checkForUpdate(true);
      return new Response("ok");
    }
    if (req.method === "POST" && path === "/update/restart") {
      void confirmRestart();
      return new Response("ok");
    }
    const m = path.match(/^\/(open|quit)\/([a-z0-9-]+)$/);
    if (req.method === "POST" && m) {
      const [, verb, name] = m;
      const app = apps.find((a) => a.name === name);
      if (verb === "open" && app) openAppWindow(app);
      if (verb === "quit" && name) quitApp(name);
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  },
});

function showLauncher() {
  if (launcher) {
    launcher.focus();
    return;
  }
  const frame = placeWindow({ window: { width: 420, height: 520 } }, screens(), 0);
  const win = new BrowserWindow({
    title: "Magic",
    url: `http://127.0.0.1:${launcherServer.port}/${launcherToken}/`,
    frame,
  });
  launcher = win;
  win.on("close", () => {
    if (launcher === win) launcher = undefined;
  });
  note("launcher", { shown: true });
}

// ───────────── onboarding: connect an agent (same loopback-and-token scheme as the launcher) ─────────────
const onboardingToken = crypto.randomUUID();
let onboardingVersion = "0.0.0-dev";
const onboardingHandler = onboardingRoutes({
  html: onboardingHtml,
  bun: process.execPath,
  magicJs,
  get version() {
    return onboardingVersion;
  },
  tempDir: () => {
    const dir = `${tmpdir()}/magic-connect-${crypto.randomUUID()}`;
    mkdirSync(dir, { recursive: true });
    return dir;
  },
  run: async (cmd, args, stdin) => {
    const proc = Bun.spawn([cmd, ...args], {
      stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    });
    return await proc.exited;
  },
  claudeDesktopInstalled: () => existsSync(CLAUDE_DESKTOP_APP),
});
const onboardingServer = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const url = new URL(req.url);
    const prefix = `/${onboardingToken}`;
    if (!url.pathname.startsWith(prefix)) return new Response("not found", { status: 404 });
    return onboardingHandler(req.method, url.pathname.slice(prefix.length) || "/");
  },
});

function showOnboarding() {
  if (onboarding) {
    onboarding.focus();
    return;
  }
  const frame = placeWindow({ window: { width: 460, height: 460 } }, screens(), 0);
  const win = new BrowserWindow({
    title: "Welcome to Magic",
    url: `http://127.0.0.1:${onboardingServer.port}/${onboardingToken}/`,
    frame,
  });
  onboarding = win;
  win.on("close", () => {
    if (onboarding === win) onboarding = undefined;
  });
  markOnboarded(P.dataDir);
  note("onboarding", { shown: true });
}

// ───────────── tray and application menu ─────────────
function updateTray() {
  tray?.setMenu(buildMenu({ apps, update }));
  ApplicationMenu.setApplicationMenu(buildApplicationMenu(update) as never);
}

function onMenuAction(action: string) {
  if (action === ACTION.launcher) return showLauncher();
  if (action === ACTION.connect) return showOnboarding();
  if (action === ACTION.update) return void checkForUpdate(true);
  if (action === ACTION.restart) return void confirmRestart();
  if (action === ACTION.about) {
    return void Utils.showMessageBox({
      type: "info",
      title: "About Magic",
      message: `Magic ${update.version}`,
      buttons: ["OK"],
    });
  }
  if (action === ACTION.quit) return void quit();
  const name = parseOpenAction(action);
  const app = apps.find((a) => a.name === name);
  if (app) openAppWindow(app);
}

// ───────────── updater ─────────────
function setUpdate(next: UpdateState) {
  update = next;
  updateTray();
  const n = notificationFor(next);
  if (n) {
    try {
      Utils.showNotification(n);
    } catch (e) {
      log(`notification: ${e}`);
    }
  }
}

async function confirmRestart() {
  if (update.phase !== "ready") return;
  const { response } = await Utils.showMessageBox({
    type: "question",
    title: `Restart to Update to ${update.available}`,
    message: `Restart to Update to ${update.available}?`,
    detail: restartText(update.available ?? ""),
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await Updater.applyUpdate();
}

async function checkForUpdate(manual = false) {
  if (update.phase === "checking" || update.phase === "downloading" || update.phase === "ready") return;
  try {
    setUpdate(checkStarted(update, manual));
    const u = await Updater.checkForUpdate();
    note("updaterCheck", { updateAvailable: u.updateAvailable, version: u.version, error: u.error });
    if (!u.updateAvailable) {
      return setUpdate(u.error ? checkFailed(update, u.error, Date.now()) : noUpdate(update, Date.now()));
    }
    setUpdate(updateFound(update, u.version));
    // The updater can report UpdatePreparationBusy while another process holds its prepare lock; retry.
    let ready = false;
    let error: string | undefined;
    for (let i = 0; i < 12 && !ready; i++) {
      await Updater.downloadUpdate();
      const info = Updater.updateInfo();
      ready = !!info.updateReady;
      error = info.error || undefined;
      note("updaterDownload", { try: i, ready, error });
      if (!ready) await Bun.sleep(5000);
    }
    if (!ready) return setUpdate(downloadFailed(update, error ?? "download did not finish", Date.now()));
    setUpdate(downloadDone(update, Date.now()));
    if (REPORT) {
      // CI applies only once the workflow has run its checks and created this file.
      while (!existsSync(`${P.dataDir}/allow-apply`)) await Bun.sleep(500);
      note("updaterApply", "applying");
      await Updater.applyUpdate();
    }
  } catch (e) {
    log(`update check: ${e}`);
    note("updaterError", String(e));
    setUpdate(checkFailed(update, String(e), Date.now()));
  }
}

// ───────────── quit ─────────────
async function quit() {
  if (quitting) return;
  quitting = true;
  tracker.flush();
  await core.shutdown();
  launcherServer.stop(true);
  onboardingServer.stop(true);
  Utils.quit();
  setTimeout(() => process.exit(0), 2000);
}

// ───────────── start ─────────────
async function main() {
  const local = await Updater.getLocalInfo();
  version = local.version;
  update = initialUpdate(version);
  onboardingVersion = local.version;
  coreEnv[ENV.version] = version;
  note("version", { version, channel: local.channel, pid: process.pid });

  tray = new Tray({ title: "Magic" });
  tray.on("tray-clicked", (e: unknown) => {
    const action = (e as { data?: { action?: string } })?.data?.action;
    if (action) onMenuAction(action);
  });
  ApplicationMenu.on("application-menu-clicked", (e: unknown) => {
    const action = (e as { data?: { action?: string } })?.data?.action;
    if (action) onMenuAction(action);
  });
  updateTray();

  const ready = await core.start();
  log(`core ready ${ready.version}`);
  const list = await core.request("apps.list", {});
  setApps(list);

  if (isFirstLaunch(P.dataDir) && !REPORT) showOnboarding();
  else if (!list.some((a) => a.open)) showLauncher();

  const startUpdater = () => {
    void checkForUpdate(false);
    setInterval(() => void checkForUpdate(false), UPDATE_EVERY_MS);
  };
  // In the CI run the updater starts only after the self-check has written its result.
  if (REPORT) void selfCheck().finally(startUpdater);
  else startUpdater();
}

const near = (a: Frame | undefined, b: Frame | undefined, tol = 2) =>
  !!a && !!b && (["x", "y", "width", "height"] as const).every((k) => Math.abs(a[k] - b[k]) <= tol);

function registryFrame(name: string): Frame | undefined {
  try {
    const reg = JSON.parse(readFileSync(P.registry, "utf8")) as Registry;
    return reg.apps[name]?.frame;
  } catch {
    return undefined;
  }
}

/**
 * With MAGIC_HOST_REPORT=1: open the first app, move its window, close it and reopen it, and record the raw
 * numbers at each step. What matters: does the window reopen where it was left?
 */
async function selfCheck() {
  const raw: Record<string, unknown> = {};
  const step = async <T>(key: string, fn: () => Promise<T> | T): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (e) {
      raw[`error:${key}`] = String(e instanceof Error ? (e.stack ?? e) : e);
      return undefined;
    }
  };
  const openState = async (name: string) => {
    const list = await core.request("apps.list", {});
    setApps(list);
    return list.find((a) => a.name === name)?.open ?? null;
  };
  /** Polls apps.list until the app's runtime is connected (open), up to 10 s. */
  const waitOpen = async (name: string) => {
    for (let i = 0; i < 20; i++) {
      if ((await step("poll", () => openState(name))) === true) return true;
      await Bun.sleep(500);
    }
    return false;
  };
  const app = apps[0];
  let after: Frame | undefined;
  let saved: Frame | undefined;
  try {
    if (!app) {
      raw.error = "no apps";
      return;
    }
    await step("open", () => openAppWindow(app));
    raw.openedBefore = await waitOpen(app.name);
    const entry = windows.get(app.name);
    if (!entry) {
      raw.error = "window did not open";
      return;
    }
    const before = entry.win.getFrame() as Frame;
    raw.before = before;
    const target = { x: before.x + 40, y: before.y + 30, width: before.width, height: before.height };
    raw.setPositionTarget = target;
    await step("move", async () => {
      entry.win.setPosition(target.x, target.y);
      await Bun.sleep(700);
      after = entry.win.getFrame() as Frame;
      raw.afterSetPosition = after;
      raw.lastMoveEvent = lastMoveEvent;
      if (!near(after, target)) {
        // setPosition and getFrame disagree: use setFrame, which takes the same frame the placement rule gives.
        entry.win.setFrame(target.x, target.y, target.width, target.height);
        await Bun.sleep(700);
        after = entry.win.getFrame() as Frame;
        raw.afterSetFrame = after;
      }
      tracker.update(app.name, after);
      await Bun.sleep(1200);
      saved = registryFrame(app.name);
      raw.registry = saved;
    });
    raw.openBeforeClose = await step("state", () => openState(app.name));
    const cycles: unknown[] = [];
    for (let n = 1; n <= 2; n++) {
      const cycle: Record<string, unknown> = { n };
      cycles.push(cycle);
      await step(`cycle${n}`, async () => {
        windows.get(app.name)?.win.close();
        await Bun.sleep(1000);
        await openState(app.name);
        const again = apps.find((a) => a.name === app.name) ?? app;
        cycle.summaryFrame = again.frame;
        openAppWindow(again);
        cycle.open = await waitOpen(app.name);
        await Bun.sleep(1500); // the creation correction runs after 300 ms; the tracker flushes after 500 ms
        const f = windows.get(app.name)?.win.getFrame() as Frame | undefined;
        const reg = registryFrame(app.name);
        cycle.reopened = f;
        cycle.registry = reg;
        cycle.matches = near(f, saved) && near(reg, saved);
      });
    }
    raw.cycles = cycles;
    raw.openAfterReopen = (cycles[1] as { open?: boolean }).open;
    raw.reopened = (cycles[1] as { reopened?: Frame }).reopened;
  } catch (e) {
    raw.error = String(e instanceof Error ? (e.stack ?? e) : e);
  } finally {
    const cycles = (raw.cycles ?? []) as { matches?: boolean }[];
    note("moved", {
      app: app?.name,
      frame: after,
      persisted: near(saved, after),
      reopenedWhereLeft: cycles.length === 2 && cycles.every((c) => c.matches === true),
      ...raw,
    });
    note("selfCheckDone", true);
  }
}

main().catch((e) => {
  log(`fatal: ${e instanceof Error ? e.stack : e}`);
  note("main", String(e));
});
