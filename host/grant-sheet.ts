// The grant sheet: what it shows for a core `grant.request`, how the user's choices become `grant.answer`
// (Touch ID for each sensitive item allowed), one sheet per app (a newer request replaces it), and closing
// without Done (an answer with no decisions: every item stays pending). Electrobun calls are passed in.
import {
  type CoreEvent,
  type Frame,
  type GrantItem,
  type GrantRef,
  grantKey,
  type HostMethods,
} from "../core/contracts.ts";
import type { Screen } from "./placement.ts";

export type GrantRequest = Extract<CoreEvent, { event: "grant.request" }>;
export type Decision = HostMethods["grant.answer"]["params"]["decisions"][number];
export type Choice = "allow" | "deny";
/** The user's clicks, by `grantKey`. A row with no choice gets no decision (it stays pending). */
export type Choices = Record<string, Choice>;

export type SheetRow = GrantItem & { key: string };
export type SheetModel = {
  /** Random: names the sheet in its page's URL, so one sheet's page can't answer another. */
  sheet: string;
  /** The core's request id. */
  id: number;
  app: GrantRequest["app"];
  title: string;
  rows: SheetRow[];
};

export const sheetTitle = (appTitle: string): string => `${appTitle} wants to…`;

export function sheetModel(ev: GrantRequest, sheet: string = crypto.randomUUID()): SheetModel {
  return {
    sheet,
    id: ev.id,
    app: ev.app,
    title: sheetTitle(ev.app.title),
    rows: ev.items.map((i) => ({ ...i, key: grantKey(i) })),
  };
}

/** Exit codes of the Touch ID helper (`host/auth/main.swift`). */
export const HELPER_EXIT = { ok: 0, failed: 1, unavailable: 2 } as const;

/**
 * The helper's exit code → the decision for a sensitive item the user allowed. Only 0 allows; a cancelled,
 * failed or unavailable Touch ID sends no decision, so the item stays pending (it is not a deny).
 */
export function helperDecision(item: GrantRef, exitCode: number | null): Decision | undefined {
  return exitCode === HELPER_EXIT.ok
    ? { driver: item.driver, item: item.item, allow: true, touchId: true }
    : undefined;
}

/** For reports: what an exit code means. */
export function helperOutcome(exitCode: number | null): "ok" | "failed" | "unavailable" | "error" {
  if (exitCode === HELPER_EXIT.ok) return "ok";
  if (exitCode === HELPER_EXIT.failed) return "failed";
  if (exitCode === HELPER_EXIT.unavailable) return "unavailable";
  return "error";
}

/** What the Touch ID prompt says (macOS shows it after "<process> is trying to"). */
export const touchIdReason = (appTitle: string, row: Pick<GrantItem, "text">): string =>
  `allow ${appTitle} to ${row.text.charAt(0).toLowerCase()}${row.text.slice(1)}`;

/** Runs the Touch ID helper with a reason and resolves with its exit code. */
export type Confirm = (reason: string) => Promise<number | null>;

/**
 * The decisions for `choices`: deny as clicked, allow as clicked for an item that isn't sensitive, and for
 * a sensitive one an allow only if Touch ID succeeds, else nothing (it stays pending); asked one item at a
 * time. Keys not on the sheet are ignored.
 */
export async function buildDecisions(
  model: SheetModel,
  choices: Choices,
  confirm: Confirm,
): Promise<Decision[]> {
  const out: Decision[] = [];
  for (const row of model.rows) {
    const choice = choices[row.key];
    if (choice !== "allow" && choice !== "deny") continue;
    if (choice === "deny") out.push({ driver: row.driver, item: row.item, allow: false });
    else if (!row.sensitive) out.push({ driver: row.driver, item: row.item, allow: true });
    else {
      let code: number | null = null;
      try {
        code = await confirm(touchIdReason(model.app.title, row));
      } catch {}
      const d = helperDecision(row, code);
      if (d) out.push(d);
    }
  }
  return out;
}

const SHEET_WIDTH = 440;
const SHEET_BASE_HEIGHT = 130;
const SHEET_ROW_HEIGHT = 52;
const SHEET_MAX_HEIGHT = 560;
/** Below the owner's title bar. */
const SHEET_TOP = 28;

/**
 * Where the sheet opens: centered horizontally over the app's window, just below its title bar, kept on
 * the screen the window is on; centered on the first screen when the app has no window.
 */
export function sheetFrame(owner: Frame | undefined, screens: Screen[], rows: number): Frame {
  const width = SHEET_WIDTH;
  const height = Math.min(SHEET_MAX_HEIGHT, SHEET_BASE_HEIGHT + SHEET_ROW_HEIGHT * Math.max(1, rows));
  const first = screens[0] ?? { x: 0, y: 0, width: 1440, height: 900 };
  const center = owner && { x: owner.x + owner.width / 2, y: owner.y + owner.height / 2 };
  const s =
    (center &&
      screens.find(
        (r) => center.x >= r.x && center.x < r.x + r.width && center.y >= r.y && center.y < r.y + r.height,
      )) ||
    first;
  const x = owner ? owner.x + Math.round((owner.width - width) / 2) : s.x + Math.round((s.width - width) / 2);
  const y = owner ? owner.y + SHEET_TOP : s.y + Math.round((s.height - height) / 2);
  const clamp = (v: number, lo: number, size: number, span: number) =>
    Math.max(lo, Math.min(v, lo + span - size));
  return {
    x: clamp(x, s.x, Math.min(width, s.width), s.width),
    y: clamp(y, s.y, Math.min(height, s.height), s.height),
    width: Math.min(width, s.width),
    height: Math.min(height, s.height),
  };
}

export type SheetWindow = { close(): void };
export type SheetDeps = {
  /** Opens the sheet's window (its page reads the model by `model.sheet`). */
  open(model: SheetModel): SheetWindow;
  answer(params: HostMethods["grant.answer"]["params"]): Promise<unknown>;
  confirm: Confirm;
  /** After each answer is sent: `how` is `done` (Done clicked) or `closed` (closed without Done). */
  answered?(model: SheetModel, decisions: Decision[], how: "done" | "closed"): void;
  log?(msg: string): void;
};

/** The open sheets, at most one per app. */
export class GrantSheets {
  private open = new Map<string, { model: SheetModel; win: SheetWindow }>();
  /** Sheets shown so far (CI waits for this to grow). */
  shown = 0;

  constructor(private deps: SheetDeps) {}

  /** Shows a sheet for `ev`, closing (without an answer) the app's older one: the core replaced it. */
  show(ev: GrantRequest, sheet?: string): SheetModel {
    const model = sheetModel(ev, sheet);
    const old = this.open.get(ev.app.name);
    this.open.delete(ev.app.name);
    if (old) this.closeWindow(old.win);
    this.shown++;
    const win = this.deps.open(model);
    this.open.set(ev.app.name, { model, win });
    return model;
  }

  /** The open sheet with this `sheet` id, for its page. */
  model(sheet: string): SheetModel | undefined {
    for (const s of this.open.values()) if (s.model.sheet === sheet) return s.model;
    return undefined;
  }

  /** The open sheet of an app. */
  forApp(name: string): SheetModel | undefined {
    return this.open.get(name)?.model;
  }

  /** Done: Touch ID where needed, answer, close. Answers once; a sheet already gone gives undefined. */
  async done(sheet: string, choices: Choices): Promise<Decision[] | undefined> {
    const entry = this.take(sheet);
    if (!entry) return undefined;
    const decisions = await buildDecisions(entry.model, choices, this.deps.confirm);
    await this.send(entry.model, decisions, "done");
    this.closeWindow(entry.win);
    return decisions;
  }

  /** The user closed the window without Done (or CI cancelled): answer with no decisions. */
  async closed(sheet: string): Promise<boolean> {
    const entry = this.take(sheet);
    if (!entry) return false;
    await this.send(entry.model, [], "closed");
    this.closeWindow(entry.win);
    return true;
  }

  private take(sheet: string) {
    for (const [name, s] of this.open) {
      if (s.model.sheet !== sheet) continue;
      this.open.delete(name);
      return s;
    }
    return undefined;
  }

  private async send(model: SheetModel, decisions: Decision[], how: "done" | "closed") {
    try {
      await this.deps.answer({ id: model.id, decisions });
    } catch (e) {
      this.deps.log?.(`grant.answer ${model.app.name}: ${e}`);
    }
    this.deps.answered?.(model, decisions, how);
  }

  private closeWindow(win: SheetWindow) {
    try {
      win.close();
    } catch (e) {
      this.deps.log?.(`grant sheet close: ${e}`);
    }
  }
}

/**
 * The sheet page's routes, under `/<server token>/<sheet>`: `GET /` the page, `GET /model`, `POST /done`
 * with `{ choices }`. Unknown sheets (answered, replaced) are 404.
 */
export async function sheetRoute(
  sheets: GrantSheets,
  html: string,
  method: string,
  path: string,
  body: () => Promise<unknown>,
): Promise<Response> {
  const m = path.match(/^\/([0-9a-f-]{36})(\/[a-z]*)?$/);
  const model = m?.[1] ? sheets.model(m[1]) : undefined;
  if (!m?.[1] || !model) return new Response("not found", { status: 404 });
  const sub = m[2] ?? "/";
  if (method === "GET" && sub === "/")
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  if (method === "GET" && sub === "/model") return Response.json(model);
  if (method === "POST" && sub === "/done") {
    let choices: Choices = {};
    try {
      const b = (await body()) as { choices?: unknown };
      if (b && typeof b.choices === "object" && b.choices) choices = b.choices as Choices;
    } catch {
      return new Response("bad request", { status: 400 });
    }
    // Touch ID can take a while: answer the page now, the window closes once the core has the answer.
    void sheets.done(model.sheet, choices);
    return new Response("ok");
  }
  return new Response("not found", { status: 404 });
}
