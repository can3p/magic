// Quiet runner: runs a check, prints one line on success, and on failure only the failing items
// plus the path of the full log. Usage:
//   bun tools/qrun.ts check            lint, types, tests, docs
//   bun tools/qrun.ts test [paths...]  bun test
//   bun tools/qrun.ts lint [paths...]  biome (lint + format)
// With CI=true, a failing step's whole log is printed too, since nobody pays for the context there.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type Step = {
  name: string;
  cmd: string[];
  extract: (log: string) => string[];
};

const MAX_ITEMS = 15;
const LOG_DIR = ".q";

/** Biome with `--reporter=github`: `::error title=cat,file=f,line=l,col=c::msg` → `f:l:c cat: msg`. */
export function extractBiome(log: string): string[] {
  const out: string[] = [];
  for (const line of log.split("\n")) {
    const m = line.match(/^::(?:error|warning) (.*?)::(.*)$/);
    if (!m) continue;
    const attrs = Object.fromEntries(
      (m[1] ?? "").split(",").map((kv) => {
        const i = kv.indexOf("=");
        return [kv.slice(0, i), kv.slice(i + 1)];
      }),
    );
    out.push(`${attrs.file}:${attrs.line}:${attrs.col} ${attrs.title}: ${m[2]}`);
  }
  return out;
}

/** tsc with `--pretty false`: keep the `file(l,c): error TS…` lines. */
export function extractTsc(log: string): string[] {
  return log.split("\n").filter((l) => / error TS\d+:/.test(l));
}

/** bun test: the `(fail)` lines, `error:` lines and the expected/received pairs. */
export function extractBunTest(log: string): string[] {
  return log
    .split("\n")
    .filter((l) => /^\(fail\)|^error:|^\s*(Expected|Received)\b|^# Unhandled error/.test(l))
    .map((l) => l.trimEnd());
}

/** Lines starting with `✗`, the format of our own checks (tools/docs-check.ts). */
export function extractMarked(log: string): string[] {
  return log.split("\n").filter((l) => l.startsWith("✗"));
}

/** What to print for a failed step: its items, capped, or its last lines when nothing matched. */
export function failureItems(step: Step, log: string): string[] {
  let items = step.extract(log);
  if (items.length === 0) items = log.trimEnd().split("\n").slice(-MAX_ITEMS);
  if (items.length > MAX_ITEMS) {
    const more = items.length - MAX_ITEMS;
    items = [...items.slice(0, MAX_ITEMS), `… ${more} more`];
  }
  return items;
}

export function steps(mode: string, paths: string[]): Step[] {
  const lint: Step = {
    name: "lint",
    cmd: ["bunx", "biome", "check", "--reporter=github", ...(paths.length ? paths : ["."])],
    extract: extractBiome,
  };
  const types: Step = {
    name: "types",
    cmd: ["bunx", "tsc", "--noEmit", "--pretty", "false"],
    extract: extractTsc,
  };
  const tests: Step = { name: "tests", cmd: ["bun", "test", ...paths], extract: extractBunTest };
  const docs: Step = { name: "docs", cmd: ["bun", "tools/docs-check.ts"], extract: extractMarked };
  switch (mode) {
    case "check":
      return [lint, types, tests, docs];
    case "test":
      return [tests];
    case "lint":
      return [lint];
    default:
      throw new Error(`unknown mode ${mode}: use check, test or lint`);
  }
}

async function run(step: Step): Promise<{ step: Step; ok: boolean; log: string; path: string }> {
  const proc = Bun.spawn(step.cmd, {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const log = `$ ${step.cmd.join(" ")}\n${out}${err}`;
  const path = join(LOG_DIR, `${step.name}.log`);
  await Bun.write(path, log);
  return { step, ok: code === 0, log, path };
}

async function main() {
  const [mode = "check", ...paths] = process.argv.slice(2);
  const label = `${mode}-q`;
  mkdirSync(LOG_DIR, { recursive: true });
  const started = performance.now();
  const results = await Promise.all(steps(mode, paths).map(run));
  const secs = ((performance.now() - started) / 1000).toFixed(1);
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    console.log(`${label}: ok ${results.map((r) => r.step.name).join(" ")} (${secs}s)`);
    return;
  }
  console.log(`${label}: FAIL ${failed.map((r) => r.step.name).join(" ")} (${secs}s)`);
  for (const r of failed) {
    console.log(`[${r.step.name}]`);
    for (const item of failureItems(r.step, r.log)) console.log(`  ${item}`);
    console.log(`  log: ${r.path}`);
    if (process.env.CI === "true") console.log(r.log);
  }
  process.exit(1);
}

if (import.meta.main) await main();
