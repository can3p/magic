// Global hotkeys: pins.hotkey per app. Parsing and keeping the registrations in step with the app list are
// here; the actual registration is Electrobun's GlobalShortcut (host/app/src/bun/index.ts passes it in).
import type { AppSummary } from "../core/contracts.ts";

const MODS: Record<string, string> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  shift: "Shift",
  cmd: "Cmd",
  command: "Cmd",
  meta: "Cmd",
  super: "Cmd",
};
const ORDER = ["Ctrl", "Alt", "Shift", "Cmd"];
const NAMED = new Set([
  "Space",
  "Tab",
  "Enter",
  "Return",
  "Escape",
  "Up",
  "Down",
  "Left",
  "Right",
  "Backspace",
]);

/**
 * The canonical form of a typed hotkey (`cmd+option+p` → `Ctrl+Alt+Shift+Cmd` order, `Alt+Cmd+P`), or
 * undefined if it isn't one: needs at least one modifier and exactly one key (a letter, digit, F1-F24 or a
 * named key). Empty means "no hotkey" and is handled by the caller.
 */
export function normalizeHotkey(input: string): string | undefined {
  const parts = input
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const mods = new Set<string>();
  let key: string | undefined;
  for (const p of parts) {
    const m = MODS[p.toLowerCase()];
    if (m) mods.add(m);
    else if (key) return undefined;
    else if (/^[a-z0-9]$/i.test(p)) key = p.toUpperCase();
    else if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(p)) key = p.toUpperCase();
    else {
      const named = [...NAMED].find((n) => n.toLowerCase() === p.toLowerCase());
      if (!named) return undefined;
      key = named;
    }
  }
  if (!key || mods.size === 0) return undefined;
  return [...ORDER.filter((m) => mods.has(m)), key].join("+");
}

export type ShortcutApi = {
  /** Returns false if the system refused (taken by another app). */
  register: (accelerator: string, callback: () => void) => boolean;
  unregister: (accelerator: string) => void;
};

/** Keeps one global shortcut per app with pins.hotkey; pressing it calls `open(name)`. */
export class Hotkeys {
  private bound = new Map<string, string>(); // app name → accelerator that is registered
  /** App name → why its hotkey is not active (invalid, or the system refused it). */
  failed = new Map<string, string>();

  constructor(
    private api: ShortcutApi,
    private open: (name: string) => void,
    private log: (msg: string) => void = () => {},
  ) {}

  /** The accelerators currently registered, by app name. */
  get registered(): ReadonlyMap<string, string> {
    return this.bound;
  }

  sync(apps: AppSummary[]): void {
    const want = new Map<string, string>();
    this.failed.clear();
    for (const a of apps) {
      const raw = a.pins?.hotkey;
      if (!raw) continue;
      const acc = normalizeHotkey(raw);
      if (acc) want.set(a.name, acc);
      else this.failed.set(a.name, `not a hotkey: ${raw}`);
    }
    for (const [name, acc] of [...this.bound]) {
      if (want.get(name) !== acc) {
        this.api.unregister(acc);
        this.bound.delete(name);
      }
    }
    for (const [name, acc] of want) {
      if (this.bound.get(name) === acc) continue;
      let ok = false;
      try {
        ok = this.api.register(acc, () => this.open(name));
      } catch (e) {
        this.log(`hotkey ${acc}: ${e}`);
      }
      if (ok) this.bound.set(name, acc);
      else this.failed.set(name, `${acc} is taken or not allowed`);
    }
  }

  /** Drops an app's hotkey (the app was deleted). */
  remove(name: string): void {
    const acc = this.bound.get(name);
    if (acc) this.api.unregister(acc);
    this.bound.delete(name);
    this.failed.delete(name);
  }
}
