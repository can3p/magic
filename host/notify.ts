// Core `notify` events as native notifications: what they say, and what clicking one does (open the app,
// as the launcher does). Electrobun calls are passed in.
import type { AppSummary, CoreEvent } from "../core/contracts.ts";

export type NotifyEvent = Extract<CoreEvent, { event: "notify" }>;

/** What Electrobun's `Utils.showNotification` takes. */
export type NativeNotification = { title: string; body: string };

/** "<App title>: <title>" (an app's name when the list has no such app), the body as given. */
export function formatNotification(
  ev: NotifyEvent,
  apps: Pick<AppSummary, "name" | "title">[],
): NativeNotification {
  const app = apps.find((a) => a.name === ev.name);
  return { title: `${app?.title ?? ev.name}: ${ev.title}`, body: ev.body };
}

export type NotifyDeps = {
  /** Shows the notification; resolves with what Electrobun returned (recorded in the CI report). */
  show(n: NativeNotification): unknown;
  /** Opens the app's window, or focuses it. */
  open(name: string): void;
  apps(): Pick<AppSummary, "name" | "title">[];
  log?(msg: string): void;
};

/** How many recent notifications a click can still be routed for. */
const KEEP = 50;

export class Notifier {
  /** Notifications shown, newest last: a click names one by its id. */
  private recent: { id: number; name: string }[] = [];
  private next = 1;
  /** Notification calls so far (CI waits for this to grow). */
  shown = 0;
  /** What the last `show` returned or threw. */
  last: { id: number; notification: NativeNotification; returned?: unknown; error?: string } | undefined;

  constructor(private deps: NotifyDeps) {}

  /** Shows a notification for `ev`; returns its id, which a click carries back. */
  notify(ev: NotifyEvent): number {
    const id = this.next++;
    const notification = formatNotification(ev, this.deps.apps());
    this.recent.push({ id, name: ev.name });
    if (this.recent.length > KEEP) this.recent.shift();
    this.shown++;
    try {
      this.last = { id, notification, returned: this.deps.show(notification) };
    } catch (e) {
      this.last = { id, notification, error: String(e) };
      this.deps.log?.(`notification ${ev.name}: ${e}`);
    }
    return id;
  }

  /** The user clicked notification `id` (or, without an id, the newest one): open its app. */
  click(id?: number): string | undefined {
    const n = id === undefined ? this.recent.at(-1) : this.recent.find((r) => r.id === id);
    if (!n) return undefined;
    if (!this.deps.apps().some((a) => a.name === n.name)) return undefined;
    this.deps.open(n.name);
    return n.name;
  }
}
