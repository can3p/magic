// Spotlight stubs: one tiny `<Title>.app` per app that has pins.spotlight. Opening it runs `magic open <name>`,
// which starts Magic if needed and opens the app. The layout (Info.plist, an executable script) is checked on
// macOS by host-mac.yml; the logic here (what to write, rename, remove) is tested on any platform.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { shellQuote } from "../cli/install.ts";
import { type AppSummary, BUNDLE_ID } from "../core/contracts.ts";

/** Overrides the folder the stubs live in (tests, CI). Default `~/Applications/Magic Apps`. */
export const STUBS_DIR_ENV = "MAGIC_STUBS_DIR";
export const EXECUTABLE = "launch";

export const stubsDir = (env: Record<string, string | undefined> = process.env): string =>
  env[STUBS_DIR_ENV] ?? `${env.HOME ?? ""}/Applications/Magic Apps`;

/** Bundle id of an app's stub: derived from the app id, so a renamed app keeps it. */
export const stubBundleId = (id: string): string => `${BUNDLE_ID}.stub.${id}`;
const STUB_PREFIX = `${BUNDLE_ID}.stub.`;

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const PKG_INFO = "APPL????";
export const ICON_NAME = "AppIcon";

/** A complete application Info.plist: LaunchServices and Spotlight only treat a bundle as an app with these. */
export function infoPlist(title: string, id: string, version = 1, icon = false): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${esc(title)}</string>
  <key>CFBundleDisplayName</key><string>${esc(title)}</string>
  <key>CFBundleIdentifier</key><string>${esc(stubBundleId(id))}</string>
  <key>CFBundleExecutable</key><string>${EXECUTABLE}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleSignature</key><string>????</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><false/>${icon ? `\n  <key>CFBundleIconFile</key><string>${ICON_NAME}</string>` : ""}
</dict>
</plist>
`;
}

/** The CFBundleVersion in an Info.plist text (0 if none). */
export const plistVersion = (plist: string): number =>
  Number(plist.match(/<key>CFBundleVersion<\/key>\s*<string>(\d+)<\/string>/)?.[1] ?? 0);

export const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** Runs a command (argv); throws on failure. Injected so tests see the calls; the host passes one on macOS only. */
export type RunCommand = (argv: string[]) => void;
export type StubHooks = {
  run?: RunCommand;
  /** An .icns file to copy into each stub (Magic.app's own icon). */
  icon?: string;
  log?: (msg: string) => void;
};

/** Ad-hoc signs a stub and registers it with LaunchServices. Failures are logged, not thrown. */
function signAndRegister(path: string, h: StubHooks) {
  if (!h.run) return;
  for (const argv of [
    ["codesign", "--force", "--sign", "-", path],
    [LSREGISTER, "-f", path],
  ]) {
    try {
      h.run(argv);
    } catch (e) {
      h.log?.(`${argv[0]} ${path}: ${e}`);
    }
  }
}

function unregister(path: string, h: StubHooks) {
  try {
    h.run?.([LSREGISTER, "-u", path]);
  } catch (e) {
    h.log?.(`lsregister -u ${path}: ${e}`);
  }
}

/** The .icns of the Magic.app that `execPath` is inside, if there is one. */
export function findIcon(execPath: string): string | undefined {
  const i = execPath.indexOf(".app/");
  if (i === -1) return undefined;
  const dir = `${execPath.slice(0, i + 4)}/Contents/Resources`;
  try {
    const f = readdirSync(dir).find((n) => n.endsWith(".icns"));
    return f ? `${dir}/${f}` : undefined;
  } catch {
    return undefined;
  }
}

export type StubTools = {
  bun: string;
  magicJs: string;
  /** Environment the script sets (a launched .app inherits none): MAGIC_DATA_DIR and the like, when set. */
  env?: Record<string, string>;
};

/** The executable: `magic open <name>` with the Bun and cli/magic.js inside Magic.app. */
export function stubScript(name: string, t: StubTools): string {
  const exports = Object.entries(t.env ?? {})
    .map(([k, v]) => `export ${k}=${shellQuote(v)}\n`)
    .join("");
  return `#!/bin/sh\n${exports}exec ${shellQuote(t.bun)} ${shellQuote(t.magicJs)} open ${shellQuote(name)}\n`;
}

/** A folder name for a title: no path separators, colons or control characters, never empty or hidden. */
export function stubFileName(title: string, fallback: string): string {
  let s = [...title]
    .map((c) => (c.charCodeAt(0) < 32 || "/\\:".includes(c) ? " " : c))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^\.+/, "").trim().slice(0, 60).trim();
  return s || fallback;
}

/** Stub folder (without `.app`) per app id, for the apps that want one. Equal titles get the app name added. */
export function desiredStubs(apps: AppSummary[]): Map<string, { dir: string; app: AppSummary }> {
  const out = new Map<string, { dir: string; app: AppSummary }>();
  const used = new Set<string>();
  for (const app of apps.filter((a) => a.pins?.spotlight)) {
    let base = stubFileName(app.title, app.name);
    if (used.has(base.toLowerCase())) base = `${base} (${app.name})`;
    used.add(base.toLowerCase());
    out.set(app.id, { dir: `${base}.app`, app });
  }
  return out;
}

/** The stubs on disk: folder name by app id, for bundles whose id is one of ours. Anything else is left alone. */
export function existingStubs(root: string): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(root)) return found;
  for (const entry of readdirSync(root)) {
    if (!entry.endsWith(".app")) continue;
    try {
      const plist = readFileSync(`${root}/${entry}/Contents/Info.plist`, "utf8");
      const m = plist.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/);
      if (m?.[1]?.startsWith(STUB_PREFIX)) found.set(m[1].slice(STUB_PREFIX.length), entry);
    } catch {}
  }
  return found;
}

function writeIfChanged(path: string, content: string, mode?: number) {
  let same = false;
  try {
    same = readFileSync(path, "utf8") === content;
  } catch {}
  if (!same) writeFileSync(path, content);
  if (mode !== undefined) chmodSync(path, mode);
}

export type StubChange = {
  id: string;
  action: "created" | "renamed" | "removed";
  dir: string;
  from?: string;
};

/**
 * Makes the stubs match the apps: creates one per app with pins.spotlight, renames it when the title changed,
 * rewrites it when the tool paths changed, removes those whose app is unpinned or gone. Returns what it did.
 */
export function syncStubs(
  root: string,
  apps: AppSummary[],
  tools: StubTools,
  hooks: StubHooks = {},
): StubChange[] {
  const changes: StubChange[] = [];
  const want = desiredStubs(apps);
  const have = existingStubs(root);
  for (const [id, dir] of have) {
    if (!want.has(id)) {
      unregister(`${root}/${dir}`, hooks);
      rmSync(`${root}/${dir}`, { recursive: true, force: true });
      changes.push({ id, action: "removed", dir });
    }
  }
  for (const [id, { dir, app }] of want) {
    const current = have.get(id);
    mkdirSync(root, { recursive: true });
    let touched = false;
    if (current && current !== dir) {
      unregister(`${root}/${current}`, hooks);
      rmSync(`${root}/${dir}`, { recursive: true, force: true }); // a stale folder in the way (not ours)
      renameSync(`${root}/${current}`, `${root}/${dir}`);
      changes.push({ id, action: "renamed", dir, from: current });
      touched = true;
    } else if (!current) {
      changes.push({ id, action: "created", dir });
      touched = true;
    }
    const base = `${root}/${dir}`;
    const macos = `${base}/Contents/MacOS`;
    mkdirSync(macos, { recursive: true });
    const plistPath = `${base}/Contents/Info.plist`;
    const script = stubScript(app.name, tools);
    let oldPlist = "";
    let oldScript = "";
    try {
      oldPlist = readFileSync(plistPath, "utf8");
      oldScript = readFileSync(`${macos}/${EXECUTABLE}`, "utf8");
    } catch {}
    const hasIcon = !!hooks.icon && existsSync(hooks.icon);
    const version = plistVersion(oldPlist) || 1;
    let plist = infoPlist(app.title, id, version, hasIcon);
    const changed = plist !== oldPlist || script !== oldScript;
    if (changed && oldPlist) {
      plist = infoPlist(app.title, id, version + 1, hasIcon); // LaunchServices refreshes on a new version
    }
    if (changed) {
      writeFileSync(plistPath, plist);
      touched = true;
    }
    writeIfChanged(`${macos}/${EXECUTABLE}`, script, 0o755);
    writeIfChanged(`${base}/Contents/PkgInfo`, PKG_INFO);
    if (hasIcon && hooks.icon) {
      mkdirSync(`${base}/Contents/Resources`, { recursive: true });
      const dest = `${base}/Contents/Resources/${ICON_NAME}.icns`;
      if (!existsSync(dest) || !readFileSync(dest).equals(readFileSync(hooks.icon))) {
        copyFileSync(hooks.icon, dest);
        touched = true;
      }
    }
    if (touched) signAndRegister(base, hooks);
  }
  return changes;
}

/** Removes the stub of a deleted app (by id, whatever its folder is called now). True if one was there. */
export function removeStub(root: string, id: string, hooks: StubHooks = {}): boolean {
  const dir = existingStubs(root).get(id);
  if (!dir) return false;
  unregister(`${root}/${dir}`, hooks);
  rmSync(`${root}/${dir}`, { recursive: true, force: true });
  return true;
}
