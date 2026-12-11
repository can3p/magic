// The shape every capability driver has. The recipe that explains it is ./README.md; the broker
// (core/broker.ts) is the only caller. A driver never decides whether a call is granted: it says which
// of the allowed items covers the call, and the broker checks that item against the grant store.
import type { CapErrorCode, CoreEvent, DriverKey, GrantItem, Json, Paths } from "../contracts.ts";

/** What a driver may know about the machine when it reads a request. */
export type DriverEnv = {
  /** The user's home directory (for `~/`). */
  home: string;
  paths: Paths;
};

/** What a method's `run` gets for one call. */
export type CallContext = {
  app: { name: string; id: string };
  env: DriverEnv;
  /** The item `cover` returned, already checked by the broker. */
  item: GrantItem;
  /** Every allowed item of this driver for this app (granted ∩ requested), e.g. for redirect hops. */
  allowed: GrantItem[];
  /** Core → host events (`notify`, `open.url`). */
  emit(event: CoreEvent): void;
  /** Aborted when the item is revoked or the page disconnects. */
  signal: AbortSignal;
  /** Streaming methods only: push one `cap.event` to the page. */
  push(data: Json): void;
};

/** An expected failure: the broker answers `cap.result { ok: false, code, error }` and audits it. */
export class DriverError extends Error {
  override name = "DriverError";
  constructor(
    readonly code: CapErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type Method<A = unknown> = {
  /** `read` methods run in a shadow; `write` methods are answered `null` there, without running. */
  kind: "read" | "write";
  /** Streaming: `run` resolves with the first answer, then pushes events until `signal` aborts. */
  stream?: boolean;
  /** Validate and normalize the page's args; throw `DriverError("invalid", …)`. */
  parse(args: Json): A;
  /**
   * The allowed item that covers this call, or undefined (the broker answers `not-granted`). Throw
   * `DriverError("refused", …)` for calls no grant may cover (an app port, a never-grantable path).
   */
  cover(
    args: A,
    allowed: GrantItem[],
    env: DriverEnv,
  ): GrantItem | undefined | Promise<GrantItem | undefined>;
  run(args: A, ctx: CallContext): Promise<Json>;
  /** One line for the audit log; no secrets, no query strings. */
  summary(args: A): string;
  /** Bytes moved, for the audit log. */
  bytes?(args: A, result: Json): number | undefined;
};

export type Driver = {
  key: DriverKey;
  /**
   * The grant items `app.json`'s `capabilities[key]` asks for. Throws `DriverError("invalid", …)` on a
   * malformed request (a static `manifest` error on write) and `DriverError("refused", …)` on one that
   * can never be granted.
   */
  items(request: unknown, env: DriverEnv): GrantItem[];
  methods: Record<string, Method<unknown>>;
};

/** Helper so a driver's methods keep their argument types. */
export const method = <A>(m: Method<A>): Method<A> => m;
