// store(key, initial): a signal that survives reloads and relaunches. Its value is kept through
// globalThis.__magic.state (the runtime's per-app localStorage); without the runtime it stays in memory.

import { effect, type Signal, signal } from "@preact/signals";
import type { RuntimeGlobal } from "../core/contracts.ts";

const stores = new Map<string, Signal<unknown>>();

/** The same key always gives the same signal, so calling store() in a component is safe. */
export function store<T>(key: string, initial: T): Signal<T> {
  const cached = stores.get(key);
  if (cached) return cached as Signal<T>;
  const state = (globalThis as { __magic?: RuntimeGlobal }).__magic?.state;
  const saved = state?.get(key);
  const s = signal<T>(saved === undefined ? initial : (saved as T));
  if (state) effect(() => state.set(key, s.value));
  stores.set(key, s as Signal<unknown>);
  return s;
}
