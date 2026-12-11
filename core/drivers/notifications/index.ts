// The `notifications` driver: `notify` raises a native notification (core event `notify`, shown by the host).

import type { GrantItem, Json } from "../../contracts.ts";
import { NOTIFY_LIMITS } from "../../contracts.ts";
import { type Driver, DriverError, method } from "../driver.ts";

const ITEM: GrantItem = {
  driver: "notifications",
  item: "notifications",
  text: "Show notifications",
  sensitive: false,
};

type NotifyArgs = { title: string; body: string };

/** Per app id: timestamps (ms) of notifications in the rolling minute. */
const sent = new Map<string, number[]>();
const WINDOW_MS = 60_000;

/** Forget every app's rate history (tests). */
export const resetNotifyRate = (): void => sent.clear();

export const driver: Driver = {
  key: "notifications",
  items(request) {
    if (request !== true) throw new DriverError("invalid", "notifications: expected true");
    return [{ ...ITEM }];
  },
  methods: {
    notify: method<NotifyArgs>({
      kind: "write",
      parse(args: Json) {
        if (typeof args !== "object" || args === null || Array.isArray(args))
          throw new DriverError("invalid", "notify: expected { title, body? }");
        const { title, body } = args as { title?: Json; body?: Json };
        if (typeof title !== "string" || title.length < 1 || title.length > NOTIFY_LIMITS.title)
          throw new DriverError("invalid", `notify: title must be 1..${NOTIFY_LIMITS.title} characters`);
        if (body !== undefined && (typeof body !== "string" || body.length > NOTIFY_LIMITS.body))
          throw new DriverError(
            "invalid",
            `notify: body must be a string of at most ${NOTIFY_LIMITS.body} characters`,
          );
        return { title, body: body ?? "" };
      },
      cover: (_args, allowed) => allowed.find((g) => g.item === ITEM.item),
      async run(args, ctx) {
        const now = Date.now();
        const recent = (sent.get(ctx.app.id) ?? []).filter((t) => now - t < WINDOW_MS);
        if (recent.length >= NOTIFY_LIMITS.perMinute) {
          sent.set(ctx.app.id, recent);
          throw new DriverError("limit", `notify: at most ${NOTIFY_LIMITS.perMinute} a minute`);
        }
        recent.push(now);
        sent.set(ctx.app.id, recent);
        ctx.emit({ event: "notify", name: ctx.app.name, title: args.title, body: args.body });
        return null;
      },
      summary: (args) => `notify ${args.title}`,
    }),
  },
};
