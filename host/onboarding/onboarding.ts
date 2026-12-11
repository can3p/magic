// The onboarding window's server logic: first-launch flag, and the loopback routes the page calls.
// Side effects (open, pbcopy, the filesystem) come in through `deps` so the tests run on Linux.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { buildMcpb, claudeCodeCommand } from "../../cli/install.ts";

export const SEEN_FLAG = "onboarded";
export const CLAUDE_DESKTOP_APP = "/Applications/Claude.app";
export const CLAUDE_DESKTOP_URL = "https://claude.ai/download";

export type OnboardingDeps = {
  html: string;
  /** The app's bun binary and the bundled magic.js. */
  bun: string;
  magicJs: string;
  version: string;
  /** A fresh temp directory for the .mcpb. */
  tempDir: () => string;
  /** Runs a command, optionally with stdin; resolves to its exit code. */
  run: (cmd: string, args: string[], stdin?: string) => Promise<number>;
  claudeDesktopInstalled: () => boolean;
};

export const isFirstLaunch = (dataDir: string): boolean => !existsSync(`${dataDir}/${SEEN_FLAG}`);
export function markOnboarded(dataDir: string): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(`${dataDir}/${SEEN_FLAG}`, `${new Date().toISOString()}\n`);
}

/** Request handler for `/<token>/...`; the caller checks the token and strips it. */
export function onboardingRoutes(deps: OnboardingDeps): (method: string, path: string) => Promise<Response> {
  const command = () => claudeCodeCommand(deps.bun, deps.magicJs);
  return async (method, path) => {
    if (method === "GET" && path === "/") {
      return new Response(deps.html, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (method === "GET" && path === "/info") {
      return Response.json({ command: command(), downloadUrl: CLAUDE_DESKTOP_URL });
    }
    if (method === "POST" && path === "/connect-desktop") {
      if (!deps.claudeDesktopInstalled()) {
        return Response.json({ ok: false, notInstalled: true, downloadUrl: CLAUDE_DESKTOP_URL });
      }
      const file = `${deps.tempDir()}/Magic.mcpb`;
      writeFileSync(file, buildMcpb(deps.bun, deps.magicJs, deps.version));
      // `open` hands the .mcpb to Claude Desktop, which shows its install dialog.
      const code = await deps.run("open", [file]);
      return Response.json({ ok: code === 0, error: code === 0 ? undefined : `open exited ${code}` });
    }
    if (method === "POST" && path === "/connect-code") {
      const text = command();
      const code = await deps.run("pbcopy", [], text);
      return Response.json({ ok: code === 0, command: text });
    }
    return new Response("not found", { status: 404 });
  };
}
