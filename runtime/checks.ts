// The checks runner: `t` (CheckContext) over a shadow's document, and the per-check and total time limits.

import { CHECK_TIMEOUT_MS, CHECKS_TOTAL_MS, type CheckContext, type CheckResult } from "../core/contracts.ts";
import { findByName, snapshot } from "./snapshot.ts";

const WAIT_MS = 1000;
const POLL_MS = 25;

export type CheckPage = { win: Window & typeof globalThis; doc: Document };
export type CheckDeps = { sleep(ms: number): Promise<void>; now(): number };

/** `t` for one shadow page. Every call waits up to 1 s for its target. */
export function makeContext(page: CheckPage, deps: CheckDeps): CheckContext {
  const snap = () => snapshot(page.doc.body as unknown as Node);
  const waitFor = async <T>(what: string, get: () => T | null | false): Promise<T> => {
    const end = deps.now() + WAIT_MS;
    for (;;) {
      const v = get();
      if (v) return v;
      if (deps.now() >= end) throw new Error(`${what} not found`);
      await deps.sleep(POLL_MS);
    }
  };
  return {
    snapshot: snap,
    wait: (ms) => deps.sleep(ms),
    see: async (text) => {
      await waitFor(`text ${JSON.stringify(text)}`, () => snap().includes(text));
    },
    click: async (name) => {
      const el = await waitFor(`button, tab, link or checkbox ${JSON.stringify(name)}`, () =>
        findByName(page.doc.body as unknown as Node, name, [
          "button",
          "tab",
          "link",
          "checkbox",
          "radio",
          "switch",
        ]),
      );
      (el as HTMLElement).click();
    },
    type: async (label, text) => {
      const el = (await waitFor(`field ${JSON.stringify(label)}`, () =>
        findByName(page.doc.body as unknown as Node, label, ["textbox"]),
      )) as HTMLInputElement;
      el.value = text;
      el.dispatchEvent(new page.win.Event("input", { bubbles: true }));
      el.dispatchEvent(new page.win.Event("change", { bubbles: true }));
    },
  };
}

const message = (e: unknown): string => (e instanceof Error ? e.message || e.name : String(e));

/** Runs each default-exported check, CHECK_TIMEOUT_MS each and CHECKS_TOTAL_MS in all. */
export async function runChecks(
  exported: unknown,
  page: CheckPage,
  deps: CheckDeps & { setTimeout: (fn: () => void, ms: number) => unknown },
  limits = { each: CHECK_TIMEOUT_MS, total: CHECKS_TOTAL_MS },
): Promise<CheckResult[]> {
  if (typeof exported !== "object" || exported === null) {
    return [
      { name: "checks.ts", ok: false, message: "checks.ts must default-export an object of checks", ms: 0 },
    ];
  }
  const t = makeContext(page, deps);
  const start = deps.now();
  const results: CheckResult[] = [];
  for (const [name, fn] of Object.entries(exported)) {
    const began = deps.now();
    const left = Math.min(limits.each, limits.total - (began - start));
    if (typeof fn !== "function") {
      results.push({ name, ok: false, message: "not a function", ms: 0 });
      continue;
    }
    if (left <= 0) {
      results.push({
        name,
        ok: false,
        message: `skipped: checks took over ${limits.total} ms in all`,
        ms: 0,
      });
      continue;
    }
    let timer: unknown;
    try {
      await Promise.race([
        Promise.resolve().then(() => fn(t)),
        new Promise<never>((_, reject) => {
          timer = deps.setTimeout(() => reject(new Error(`timed out after ${left} ms`)), left);
        }),
      ]);
      results.push({ name, ok: true, ms: deps.now() - began });
    } catch (e) {
      results.push({ name, ok: false, message: message(e), ms: deps.now() - began });
    } finally {
      (timer as { unref?(): void } | undefined)?.unref?.();
    }
  }
  return results;
}
