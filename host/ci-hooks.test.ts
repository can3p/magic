// The CI-only report-cmd hook answers grant sheets and deletes apps without a person: only host-mac.yml
// builds may contain it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CI_FLAG_FILE, ciHooksEnabled, parseGrantCommand } from "./ci-hooks.ts";

const root = join(import.meta.dir, "..");
const appDir = join(import.meta.dir, "app");

/** The copy map of host/app/electrobun.config.ts as the build sees it, with this MAGIC_CI_HOOKS. */
function buildCopy(ciHooks: string | undefined): Record<string, string> {
  const env: Record<string, string | undefined> = { ...process.env, MAGIC_CI_HOOKS: ciHooks };
  if (ciHooks === undefined) delete env.MAGIC_CI_HOOKS;
  const r = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      "const c = (await import('./electrobun.config.ts')).default; console.log(JSON.stringify(c.build.copy))",
    ],
    { cwd: appDir, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" },
  );
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return JSON.parse(r.stdout.toString());
}

describe("the CI hook gate", () => {
  test("needs both MAGIC_HOST_REPORT and the flag file in the app's resources", () => {
    const has = (p: string) => p === `/res/${CI_FLAG_FILE}`;
    expect(ciHooksEnabled(true, "/res", has)).toBe(true);
    expect(ciHooksEnabled(false, "/res", has)).toBe(false);
    expect(ciHooksEnabled(true, "/other", has)).toBe(false);
  });

  test("a build without MAGIC_CI_HOOKS=1 (release, PR builds) has no flag file; with it, it does", () => {
    for (const v of [undefined, "", "0", "true"])
      expect(Object.values(buildCopy(v))).not.toContain(CI_FLAG_FILE);
    expect(buildCopy("1")[CI_FLAG_FILE]).toBe(CI_FLAG_FILE);
  });

  test("only host-mac.yml sets MAGIC_CI_HOOKS; the release and PR builds never do", () => {
    const wf = (f: string) => readFileSync(join(root, ".github", "workflows", f), "utf8");
    expect(wf("host-mac.yml")).toMatch(/MAGIC_CI_HOOKS: "1"/);
    for (const f of ["release.yml", "pr-build.yml"]) expect(wf(f)).not.toContain("MAGIC_CI_HOOKS");
  });

  test("every build that ships compiles the Touch ID helper before building the app", () => {
    for (const f of ["release.yml", "pr-build.yml", "host-mac.yml"]) {
      const text = readFileSync(join(root, ".github", "workflows", f), "utf8");
      const auth = text.indexOf("bun run auth");
      expect(auth).toBeGreaterThan(text.indexOf("bun run bundle"));
      expect(auth).toBeLessThan(text.indexOf("hutch electrobun build"));
    }
  });
});

describe("grant report-cmd", () => {
  test("cancel, or each row's choice by grantKey (items may contain colons)", () => {
    expect(parseGrantCommand(["weather", "cancel"])).toEqual({ app: "weather", cancel: true });
    expect(
      parseGrantCommand(["weather", "net:127.0.0.1:8766=allow", "notifications:notifications=deny"]),
    ).toEqual({
      app: "weather",
      choices: { "net:127.0.0.1:8766": "allow", "notifications:notifications": "deny" },
    });
  });

  test("anything else is refused", () => {
    for (const args of [
      [],
      ["weather"],
      ["weather", "net:x=maybe"],
      ["weather", "=allow"],
      ["weather", "allow"],
      ["weather", "nokey=allow"],
      ["weather", "cancel", "net:x=allow"],
    ])
      expect(parseGrantCommand(args)).toBeUndefined();
  });
});
