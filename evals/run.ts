// The eval runner: `bun run eval [ids…] [--driver fake|claude-code|api] [--model m] [--baseline]`.
// Each eval runs in a fresh temp environment: its own core, apps, data and browser profiles.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import type { StoredDoc } from "../core/contracts.ts";
import { apiDriver } from "./drivers/api.ts";
import { claudeCodeDriver } from "./drivers/claude-code.ts";
import { fakeDriver } from "./drivers/fake.ts";
import { buildLib, connectMcp, EvalCore, makeSandbox, ROOT, removeSandbox, waitFor } from "./host.ts";
import type {
  DriverFactory,
  EvalCtx,
  EvalDef,
  EvalRecord,
  EvalWorld,
  ResultFile,
  Tokens,
  TurnRecord,
} from "./types.ts";

export const DEFAULT_MODEL = "claude-haiku-5-5";
export const DRIVERS: Record<string, DriverFactory> = {
  fake: fakeDriver,
  "claude-code": claudeCodeDriver,
  api: apiDriver,
};
export const RESULTS_DIR = join(ROOT, "evals/results");
export const BASELINE = join(ROOT, "evals/baseline.json");

/** Ids of the evals: the directories of evals/ that hold an eval.ts. */
export const evalIds = (): string[] =>
  readdirSync(join(ROOT, "evals"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, "evals", d.name, "eval.ts")))
    .map((d) => d.name)
    .sort();

export async function loadEval(id: string): Promise<EvalDef> {
  const mod = (await import(join(ROOT, "evals", id, "eval.ts"))) as { default?: EvalDef; evalDef?: EvalDef };
  const def = mod.evalDef ?? mod.default;
  if (!def) throw new Error(`evals/${id}/eval.ts exports no eval`);
  return def;
}

const zero = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });

export function totals(turns: TurnRecord[]): EvalRecord["totals"] {
  const t = zero();
  let toolCalls = 0;
  let costUsd = 0;
  let ms = 0;
  for (const r of turns) {
    toolCalls += r.toolCalls.length;
    costUsd += r.costUsd;
    ms += r.ms;
    t.input += r.tokens.input;
    t.output += r.tokens.output;
    t.cacheRead += r.tokens.cacheRead;
    t.cacheCreation += r.tokens.cacheCreation;
  }
  return { toolCalls, tokens: t, costUsd, seconds: Math.round(ms / 100) / 10 };
}

/** Runs one eval end to end in a fresh sandbox. */
export async function runEval(
  def: EvalDef,
  opts: { driver: string; model: string; libDir: string },
): Promise<EvalRecord> {
  const factory = DRIVERS[opts.driver];
  if (!factory) throw new Error(`unknown driver ${opts.driver} (${Object.keys(DRIVERS).join(", ")})`);
  const sb = makeSandbox(opts.libDir);
  const workDir = join(sb.root, "work");
  const core = new EvalCore(sb);
  let world: EvalWorld | undefined;
  const turns: TurnRecord[] = [];
  let mcp: Awaited<ReturnType<typeof connectMcp>> | undefined;
  let driver: ReturnType<DriverFactory> | undefined;
  try {
    world = await def.setup?.({ workDir });
    const vars = world?.vars ?? {};
    const prompts = def.prompts.map((p) => p.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m));
    await core.ready();
    mcp = await connectMcp(sb);
    const conn = mcp;
    const pageOf = (name: string): Promise<Page> => core.host.page(name);
    const evalOnPage = async <T>(app: string, fn: string, arg?: unknown): Promise<T> => {
      const page = await pageOf(app);
      await waitFor("__magic.data", () => page.evaluate(() => "__magic" in globalThis), 20000);
      return page.evaluate(`(async (arg) => { ${fn} })(${JSON.stringify(arg ?? null)})`) as Promise<T>;
    };
    const ctx: EvalCtx = {
      mcp: conn,
      call: async (tool, args) => {
        const r = await conn.call(tool, args);
        if (r.isError) throw new Error(`${tool} failed: ${r.text}`);
        return r.structured;
      },
      turns,
      opened: core.host.opened,
      page: pageOf,
      apps: async () => {
        const r = (await conn.call("app_list", {})).structured as { apps: { name: string }[] };
        return r.apps.map((a) => a.name);
      },
      userData: async (app, collection) => {
        const docs = await evalOnPage<StoredDoc[]>(
          app,
          "await __magic.data.ready; return __magic.data.current().docs;",
        );
        return collection === undefined ? docs : docs.filter((d) => d.collection === collection);
      },
      putDoc: async (app, collection, id, doc) => {
        await evalOnPage(
          app,
          "await __magic.data.ready; await __magic.data.write([{ op: 'put', collection: arg.collection, id: arg.id, doc: arg.doc }]);",
          { collection, id, doc },
        );
      },
      vars,
      workDir,
      sheets: core.sheets,
      grants: async (app) => (await core.request("grants.list", {})).find((a) => a.name === app),
      audit: (app) => core.request("audit.list", { app, limit: 200 }),
      pageErrors: async (app) => {
        // The final app's errors only: reload it and read what it reports from then on. Errors of earlier
        // versions, which the agent may have fixed since, don't count (checks judge the result, not steps).
        type Logs = { entries: { seq: number; level: string; text: string }[] };
        const last = (await conn.call("app_logs", { name: app, limit: 1 })).structured as Logs;
        const after = last.entries.at(-1)?.seq ?? 0;
        core.host.errors.delete(app);
        await conn.call("app_eval", { name: app, js: "setTimeout(() => location.reload(), 0); return true" });
        await new Promise((r) => setTimeout(r, 3000));
        const fresh = (await conn.call("app_logs", { name: app, after, limit: 100 })).structured as Logs;
        return [
          ...fresh.entries.filter((e) => e.level === "error").map((e) => e.text),
          ...(core.host.errors.get(app) ?? []),
        ];
      },
    };
    driver = factory({
      env: sb.env,
      repoRoot: ROOT,
      workDir,
      model: opts.model,
      mcp: conn,
      evalId: def.id,
      vars,
    });
    for (const [i, prompt] of prompts.entries()) {
      const rec = await driver.turn(prompt, i);
      turns.push(rec);
      if (rec.error) break;
      await def.afterTurn?.(ctx, i);
    }
    const failed = turns.find((t) => t.error);
    const checked = failed
      ? { ok: false, notes: [`driver failed: ${failed.error}`] }
      : await def.check(ctx).catch((e) => ({ ok: false, notes: [`check threw: ${(e as Error).message}`] }));
    return {
      id: def.id,
      title: def.title,
      driver: opts.driver,
      model: opts.model,
      ok: checked.ok,
      notes: checked.notes,
      turns,
      totals: totals(turns),
    };
  } finally {
    await driver?.close().catch(() => {});
    await world?.stop?.();
    await mcp?.close().catch(() => {});
    await core.host.closeAll().catch(() => {});
    await core.shutdown().catch(() => {});
    removeSandbox(sb);
  }
}

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** One line per eval: `pomodoro ok  calls 4  tokens 1.2k in 800 out  $0.0123  45.1s`. */
export function summaryLine(r: EvalRecord): string {
  const t = r.totals;
  const inTok = t.tokens.input + t.tokens.cacheRead + t.tokens.cacheCreation;
  return `${r.id} ${r.ok ? "ok" : "FAIL"}  calls ${t.toolCalls}  tokens ${fmt(inTok)} in ${fmt(t.tokens.output)} out  $${t.costUsd.toFixed(4)}  ${t.seconds}s`;
}

/** How a run differs from a baseline record of the same eval. */
export function changeLine(r: EvalRecord, base: EvalRecord): string {
  const sign = (n: number, d = 0) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}`;
  const a = r.totals;
  const b = base.totals;
  const tok = (x: Tokens) => x.input + x.cacheRead + x.cacheCreation + x.output;
  const status = r.ok === base.ok ? "" : r.ok ? "now ok, " : "now FAIL, ";
  return `  vs baseline: ${status}calls ${sign(a.toolCalls - b.toolCalls)}, tokens ${sign(tok(a.tokens) - tok(b.tokens))}, cost ${sign(a.costUsd - b.costUsd, 4)}, time ${sign(a.seconds - b.seconds, 1)}s`;
}

export function readBaseline(path = BASELINE): ResultFile | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ResultFile) : undefined;
}

export function writeResult(file: ResultFile, dir = RESULTS_DIR): string {
  mkdirSync(dir, { recursive: true });
  const stamp = file.time.replace(/[:.]/g, "-");
  const path = join(dir, `${stamp}-${file.driver}-${file.model}.json`);
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  return path;
}

async function main(argv: string[]): Promise<number> {
  const ids: string[] = [];
  let driver = "claude-code";
  let model = DEFAULT_MODEL;
  let baseline = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--driver") driver = argv[++i] ?? driver;
    else if (a === "--model") model = argv[++i] ?? model;
    else if (a === "--baseline") baseline = true;
    else if (a.startsWith("--")) {
      process.stderr.write(
        `unknown flag ${a}\nusage: bun run eval [ids…] [--driver fake|claude-code|api] [--model m] [--baseline]\n`,
      );
      return 2;
    } else ids.push(a);
  }
  const all = evalIds();
  const run = ids.length > 0 ? ids : all;
  const unknown = run.filter((id) => !all.includes(id));
  if (unknown.length > 0) {
    process.stderr.write(`unknown eval ${unknown.join(", ")} (have ${all.join(", ")})\n`);
    return 2;
  }
  const libDir = mkdtempSync(join(tmpdir(), "magic-eval-lib-"));
  await buildLib(libDir);
  const base = readBaseline();
  const records: EvalRecord[] = [];
  for (const id of run) {
    const rec = await runEval(await loadEval(id), { driver, model, libDir });
    records.push(rec);
    process.stdout.write(`${summaryLine(rec)}\n`);
    for (const n of rec.notes) process.stdout.write(`  ${n}\n`);
    const b = base?.records.find((x) => x.id === id);
    if (b) process.stdout.write(`${changeLine(rec, b)}\n`);
  }
  const file: ResultFile = { time: new Date().toISOString(), driver, model, records };
  process.stdout.write(`wrote ${writeResult(file)}\n`);
  if (baseline) {
    writeFileSync(BASELINE, `${JSON.stringify(file, null, 2)}\n`);
    process.stdout.write(`wrote ${BASELINE}\n`);
  }
  return records.every((r) => r.ok) ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
