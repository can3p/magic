// Tracks what app code starts (timers, intervals, animation frames, window and document listeners) so a swap
// can stop the old generation. The runtime's own timers and listeners are made before `track` patches the
// globals, or through the originals it returns.

type Target = EventTarget & {
  addEventListener: EventTarget["addEventListener"];
  removeEventListener: EventTarget["removeEventListener"];
};
type AnyWin = Window & typeof globalThis;

export type Generation = {
  /** Stop everything app code started since the last call (or since `track`). */
  clear(): void;
  /** The unpatched functions, for the runtime's own use. */
  originals: {
    setTimeout: AnyWin["setTimeout"];
    addEventListener: Target["addEventListener"];
  };
};

export function track(win: AnyWin): Generation {
  const w = win as unknown as Record<string, (...a: unknown[]) => unknown>;
  const orig = {
    setTimeout: w.setTimeout?.bind(win),
    clearTimeout: w.clearTimeout?.bind(win),
    setInterval: w.setInterval?.bind(win),
    clearInterval: w.clearInterval?.bind(win),
    requestAnimationFrame: w.requestAnimationFrame?.bind(win),
    cancelAnimationFrame: w.cancelAnimationFrame?.bind(win),
  };
  const timeouts = new Set<unknown>();
  const intervals = new Set<unknown>();
  const frames = new Set<unknown>();
  const listeners: { target: Target; type: string; fn: unknown; opts: unknown }[] = [];

  if (orig.setTimeout) {
    w.setTimeout = (fn: unknown, ...rest: unknown[]) => {
      if (typeof fn !== "function") return orig.setTimeout?.(fn, ...rest);
      const id: unknown = orig.setTimeout?.(
        (...a: unknown[]) => {
          timeouts.delete(id);
          return fn(...a);
        },
        ...rest,
      );
      timeouts.add(id);
      return id;
    };
  }
  if (orig.setInterval) {
    w.setInterval = (...a: unknown[]) => {
      const id = orig.setInterval?.(...a);
      intervals.add(id);
      return id;
    };
  }
  if (orig.requestAnimationFrame) {
    w.requestAnimationFrame = (fn: unknown) => {
      const id: unknown = orig.requestAnimationFrame?.((...a: unknown[]) => {
        frames.delete(id);
        return (fn as (...x: unknown[]) => unknown)(...a);
      });
      frames.add(id);
      return id;
    };
  }

  const origAdd = win.addEventListener.bind(win) as Target["addEventListener"];
  const patchTarget = (target: Target) => {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    const same = (a: unknown, b: unknown) =>
      (typeof a === "object" ? (a as { capture?: boolean })?.capture : a) ===
      (typeof b === "object" ? (b as { capture?: boolean })?.capture : b);
    target.addEventListener = ((
      type: string,
      fn: EventListenerOrEventListenerObject | null,
      opts?: unknown,
    ) => {
      if (fn) listeners.push({ target, type, fn, opts });
      return add(type, fn, opts as AddEventListenerOptions);
    }) as Target["addEventListener"];
    target.removeEventListener = ((
      type: string,
      fn: EventListenerOrEventListenerObject | null,
      opts?: unknown,
    ) => {
      const i = listeners.findIndex(
        (l) => l.target === target && l.type === type && l.fn === fn && same(l.opts, opts),
      );
      if (i >= 0) listeners.splice(i, 1);
      return remove(type, fn, opts as EventListenerOptions);
    }) as Target["removeEventListener"];
    return remove;
  };
  const removers = new Map<Target, Target["removeEventListener"]>();
  removers.set(win as unknown as Target, patchTarget(win as unknown as Target));
  removers.set(win.document as unknown as Target, patchTarget(win.document as unknown as Target));

  return {
    originals: { setTimeout: orig.setTimeout as AnyWin["setTimeout"], addEventListener: origAdd },
    clear() {
      for (const id of timeouts) orig.clearTimeout?.(id);
      for (const id of intervals) orig.clearInterval?.(id);
      for (const id of frames) orig.cancelAnimationFrame?.(id);
      timeouts.clear();
      intervals.clear();
      frames.clear();
      for (const l of listeners.splice(0)) {
        removers.get(l.target)?.(l.type, l.fn as EventListener, l.opts as EventListenerOptions);
      }
    },
  };
}
