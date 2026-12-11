// The capability broker: the one path from an app's page to a driver. It handles the runtime's
// `cap.call` and `cap.unsub` (docs/architecture.md, "Capabilities", the life of a call): find the driver
// and method, parse the args, ask the driver which allowed item covers the call and check that item
// against the app's allowed items (granted ∩ requested), suppress a shadow's write methods, run, answer
// and audit. The runtime is not a trust boundary, so every check is here.
import {
  type AuditEntry,
  type CapErrorCode,
  type CoreEvent,
  type CoreToRuntime,
  type DriverKey,
  type GrantItem,
  type GrantStatus,
  grantKey,
  type Json,
  type LogLevel,
} from "./contracts.ts";
import { type Driver, type DriverEnv, DriverError, type Method } from "./drivers/driver.ts";
import type { CapMessage, Sock } from "./hub.ts";

export type BrokerDeps = {
  drivers: Partial<Record<string, Driver>>;
  env: DriverEnv;
  /** The app's id, or undefined if there is no such app. */
  appId(name: string): string | undefined;
  /** Every requested item of the app with its state. */
  status(name: string): GrantStatus[];
  audit(entry: Omit<AuditEntry, "seq" | "ts">): void;
  /** Core → host events (`notify`, `open.url`). */
  emit(event: CoreEvent): void;
  /** Into the app's log buffer, so `app_logs` shows it. */
  log(name: string, level: LogLevel, text: string): void;
  send(sock: Sock, msg: CoreToRuntime): void;
};

/** A call in flight or a stream: aborted on revoke, unsub or disconnect. */
type Live = { name: string; sock: Sock; key: string; ctrl: AbortController; sub?: number };

const allowedOf = (status: GrantStatus[], driver: string): GrantItem[] =>
  status
    .filter((g) => g.driver === driver && g.state === "allowed")
    .map(({ driver, item, text, sensitive }) => ({ driver, item, text, sensitive }));

export class Broker {
  private live = new Set<Live>();
  private nextSub = 1;

  constructor(private deps: BrokerDeps) {}

  /** Handle a `cap.call` or `cap.unsub` from one of the app's connections. */
  message(name: string, sock: Sock, m: CapMessage): void {
    if (m.t === "cap.unsub") {
      for (const l of this.live)
        if (l.sub === m.sub && l.name === name && l.sock === sock) this.end(l, undefined);
      return;
    }
    if (!Number.isInteger(m.id)) return;
    this.call(name, sock, m).catch((e) => console.error(`broker: ${(e as Error).message}`));
  }

  /** The app's allowed items changed: end what is no longer allowed (revoked, or dropped from app.json). */
  refresh(name: string): void {
    const allowed = new Set(
      this.deps
        .status(name)
        .filter((g) => g.state === "allowed")
        .map(grantKey),
    );
    for (const l of this.live) if (l.name === name && !allowed.has(l.key)) this.end(l, "revoked");
  }

  /** A connection closed: abort its calls and streams. */
  disconnect(name: string, sock: Sock): void {
    for (const l of this.live) if (l.name === name && l.sock === sock) this.end(l, undefined);
  }

  /** The app is gone: abort everything it had running. */
  forget(name: string): void {
    for (const l of this.live) if (l.name === name) this.end(l, undefined);
  }

  /** Abort `l`; a stream ended by the core (not by the page) is told why with `cap.end`. */
  private end(l: Live, reason: string | undefined): void {
    if (!this.live.delete(l)) return;
    l.ctrl.abort();
    if (reason !== undefined && l.sub !== undefined) this.send(l.sock, { t: "cap.end", sub: l.sub, reason });
  }

  private send(sock: Sock, msg: CoreToRuntime): void {
    try {
      this.deps.send(sock, msg);
    } catch {}
  }

  private async call(name: string, sock: Sock, m: Extract<CapMessage, { t: "cap.call" }>): Promise<void> {
    const appId = this.deps.appId(name);
    if (appId === undefined) return;
    const fail = (code: CapErrorCode, error: string) => {
      this.send(sock, { t: "cap.result", id: m.id, ok: false, code, error });
      this.deps.log(name, "warn", error);
    };
    const driverKey = String(m.driver);
    const driver = Object.hasOwn(this.deps.drivers, driverKey) ? this.deps.drivers[driverKey] : undefined;
    if (!driver) return fail("invalid", `no capability driver "${driverKey}"`);
    const methodName = String(m.method);
    const method: Method<unknown> | undefined = Object.hasOwn(driver.methods, methodName)
      ? driver.methods[methodName]
      : undefined;
    const audit = (outcome: AuditEntry["outcome"], summary: string, item?: string, bytes?: number) =>
      this.deps.audit({
        app: name,
        appId,
        driver: driver.key as DriverKey,
        method: methodName,
        outcome,
        summary,
        ...(item !== undefined && { item }),
        ...(bytes !== undefined && { bytes }),
      });
    const failed = (e: unknown, summary: string, outcome: AuditEntry["outcome"], item?: string) => {
      const code = e instanceof DriverError ? e.code : "failed";
      const message = e instanceof Error ? e.message : String(e);
      audit(outcome, summary, item);
      fail(code, `${driverKey}.${methodName}: ${message}`);
    };
    if (!method) {
      audit("error", `${methodName}: no such method`);
      return fail("invalid", `${driverKey}: no method "${methodName}"`);
    }

    let args: unknown;
    try {
      args = method.parse(m.args);
    } catch (e) {
      return failed(
        e instanceof DriverError ? e : new DriverError("invalid", (e as Error).message),
        `${methodName}: invalid args`,
        "error",
      );
    }
    let summary: string;
    try {
      summary = method.summary(args);
    } catch {
      summary = methodName;
    }

    // The grant check: the driver names the covering item; only an allowed one counts.
    const status = this.deps.status(name);
    const liveStatus = (n: string) => this.deps.status(n);
    let allowed = allowedOf(status, driverKey);
    let covering: GrantItem | undefined;
    try {
      const c = await method.cover(args, allowed, this.deps.env);
      // cover may wait (DNS): a revoke meanwhile must count, so check against the grants as they are now.
      allowed = allowedOf(this.deps.status(name), driverKey);
      covering = c && allowed.find((a) => grantKey(a) === grantKey(c));
    } catch (e) {
      return failed(e, summary, e instanceof DriverError && e.code === "refused" ? "denied" : "error");
    }
    if (!covering) {
      audit("denied", summary);
      return fail(
        "not-granted",
        `${driverKey}: ${summary} is not granted${await this.why(status, driverKey, method, args)}`,
      );
    }
    const key = grantKey(covering);

    if (m.shadow === true && method.kind === "write") {
      audit("suppressed", summary, covering.item);
      this.send(sock, { t: "cap.result", id: m.id, ok: true, value: null });
      return;
    }

    const live: Live = { name, sock, key, ctrl: new AbortController() };
    if (method.stream) live.sub = this.nextSub++;
    this.live.add(live);
    let answered = false;
    const queued: Json[] = [];
    const push = (data: Json) => {
      if (live.sub === undefined || live.ctrl.signal.aborted) return;
      if (!answered) queued.push(data);
      else this.send(sock, { t: "cap.event", sub: live.sub, data });
    };
    // The summary again once the call is over: a driver may have added what it contacted (redirects).
    const finalSummary = () => {
      try {
        return method.summary(args);
      } catch {
        return summary;
      }
    };
    let value: Json;
    try {
      value = await method.run(args, {
        app: { name, id: appId },
        env: this.deps.env,
        item: covering,
        // Live: a hop of a long call is checked against the grants as they are when it is made.
        get allowed() {
          return allowedOf(liveStatus(name), driverKey);
        },
        emit: (event) => this.deps.emit(event),
        signal: live.ctrl.signal,
        push,
      });
    } catch (e) {
      this.live.delete(live);
      live.ctrl.abort();
      return failed(e, finalSummary(), "error", covering.item);
    }
    if (live.sub !== undefined && !this.live.has(live)) {
      // Revoked or disconnected before the first answer: the stream never starts.
      audit("denied", summary, covering.item);
      return fail("not-granted", `${driverKey}: ${summary} was revoked`);
    }
    let bytes: number | undefined;
    try {
      bytes = method.bytes?.(args, value);
    } catch {}
    audit("ok", finalSummary(), covering.item, bytes);
    answered = true;
    if (live.sub === undefined) this.live.delete(live);
    this.send(sock, {
      t: "cap.result",
      id: m.id,
      ok: true,
      value,
      ...(live.sub !== undefined && { sub: live.sub }),
    });
    if (live.sub !== undefined)
      for (const data of queued.splice(0)) this.send(sock, { t: "cap.event", sub: live.sub, data });
  }

  /** Why no allowed item covered a call, for the agent: not requested, pending or denied. */
  private async why(
    status: GrantStatus[],
    driver: string,
    method: Method<unknown>,
    args: unknown,
  ): Promise<string> {
    const requested = status.filter((g) => g.driver === driver);
    let c: GrantItem | undefined;
    try {
      c = await method.cover(args, requested, this.deps.env);
    } catch {}
    const g = c && requested.find((r) => grantKey(r) === grantKey(c));
    if (!g) return ` (not requested in app.json "capabilities")`;
    return g.state === "denied" ? " (the user denied it)" : " (not yet allowed: call grant_request)";
  }
}
