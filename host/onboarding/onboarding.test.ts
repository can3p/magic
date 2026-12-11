import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCodeCommand } from "../../cli/install.ts";
import { isFirstLaunch, markOnboarded, type OnboardingDeps, onboardingRoutes } from "./onboarding.ts";

const BUN = "/Users/a b/Magic.app/Contents/MacOS/bun";
const JS = "/Users/a b/Magic.app/Contents/Resources/app/cli/magic.js";

function setup(installed: boolean, exit = 0) {
  const calls: { cmd: string; args: string[]; stdin?: string }[] = [];
  const deps: OnboardingDeps = {
    html: "<h1>hi</h1>",
    bun: BUN,
    magicJs: JS,
    version: "1.0.0",
    tempDir: () => mkdtempSync(join(tmpdir(), "onb-")),
    run: async (cmd, args, stdin) => {
      calls.push({ cmd, args, stdin });
      return exit;
    },
    claudeDesktopInstalled: () => installed,
  };
  return { calls, handle: onboardingRoutes(deps) };
}

test("the first-launch flag is set once and stays", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "onb-")), "data");
  expect(isFirstLaunch(dir)).toBe(true);
  markOnboarded(dir);
  expect(isFirstLaunch(dir)).toBe(false);
});

test("Connect Claude Desktop writes a .mcpb and opens it", async () => {
  const { calls, handle } = setup(true);
  const body = await (await handle("POST", "/connect-desktop")).json();
  expect(body.ok).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.cmd).toBe("open");
  const file = calls[0]?.args[0] as string;
  expect(file.endsWith(".mcpb")).toBe(true);
  expect(existsSync(file)).toBe(true);
  expect(readFileSync(file).subarray(0, 2).toString()).toBe("PK");
});

test("without Claude Desktop nothing is opened and the download link is returned", async () => {
  const { calls, handle } = setup(false);
  const body = await (await handle("POST", "/connect-desktop")).json();
  expect(body.notInstalled).toBe(true);
  expect(body.downloadUrl).toContain("claude.ai");
  expect(calls).toHaveLength(0);
});

test("a failing open is reported", async () => {
  const body = await (await setup(true, 1).handle("POST", "/connect-desktop")).json();
  expect(body.ok).toBe(false);
});

test("Connect Claude Code copies the quoted command through pbcopy", async () => {
  const { calls, handle } = setup(true);
  const body = await (await handle("POST", "/connect-code")).json();
  expect(calls).toEqual([{ cmd: "pbcopy", args: [], stdin: claudeCodeCommand(BUN, JS) }]);
  expect(body.command).toBe(claudeCodeCommand(BUN, JS));
  expect(body.command).toContain(`'${BUN}'`);
});

test("the page and info are served, unknown paths are 404", async () => {
  const { handle } = setup(true);
  expect(await (await handle("GET", "/")).text()).toBe("<h1>hi</h1>");
  expect((await (await handle("GET", "/info")).json()).command).toContain("claude mcp add -s user magic --");
  expect((await handle("GET", "/nope")).status).toBe(404);
});
