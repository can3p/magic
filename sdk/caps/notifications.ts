// `notifications` for apps: typed calls over `__magic.caps`, sending exactly the wire args.
import type { CapTransport } from "../../core/contracts.ts";

const caps = (): CapTransport => {
  const c = (globalThis as { __magic?: { caps?: CapTransport } }).__magic?.caps;
  if (!c) throw new Error("notifications: the Magic runtime is not available");
  return c;
};

/** Show a native notification (granted `notifications`); clicking it opens the app. */
export const notify = async (n: { title: string; body?: string }): Promise<void> => {
  await caps().call(
    "notifications",
    "notify",
    n.body === undefined ? { title: n.title } : { title: n.title, body: n.body },
  );
};
