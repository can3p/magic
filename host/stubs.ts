// Spotlight stubs: one tiny `<Title>.app` per app that has pins.spotlight. Opening it runs `magic open <name>`,
// which starts Magic if needed and opens the app. The layout (Info.plist, an executable script) is checked on
// macOS by host-mac.yml; the logic here (what to write, rename, remove) is tested on any platform.
import {
  chmodSync,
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

export function infoPlist(title: string, id: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${esc(title)}</string>
  <key>CFBundleDisplayName</key><string>${esc(title)}</string>
  <key>CFBundleIdentifier</key><string>${esc(stubBundleId(id))}</string>
  <key>CFBundleExecutable</key><string>${EXECUTABLE}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><false/>
</dict>
</plist>
`;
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
export function syncStubs(root: string, apps: AppSummary[], tools: StubTools): StubChange[] {
  const changes: StubChange[] = [];
  const want = desiredStubs(apps);
  const have = existingStubs(root);
  for (const [id, dir] of have) {
    if (!want.has(id)) {
      rmSync(`${root}/${dir}`, { recursive: true, force: true });
      changes.push({ id, action: "removed", dir });
    }
  }
  for (const [id, { dir, app }] of want) {
    const current = have.get(id);
    mkdirSync(root, { recursive: true });
    if (current && current !== dir) {
      rmSync(`${root}/${dir}`, { recursive: true, force: true }); // a stale folder in the way (not ours)
      renameSync(`${root}/${current}`, `${root}/${dir}`);
      changes.push({ id, action: "renamed", dir, from: current });
    } else if (!current) {
      changes.push({ id, action: "created", dir });
    }
    const macos = `${root}/${dir}/Contents/MacOS`;
    mkdirSync(macos, { recursive: true });
    writeIfChanged(`${root}/${dir}/Contents/Info.plist`, infoPlist(app.title, id));
    writeIfChanged(`${macos}/${EXECUTABLE}`, stubScript(app.name, tools), 0o755);
  }
  return changes;
}

/** Removes the stub of a deleted app (by id, whatever its folder is called now). True if one was there. */
export function removeStub(root: string, id: string): boolean {
  const dir = existingStubs(root).get(id);
  if (!dir) return false;
  rmSync(`${root}/${dir}`, { recursive: true, force: true });
  return true;
}
