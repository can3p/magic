import type { AppSummary } from "../core/contracts.ts";
import { type UpdateState, updateView } from "./update-state.ts";

export type MenuItem =
  | { type: "normal"; label: string; action: string; enabled?: boolean }
  | { type: "divider" };

/** Menu actions: fixed ones, plus `open:<app>`. */
export const ACTION = {
  launcher: "launcher",
  connect: "connect-agent",
  permissions: "permissions",
  update: "check-update",
  restart: "restart-to-update",
  quit: "quit",
  about: "about",
} as const;
export const openAction = (name: string): string => `open:${name}`;
export const deleteAction = (name: string): string => `delete:${name}`;
export const parseDeleteAction = (a: string): string | undefined =>
  a.startsWith("delete:") ? a.slice(7) : undefined;
export const parseOpenAction = (a: string): string | undefined =>
  a.startsWith("open:") ? a.slice(5) : undefined;

export type MenuState = { apps: AppSummary[]; update: UpdateState };

/** The menu bar menu: version, updates, launcher, one item per app with its open state, one Delete… per app, Permissions…, connect an agent, quit. */
export function buildMenu(state: MenuState): MenuItem[] {
  const view = updateView(state.update);
  const items: MenuItem[] = [
    { type: "normal", label: view.versionLine, action: ACTION.about, enabled: false },
  ];
  if (view.status) items.push({ type: "normal", label: view.status, action: ACTION.about, enabled: false });
  if (view.action) {
    items.push({
      type: "normal",
      label: view.action.menuLabel,
      action: view.action.id === "restart" ? ACTION.restart : ACTION.update,
    });
    if (view.explanation)
      items.push({ type: "normal", label: view.explanation, action: ACTION.about, enabled: false });
  }
  items.push({ type: "divider" }, { type: "normal", label: "Open launcher", action: ACTION.launcher });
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
  if (state.apps.length > 0) {
    items.push({ type: "divider" });
    for (const a of state.apps) {
      items.push({ type: "normal", label: `Delete ${a.title}…`, action: deleteAction(a.name) });
    }
  }
  items.push({ type: "divider" }, { type: "normal", label: "Permissions…", action: ACTION.permissions });
  items.push({ type: "normal", label: "Connect an agent…", action: ACTION.connect });
  items.push({ type: "divider" }, { type: "normal", label: "Quit Magic", action: ACTION.quit });
  return items;
}

export type AppMenuItem =
  | { type: "separator" }
  | { role: string }
  | { label: string; action: string; accelerator?: string; enabled?: boolean };
export type AppMenu = { label: string; submenu: AppMenuItem[] }[];

/** The application menu next to the Apple menu: Magic, and a standard Edit menu for text fields. */
export function buildApplicationMenu(update: UpdateState): AppMenu {
  const view = updateView(update);
  const check: AppMenuItem =
    view.action?.id === "restart"
      ? { label: view.action.menuLabel, action: ACTION.restart }
      : { label: "Check for Updates…", action: ACTION.update, enabled: view.action !== undefined };
  return [
    {
      label: "Magic",
      submenu: [
        { label: "About Magic", action: ACTION.about },
        { type: "separator" },
        check,
        { label: "Permissions…", action: ACTION.permissions },
        { label: "Connect an agent…", action: ACTION.connect },
        { label: "Open Launcher", action: ACTION.launcher },
        { type: "separator" },
        { label: "Quit Magic", action: ACTION.quit, accelerator: "q" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
  ];
}
