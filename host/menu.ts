import type { AppSummary } from "../core/contracts.ts";

export type MenuItem =
  | { type: "normal"; label: string; action: string; enabled?: boolean }
  | { type: "divider" };

/** Menu actions: fixed ones, plus `open:<app>`. */
export const ACTION = {
  launcher: "launcher",
  connect: "connect-agent",
  update: "check-update",
  restart: "restart-to-update",
  quit: "quit",
} as const;
export const openAction = (name: string): string => `open:${name}`;
export const parseOpenAction = (a: string): string | undefined =>
  a.startsWith("open:") ? a.slice(5) : undefined;

export type MenuState = { apps: AppSummary[]; updateReady?: boolean; updateStatus?: string };

/** The menu bar menu: launcher, one item per app with its open state, updates, connect an agent, quit. */
export function buildMenu(state: MenuState): MenuItem[] {
  const items: MenuItem[] = [{ type: "normal", label: "Open launcher", action: ACTION.launcher }];
  if (state.apps.length > 0) {
    items.push({ type: "divider" });
    for (const a of state.apps) {
      items.push({
        type: "normal",
        label: `${a.open ? "● " : "○ "}${a.title}${a.open ? " (open)" : ""}`,
        action: openAction(a.name),
      });
    }
  }
  items.push({ type: "divider" });
  if (state.updateReady) items.push({ type: "normal", label: "Restart to update", action: ACTION.restart });
  items.push({
    type: "normal",
    label: state.updateStatus ? `Check for updates (${state.updateStatus})` : "Check for updates",
    action: ACTION.update,
  });
  items.push({ type: "divider" }, { type: "normal", label: "Connect an agent…", action: ACTION.connect });
  items.push({ type: "divider" }, { type: "normal", label: "Quit Magic", action: ACTION.quit });
  return items;
}
