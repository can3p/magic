// The Apps × Grants window ("Permissions…"): its model (rows from the core's AppGrants, the audit tail), what
// each button does (Allow: Touch ID first, for every item; Revoke; Forget) as host requests, and the routes
// of its page. Electrobun calls are passed in. Decisions enter the core only as `grant.set` from here.
import {
  type AppGrants,
  type AppSummary,
  type AuditEntry,
  type GrantRef,
  type GrantState,
  type GrantStatus,
  grantKey,
  type HostMethods,
} from "../core/contracts.ts";
import { type Confirm, HELPER_EXIT } from "./grant-sheet.ts";

/** Entries of an app's audit tail. */
export const AUDIT_TAIL = 100;

export type ItemAction = "allow" | "revoke" | "forget";

export type PermissionRow = {
  key: string;
  driver: GrantStatus["driver"];
  item: string;
  text: string;
  state: GrantState;
  /** "Allowed", "Denied" or "Not decided yet", plus " (Touch ID)" for an allow that Touch ID confirmed. */
  label: string;
  touchId: boolean;
  at?: string;
  /** The buttons the row offers. */
  actions: ItemAction[];
};
export type AuditRow = {
  seq: number;
  ts: number;
  method: string;
  driver: string;
  summary: string;
  outcome: AuditEntry["outcome"];
};
export type PermissionApp = {
  name: string;
  id: string;
  title: string;
  rows: PermissionRow[];
  audit: AuditRow[];
};
/** `focus` is the app to scroll to; the page scrolls again whenever `focusSeq` grows. */
export type PermissionsModel = { apps: PermissionApp[]; focus?: string; focusSeq: number; rev?: number };

export function stateLabel(s: Pick<GrantStatus, "state" | "touchId">): string {
  if (s.state === "allowed") return s.touchId ? "Allowed (Touch ID)" : "Allowed";
  if (s.state === "denied") return "Denied";
  return "Not decided yet";
}

/** Allow unless allowed; Revoke unless denied; Forget once decided. */
export function actionsFor(state: GrantState): ItemAction[] {
  if (state === "allowed") return ["revoke", "forget"];
  if (state === "denied") return ["allow", "forget"];
  return ["allow", "revoke"];
}

export function permissionRow(i: GrantStatus): PermissionRow {
  return {
    key: grantKey(i),
    driver: i.driver,
    item: i.item,
    text: i.text,
    state: i.state,
    label: stateLabel(i),
    touchId: i.state === "allowed" && !!i.touchId,
    at: i.at,
    actions: actionsFor(i.state),
  };
}

export const auditRow = (e: AuditEntry): AuditRow => ({
  seq: e.seq,
  ts: e.ts,
  method: e.method,
  driver: e.driver,
  summary: e.summary,
  outcome: e.outcome,
});

/** Rows from `grants.list` and each app's `audit.list` (by app name); apps in the core's order. */
export function permissionsModel(
  grants: AppGrants[],
  audit: Record<string, AuditEntry[]> = {},
  focus?: { app?: string; seq: number },
): PermissionsModel {
  return {
    focus: focus?.app,
    focusSeq: focus?.seq ?? 0,
    apps: grants.map((g) => ({
      name: g.name,
      id: g.id,
      title: g.title,
      rows: g.items.map(permissionRow),
      audit: (audit[g.name] ?? []).slice(0, AUDIT_TAIL).map(auditRow),
    })),
  };
}

/** What the Touch ID prompt says for an item switched to allowed in this window. */
export const allowReason = (appTitle: string, text: string): string =>
  `allow ${appTitle} to ${text.charAt(0).toLowerCase()}${text.slice(1)}`;

export type PermissionsDeps = {
  request: <M extends "grants.list" | "grant.set" | "audit.list">(
    method: M,
    params: HostMethods[M]["params"],
  ) => Promise<HostMethods[M]["result"]>;
  confirm: Confirm;
  log?(msg: string): void;
  /** Events within this many ms make one re-read (default 50). */
  debounceMs?: number;
};

export type ActionResult = { done: boolean; reason?: "touch-id" | "unknown" | "error" };

export class Permissions {
  private focused: { app?: string; seq: number } = { seq: 0 };
  constructor(private deps: PermissionsDeps) {}

  /** The window opens (or is asked to) at `app`: the page scrolls to it. */
  focus(app?: string): void {
    this.focused = { app, seq: this.focused.seq + 1 };
    this.bump();
  }

  private snapshot: PermissionsModel | undefined;
  private rev = 0;
  private waiters: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: { resolve: () => void }[] = [];

  /** The window re-reads on the core's `grants.changed` and `apps.changed`: one `grants.list` per burst. Resolves once it has. */
  changed(): Promise<void> {
    return new Promise((resolve) => {
      this.pending.push({ resolve });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.refresh(), this.deps.debounceMs ?? 50);
    });
  }

  private async refresh() {
    const done = this.pending.splice(0);
    try {
      this.snapshot = await this.load();
    } catch (e) {
      this.deps.log?.(`permissions re-read: ${e}`);
    }
    this.bump();
    for (const d of done) d.resolve();
  }

  private bump() {
    this.rev++;
    if (this.snapshot) this.snapshot = { ...this.snapshot, ...this.view() };
    for (const w of this.waiters.splice(0)) w();
  }

  private view() {
    return { focus: this.focused.app, focusSeq: this.focused.seq, rev: this.rev };
  }

  /**
   * The page's model: the last re-read (read now if none). With `since` equal to the current revision it waits
   * for the next change, up to `waitMs`.
   */
  async current(since?: number, waitMs = 25000): Promise<PermissionsModel> {
    if (since === this.rev && this.snapshot) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, waitMs);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    if (!this.snapshot) {
      this.snapshot = await this.load();
      this.rev++;
    }
    return { ...this.snapshot, ...this.view() };
  }

  /** The whole model: grants.list, then audit.list (limit 100) for each app. */
  async load(): Promise<PermissionsModel> {
    const grants = await this.deps.request("grants.list", {});
    const audit: Record<string, AuditEntry[]> = {};
    await Promise.all(
      grants.map(async (g) => {
        try {
          audit[g.name] = await this.deps.request("audit.list", { app: g.name, limit: AUDIT_TAIL });
        } catch (e) {
          this.deps.log?.(`audit.list ${g.name}: ${e}`);
        }
      }),
    );
    return permissionsModel(grants, audit, this.focused);
  }

  /**
   * Allow asks Touch ID first for every item, sensitive or not; only helper exit 0 sends `grant.set`
   * (`touchId: true`), anything else changes nothing. Revoke (`denied`) and Forget (`pending`) never ask.
   */
  async act(
    app: { name: string; title: string },
    ref: GrantRef & { text?: string },
    action: ItemAction,
  ): Promise<ActionResult> {
    const base = { app: app.name, driver: ref.driver, item: ref.item };
    try {
      if (action === "allow") {
        let code: number | null = null;
        try {
          code = await this.deps.confirm(allowReason(app.title, ref.text ?? ref.item));
        } catch {}
        if (code !== HELPER_EXIT.ok) return { done: false, reason: "touch-id" };
        await this.deps.request("grant.set", { ...base, state: "allowed", touchId: true });
      } else if (action === "revoke") await this.deps.request("grant.set", { ...base, state: "denied" });
      else if (action === "forget") await this.deps.request("grant.set", { ...base, state: "pending" });
      else return { done: false, reason: "unknown" };
      return { done: true };
    } catch (e) {
      this.deps.log?.(`grant.set ${app.name} ${ref.driver}:${ref.item}: ${e}`);
      return { done: false, reason: "error" };
    }
  }

  /** Finds the item in the current grants (the page sends only names), so the text for Touch ID is the core's. */
  async actByKey(appName: string, driver: string, item: string, action: string): Promise<ActionResult> {
    if (action !== "allow" && action !== "revoke" && action !== "forget")
      return { done: false, reason: "unknown" };
    const grants = await this.deps.request("grants.list", {});
    const g = grants.find((a) => a.name === appName);
    const it = g?.items.find((i) => i.driver === driver && i.item === item);
    if (!g || !it) return { done: false, reason: "unknown" };
    return this.act(g, it, action);
  }
}

/**
 * The page's routes, under `/<server token>`: `GET /` the page, `GET /model?since=<rev>` (waits for a change when `since` is current), `POST /act` with
 * `{ app, driver, item, action }` → `{ done, reason? }`.
 */
export async function permissionsRoute(
  p: Permissions,
  html: string,
  method: string,
  path: string,
  body: () => Promise<unknown>,
  query: URLSearchParams = new URLSearchParams(),
): Promise<Response> {
  if (method === "GET" && (path === "/" || path === ""))
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  if (method === "GET" && path === "/model") {
    try {
      return Response.json(await p.current(query.has("since") ? Number(query.get("since")) : undefined));
    } catch (e) {
      return Response.json({ error: String(e) }, { status: 502 });
    }
  }
  if (method === "POST" && path === "/act") {
    let b: { app?: unknown; driver?: unknown; item?: unknown; action?: unknown };
    try {
      b = (await body()) as typeof b;
    } catch {
      return new Response("bad request", { status: 400 });
    }
    if ([b?.app, b?.driver, b?.item, b?.action].some((v) => typeof v !== "string"))
      return new Response("bad request", { status: 400 });
    return Response.json(
      await p.actByKey(b.app as string, b.driver as string, b.item as string, b.action as string),
    );
  }
  return new Response("not found", { status: 404 });
}

/** The launcher's badge: how many items of the app wait for a decision (0: no badge). */
export const pendingCount = (a: Pick<AppSummary, "grants">): number => a.grants?.pending ?? 0;

/** The badge's text, or undefined when nothing is pending. */
export const grantBadge = (a: Pick<AppSummary, "grants">): string | undefined =>
  pendingCount(a) > 0 ? "needs permission" : undefined;

/** The launcher's POST path for a badge click: opens the window at the app. */
export const permissionsPath = (name: string): string => `/permissions/${name}`;

export type { GrantRef };
