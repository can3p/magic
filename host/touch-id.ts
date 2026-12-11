// Runs the Touch ID helper (host/auth/main.swift, built into Magic.app as `auth/magic-auth` beside the core:
// Contents/Resources/app/auth/magic-auth). Electrobun has no LocalAuthentication API, hence a separate
// executable. Resolves with its verdict (HELPER_EXIT): the `magic-auth: <code>` line it prints before exiting,
// or its exit code. A missing helper is `unavailable`; one that won't start, is killed, or outlives the hard
// limit is `failed` (killed, and never waited on: a process stuck in LocalAuthentication may not be reaped).
// Only 0 allows.
import { existsSync } from "node:fs";
import { HELPER_EXIT } from "./grant-sheet.ts";

/** The helper gives up after this many seconds itself (it cancels its prompt). */
export const TOUCH_ID_TIMEOUT_S = 60;

export const helperPath = (resources: string): string => `${resources}/auth/magic-auth`;

/** The verdict line in the helper's stdout, if it has printed one. */
export function parseVerdict(out: string): number | undefined {
  const m = out.match(/^magic-auth: (\d+)$/m);
  return m ? Number(m[1]) : undefined;
}

export async function runTouchId(
  helper: string,
  reason: string,
  o: { timeoutS?: number; killAfterMs?: number } = {},
): Promise<number> {
  if (!existsSync(helper)) return HELPER_EXIT.unavailable;
  const timeoutS = o.timeoutS ?? TOUCH_ID_TIMEOUT_S;
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    proc = Bun.spawn([helper, reason, String(timeoutS)], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
  } catch {
    return HELPER_EXIT.failed;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ deadline: true }>((resolve) => {
    timer = setTimeout(() => resolve({ deadline: true }), o.killAfterMs ?? (timeoutS + 10) * 1000);
  });
  const verdict = (async () => {
    let out = "";
    const dec = new TextDecoder();
    for await (const chunk of proc.stdout) {
      out += dec.decode(chunk, { stream: true });
      const v = parseVerdict(out);
      if (v !== undefined) return { verdict: v };
    }
    return new Promise<never>(() => {}); // no verdict: the exit code or the deadline decides
  })().catch(() => new Promise<never>(() => {}));
  const exited = proc.exited.then((code) => ({ code }));
  const r = await Promise.race([verdict, exited, deadline]);
  clearTimeout(timer);
  if ("verdict" in r) {
    if (proc.exitCode === null) setTimeout(() => proc.exitCode === null && proc.kill(9), 2000);
    return r.verdict;
  }
  if ("code" in r) return proc.signalCode ? HELPER_EXIT.failed : r.code;
  proc.kill(9);
  return HELPER_EXIT.failed;
}
