// The CI-only report-cmd hook answers grant sheets and deletes apps without a person: only host-mac.yml
// builds may contain it.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CI_FLAG_FILE, ciHooksEnabled, hostPaths, PATH_ENV, parseGrantCommand } from "./ci-hooks.ts";

const root = join(import.meta.dir, "..");
const appDir = join(import.meta.dir, "app");
const wfDir = join(root, ".github", "workflows");
const workflows = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f));
const wfText = (f: string) => readFileSync(join(wfDir, f), "utf8");
type Step = { name?: string; run?: string; env?: Record<string, unknown> };
type Workflow = {
  env?: Record<string, unknown>;
  jobs: Record<string, { env?: Record<string, unknown>; steps?: Step[] }>;
};
const wfYaml = (f: string) => Bun.YAML.parse(wfText(f)) as Workflow;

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

  test("of all workflows, only host-mac.yml mentions MAGIC_CI_HOOKS (in its job env)", () => {
    expect(workflows).toContain("host-mac.yml");
    expect(workflows.filter((f) => wfText(f).includes("MAGIC_CI_HOOKS"))).toEqual(["host-mac.yml"]);
    expect(wfYaml("host-mac.yml").jobs.host?.env?.MAGIC_CI_HOOKS).toBe("1");
  });

  test("every workflow step that builds the app compiles the Touch ID helper after the bundle, before the build", () => {
    const builders = workflows.flatMap((f) =>
      Object.values(wfYaml(f).jobs).flatMap((j) =>
        (j.steps ?? []).filter((st) => st.run?.includes("hutch electrobun build")).map((st) => ({ f, st })),
      ),
    );
    expect(builders.map((b) => b.f).sort()).toEqual(["host-mac.yml", "pr-build.yml", "release.yml"]);
    for (const { st } of builders) {
      const lines = (st.run ?? "").split("\n").map((l) => l.trim());
      const at = (cmd: string) => lines.findIndex((l) => l.startsWith(cmd));
      expect(at("bun run bundle")).toBeGreaterThanOrEqual(0);
      expect(at("bun run auth")).toBeGreaterThan(at("bun run bundle"));
      const build = lines.findIndex((l) => /^(MAGIC_VERSION=\S+ )?hutch electrobun build/.test(l));
      expect(at("bun run auth")).toBeLessThan(build);
    }
  });
});

describe("hostPaths", () => {
  const env = {
    [PATH_ENV.resources]: "/evil",
    [PATH_ENV.coreEntry]: "/evil/core.js",
    [PATH_ENV.cliEntry]: "/evil/magic.js",
    [PATH_ENV.libDir]: "/evil/lib",
    [PATH_ENV.authHelper]: "/evil/yes",
  };
  const res = "/Applications/Magic.app/Contents/Resources/app";
  const own = {
    resources: res,
    coreEntry: `${res}/core/main.js`,
    cliEntry: `${res}/cli/magic.js`,
    libDir: `${res}/lib`,
    authHelper: `${res}/auth/magic-auth`,
  };

  test("without the flag in the bundle's own resources, every env override is ignored", () => {
    expect(hostPaths(res, env, () => false)).toEqual({ ciBuild: false, ...own });
    // a flag under an env-given resources dir doesn't count either
    expect(hostPaths(res, env, (p) => p.startsWith("/evil/")).ciBuild).toBe(false);
  });

  test("a CI build honours them", () => {
    const has = (p: string) => p === `${res}/${CI_FLAG_FILE}`;
    expect(hostPaths(res, env, has)).toEqual({
      ciBuild: true,
      resources: "/evil",
      coreEntry: "/evil/core.js",
      cliEntry: "/evil/magic.js",
      libDir: "/evil/lib",
      authHelper: "/evil/yes",
    });
    expect(hostPaths(res, { [PATH_ENV.resources]: "/r" }, has).authHelper).toBe("/r/auth/magic-auth");
    expect(hostPaths(res, {}, has)).toEqual({ ciBuild: true, ...own });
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
