// Runs the Touch ID helper (host/auth/main.swift, built into Magic.app as `auth/magic-auth` beside the core:
// Contents/Resources/app/auth/magic-auth). Electrobun has no LocalAuthentication API, hence a separate
// executable. Resolves with its exit code (HELPER_EXIT); a missing helper is `unavailable`, a helper that
// won't start or hangs past the hard limit is `failed`. Either way only 0 allows.
import { existsSync } from "node:fs";
import { HELPER_EXIT } from "./grant-sheet.ts";

/** The helper gives up after this many seconds itself (it cancels its prompt). */
export const TOUCH_ID_TIMEOUT_S = 60;

export const helperPath = (resources: string): string => `${resources}/auth/magic-auth`;

export async function runTouchId(
  helper: string,
  reason: string,
  o: { timeoutS?: number; killAfterMs?: number } = {},
): Promise<number> {
  if (!existsSync(helper)) return HELPER_EXIT.unavailable;
  const timeoutS = o.timeoutS ?? TOUCH_ID_TIMEOUT_S;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([helper, reason, String(timeoutS)], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
  } catch {
    return HELPER_EXIT.failed;
  }
  const killer = setTimeout(() => proc.kill(9), o.killAfterMs ?? (timeoutS + 10) * 1000);
  const code = await proc.exited;
  clearTimeout(killer);
  return proc.signalCode ? HELPER_EXIT.failed : code;
}
