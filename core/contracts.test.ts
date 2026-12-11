import { describe, expect, test } from "bun:test";
import {
  cspFor,
  grantKey,
  HARDEN_SCRIPT,
  HARDEN_SCRIPT_HASH,
  IMPORT_MAP,
  IMPORT_MAP_HASH,
  indexHtml,
  isAppName,
  isAppPath,
  LIB_FILES,
  paths,
  REV,
  TOOLS,
} from "./contracts.ts";

describe("contracts", () => {
  test("app names", () => {
    expect(["pomodoro", "a", "trip-planner2"].every(isAppName)).toBe(true);
    expect(["", "Pomo", "1app", "a_b", "-x", "a".repeat(41), "../x"].some(isAppName)).toBe(false);
  });

  test("app paths refuse escapes, dotfiles and reserved prefixes", () => {
    expect(["main.tsx", "src/timer.tsx", "assets/a.png"].every(isAppPath)).toBe(true);
    for (const p of [
      "",
      "/etc/passwd",
      "../x",
      "a/../../x",
      ".git/config",
      "src/.env",
      "lib/x.js",
      "__magic/ws",
      "a//b",
      "a\\b",
    ])
      expect(isAppPath(p)).toBe(false);
  });

  test("revs", () => {
    expect(
      ["abcd", "HEAD", "HEAD~2", "0123456789abcdef0123456789abcdef01234567"].every((r) => REV.test(r)),
    ).toBe(true);
    expect(["--all", "HEAD^", "main", "abc", "HEAD~1;rm"].some((r) => REV.test(r))).toBe(false);
  });

  test("paths follow the environment", () => {
    const p = paths({ HOME: "/h" }, "darwin");
    expect(p.socket).toBe("/h/Library/Application Support/Magic/core.sock");
    expect(p.appsDir).toBe("/h/Magic/apps");
    expect(paths({ HOME: "/h" }, "linux").dataDir).toBe("/h/.local/share/magic");
    expect(paths({ MAGIC_DATA_DIR: "/d", MAGIC_APPS_DIR: "/a" }).registry).toBe("/d/registry.json");
  });

  test("index.html maps every lib import, loads the runtime first and escapes the title", () => {
    const html = indexHtml({ name: "x", title: "<b>&" });
    for (const f of Object.values(LIB_FILES.imports)) expect(html).toContain(`/lib/${f}`);
    expect(html.indexOf("runtime.js")).toBeLessThan(html.indexOf('src="/main.tsx"'));
    expect(html).not.toContain("<b>&");
  });

  test("every tool requires name except app_list", () => {
    for (const [tool, t] of Object.entries(TOOLS))
      if (tool !== "app_list") expect((t.inputSchema.required as string[]).includes("name")).toBe(true);
  });

  test("the CSP lets the page reach only its own origin and WebSocket", () => {
    const csp = cspFor(41007);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self' ws://127.0.0.1:41007;");
    expect(csp).not.toMatch(/https?:|\*/);
  });

  test("the CSP allows the inline import map by its hash", () => {
    const h = new Bun.CryptoHasher("sha256").update(IMPORT_MAP).digest("base64");
    expect(IMPORT_MAP_HASH).toBe(`sha256-${h}`);
    expect(cspFor(41007)).toContain(`'${IMPORT_MAP_HASH}'`);
    expect(indexHtml({ name: "a", title: "A" })).toContain(`<script type="importmap">${IMPORT_MAP}</script>`);
  });

  test("the CSP allows the hardening script by its hash, and the page runs it first in <head>", () => {
    const h = new Bun.CryptoHasher("sha256").update(HARDEN_SCRIPT).digest("base64");
    expect(HARDEN_SCRIPT_HASH).toBe(`sha256-${h}`);
    expect(cspFor(41007)).toContain(`'${HARDEN_SCRIPT_HASH}'`);
    expect(cspFor(41007).split("; ")[1]).not.toContain("unsafe-inline");
    const html = indexHtml({ name: "a", title: "A" });
    expect(html).toContain(`<head><script>${HARDEN_SCRIPT}</script><meta charset`);
    expect(html.indexOf("<script>")).toBe(html.indexOf("<script"));
  });

  test("grant keys join driver and item", () => {
    expect(grantKey({ driver: "net", item: "api.example.com" })).toBe("net:api.example.com");
  });
});
