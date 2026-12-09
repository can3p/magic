import type { Frame } from "../core/contracts.ts";

/**
 * Debounces window moves and resizes per app: a burst of `update`s sends one `send(name, lastFrame)`
 * once the app's window has been quiet for `delayMs`.
 */
export class FrameTracker {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private latest = new Map<string, Frame>();

  constructor(
    private send: (name: string, frame: Frame) => void,
    private delayMs = 500,
  ) {}

  update(name: string, frame: Frame): void {
    this.latest.set(name, frame);
    const t = this.timers.get(name);
    if (t) clearTimeout(t);
    this.timers.set(
      name,
      setTimeout(() => this.flushOne(name), this.delayMs),
    );
  }

  private flushOne(name: string) {
    const t = this.timers.get(name);
    if (t) clearTimeout(t);
    this.timers.delete(name);
    const frame = this.latest.get(name);
    this.latest.delete(name);
    if (frame) this.send(name, frame);
  }

  /** Sends everything pending now (before quitting). */
  flush(): void {
    for (const name of [...this.timers.keys()]) this.flushOne(name);
  }

  /** Drops a pending frame (the window is gone and its frame is not the user's to keep). */
  cancel(name: string): void {
    const t = this.timers.get(name);
    if (t) clearTimeout(t);
    this.timers.delete(name);
    this.latest.delete(name);
  }
}
