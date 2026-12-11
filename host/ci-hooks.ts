// The CI-only `report-cmd` hook (host-mac.yml drives the host through it). It needs both
// MAGIC_HOST_REPORT=1 and the build-time flag file `ci-hooks.flag`, which only builds made with
// MAGIC_CI_HOOKS=1 contain (host/app/electrobun.config.ts); release and PR builds never set it.
import { existsSync } from "node:fs";
import type { Choice, Choices } from "./grant-sheet.ts";

export const CI_FLAG_FILE = "ci-hooks.flag";

export function ciHooksEnabled(
  report: boolean,
  resources: string,
  exists: (path: string) => boolean = existsSync,
): boolean {
  return report && exists(`${resources}/${CI_FLAG_FILE}`);
}

/**
 * `grant <app> cancel` closes the app's sheet without Done; `grant <app> <driver:item>=<allow|deny> …`
 * clicks those rows and Done (Touch ID still runs for sensitive allows). Undefined if malformed.
 */
export type GrantCommand = { app: string; cancel: true } | { app: string; choices: Choices };

export function parseGrantCommand(args: string[]): GrantCommand | undefined {
  const [app, ...rest] = args;
  if (!app || rest.length === 0) return undefined;
  if (rest.length === 1 && rest[0] === "cancel") return { app, cancel: true };
  const choices: Choices = {};
  for (const arg of rest) {
    const at = arg.lastIndexOf("=");
    const key = arg.slice(0, at);
    const choice = arg.slice(at + 1);
    if (at <= 0 || !key.includes(":") || (choice !== "allow" && choice !== "deny")) return undefined;
    choices[key] = choice as Choice;
  }
  return { app, choices };
}

/** `revoke <app> <driver:item>` clicks Revoke on that row (never asks Touch ID). Undefined if malformed. */
export function parseRevokeCommand(
  args: string[],
): { app: string; driver: string; item: string } | undefined {
  const [app, key, ...extra] = args;
  const at = key?.indexOf(":") ?? -1;
  if (!app || !key || extra.length > 0 || at <= 0 || at === key.length - 1) return undefined;
  return { app, driver: key.slice(0, at), item: key.slice(at + 1) };
}
