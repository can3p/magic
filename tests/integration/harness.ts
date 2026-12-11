// Test harness for the integration suite: starts the real core (`bun core/main.ts`) in temp dirs, plays
// the host (one persistent browser context per app window, like the per-app partition), and gives a real
// MCP client connected through `magic mcp`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type BrowserContext, type BrowserType, chromium, type Page, webkit } from "playwright";
import type {
  AppSummary,
  CoreEvent,
  GrantItem,
  GrantRef,
  HostMethods,
  ToolInputs,
  ToolName,
  ToolResults,
} from "../../core/contracts.ts";

const ROOT = join(import.meta.dir, "../..");

export async function waitFor<T>(
  what: string,
  fn: () => T | undefined | false | Promise<T | undefined | false>,
  timeoutMs = 15000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

/** webkit when MAGIC_IT_BROWSER says so (or it launches), chromium otherwise. */
let picked: Promise<Browser> | undefined;
export const pickBrowser = (): Promise<Browser> => (picked ??= pickOnce());

async function pickOnce(): Promise<Browser> {
  const want = process.env.MAGIC_IT_BROWSER;
  if (want === "chromium") return chromiumBrowser();
  if (want === "webkit") return { name: "webkit", type: webkit, launchOptions: {} };
  try {
    const b = await webkit.launch();
    await b.close();
    return { name: "webkit", type: webkit, launchOptions: {} };
  } catch {
    return chromiumBrowser();
  }
}

export type Browser = { name: string; type: BrowserType; launchOptions: { executablePath?: string } };

/** Playwright's own chromium, or (if its build isn't installed) any chromium under PLAYWRIGHT_BROWSERS_PATH. */
function chromiumBrowser(): Browser {
  let executablePath: string | undefined;
  if (!existsSync(chromium.executablePath())) {
    const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
    const dir =
      base && existsSync(base) ? readdirSync(base).find((d) => /^chromium-\d+$/.test(d)) : undefined;
    const exe = dir && join(base ?? "", dir, "chrome-linux64", "chrome");
    if (exe && existsSync(exe)) executablePath = exe;
  }
  return { name: "chromium", type: chromium, launchOptions: executablePath ? { executablePath } : {} };
}

export type Sandbox = {
  root: string;
  appsDir: string;
  dataDir: string;
  libDir: string;
  trashDir: string;
  browsers: string;
};

export async function makeSandbox(): Promise<Sandbox> {
  const root = mkdtempSync(join(tmpdir(), "magic-it-"));
  const s = {
    root,
    appsDir: join(root, "apps"),
    dataDir: join(root, "data"),
    libDir: join(root, "lib"),
    trashDir: join(root, "trash"),
    browsers: join(root, "browsers"),
  };
  mkdirSync(s.browsers);
  const built = await Bun.$`bun ${ROOT}/sdk/build.ts ${s.libDir}`.quiet().nothrow();
  if (built.exitCode !== 0) throw new Error(`sdk build failed: ${built.stderr.toString()}`);
  return s;
}

export const removeSandbox = (s: Sandbox): void => rmSync(s.root, { recursive: true, force: true });

export const coreEnv = (s: Sandbox): Record<string, string> => ({
  ...(process.env as Record<string, string>),
  MAGIC_APPS_DIR: s.appsDir,
  MAGIC_DATA_DIR: s.dataDir,
  MAGIC_LIB_DIR: s.libDir,
  MAGIC_TRASH_DIR: s.trashDir,
});

/** Plays the host: opens a window (browser context + page) per `window.open`, closes it on `window.close`. */
export class TestHost {
  readonly opened: string[] = [];
  private windows = new Map<string, { ctx: BrowserContext; page: Page }>();
  private pending = new Set<Promise<void>>();

  constructor(
    private browser: Browser,
    private browsersDir: string,
  ) {}

  handle(ev: CoreEvent): void {
    if (ev.event === "window.open") {
      const app = ev.app;
      if (this.windows.has(app.name)) return;
      this.opened.push(app.name);
      this.track(this.openWindow(app));
    } else if (ev.event === "window.close") {
      this.track(this.closeWindow(ev.name));
    }
  }

  private track(p: Promise<void>): void {
    const q = p.catch(() => {}).then(() => void this.pending.delete(q));
    this.pending.add(q);
  }

  private async openWindow(app: AppSummary): Promise<void> {
    // Reserve the slot first so a second window.open for the same app is ignored.
    // Keyed by the app's id, like the host's partition: an app recreated under the same name starts empty.
    const ctx = await this.browser.type.launchPersistentContext(join(this.browsersDir, app.id), {
      ...this.browser.launchOptions,
      viewport: { width: app.window.width, height: app.window.height },
    });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    this.windows.set(app.name, { ctx, page });
    await page.goto(app.url).catch(() => {});
  }

  private async closeWindow(name: string): Promise<void> {
    const w = this.windows.get(name);
    if (!w) return;
    this.windows.delete(name);
    await w.ctx.close().catch(() => {});
  }

  /** The user closes the window. */
  close(name: string): Promise<void> {
    return this.closeWindow(name);
  }

  isOpen = (name: string): boolean => this.windows.has(name);

  async page(name: string): Promise<Page> {
    const w = await waitFor(`a window for ${name}`, () => this.windows.get(name));
    return w.page;
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.pending);
    await Promise.all([...this.windows.keys()].map((n) => this.closeWindow(n)));
  }
}

/** How the host answers a `confirm` event: the user says yes or no, or never answers (the core times out). */
export type ConfirmMode = "yes" | "no" | "never";

export type SheetDecision = GrantRef & { allow: boolean; touchId?: boolean };
type GrantRequestEvent = Extract<CoreEvent, { event: "grant.request" }>;

/** How the test host answers a grant sheet: decide per item, or return undefined to leave the sheet unanswered. */
export type SheetPolicy = (items: GrantItem[], ev: GrantRequestEvent) => SheetDecision[] | undefined;
/** The user allows every item (confirming sensitive ones with Touch ID). */
export const allowAll: SheetPolicy = (items) =>
  items.map((i) => ({ driver: i.driver, item: i.item, allow: true, touchId: i.sensitive }));
/** The user denies every item. */
export const denyAll: SheetPolicy = (items) =>
  items.map((i) => ({ driver: i.driver, item: i.item, allow: false }));
/** The user never answers. */
export const ignore: SheetPolicy = () => undefined;

/** A running core process, with the host protocol on its stdin/stdout. */
export class Core {
  /** Per test: how `confirm` events are answered. */
  confirmMode: ConfirmMode = "yes";
  /** Per test: how grant sheets are answered (nobody answers by default). */
  sheetPolicy: SheetPolicy = ignore;
  /** Every `grant.request` the core sent, in order. */
  readonly sheets: GrantRequestEvent[] = [];
  private waiting = new Map<number, (r: { result?: unknown; error?: { message: string } }) => void>();
  /** Every `confirm` the core asked, in order. */
  readonly confirms: Extract<CoreEvent, { event: "confirm" }>[] = [];
  private nextId = 1;
  private proc: ReturnType<typeof Bun.spawn>;
  readonly events: CoreEvent[] = [];
  private exited: Promise<number>;

  constructor(
    s: Sandbox,
    readonly host: TestHost,
  ) {
    this.proc = Bun.spawn(["bun", join(ROOT, "core/main.ts")], {
      env: coreEnv(s),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    this.exited = this.proc.exited;
    void this.pump(this.proc.stdout as ReadableStream<Uint8Array>);
  }

  private async pump(out: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of out) {
      buf += dec.decode(chunk, { stream: true });
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as
          | CoreEvent
          | { id: number; result?: unknown; error?: { message: string } };
        if (!("event" in msg)) {
          this.waiting.get(msg.id)?.(msg);
          this.waiting.delete(msg.id);
        } else {
          this.events.push(msg);
          this.host.handle(msg);
          if (msg.event === "grant.request") {
            this.sheets.push(msg);
            const decisions = this.sheetPolicy(msg.items, msg);
            if (decisions) this.send("grant.answer", { id: msg.id, decisions });
          }
          if (msg.event === "confirm") {
            this.confirms.push(msg);
            if (this.confirmMode !== "never") {
              this.send("confirm.answer", { id: msg.id, ok: this.confirmMode === "yes" });
            }
          }
        }
      }
    }
  }

  /** Send a host request; the response is not awaited. */
  private send(method: string, params: object): void {
    const stdin = this.proc.stdin as { write(s: string): void };
    stdin.write(`${JSON.stringify({ id: ++this.nextId, method, params })}\n`);
  }

  /** A host request whose response is awaited (`grants.list`, `grant.set`, `audit.list`, `grant.answer`). */
  request<M extends keyof HostMethods>(
    method: M,
    params: HostMethods[M]["params"],
  ): Promise<HostMethods[M]["result"]> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (r) =>
        r.error ? reject(new Error(r.error.message)) : resolve(r.result as never),
      );
      (this.proc.stdin as { write(s: string): void }).write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  /** The `app.deleted` events seen so far. */
  deleted = (): Extract<CoreEvent, { event: "app.deleted" }>[] =>
    this.events.filter((e): e is Extract<CoreEvent, { event: "app.deleted" }> => e.event === "app.deleted");

  ready = (): Promise<CoreEvent> =>
    waitFor("core ready", () => this.events.find((e) => e.event === "ready"), 20000);

  /** Ask the core to shut down (as the host does on quit) and wait for it to exit. */
  async shutdown(): Promise<void> {
    const stdin = this.proc.stdin as { write(s: string): void; end(): void };
    stdin.write(`${JSON.stringify({ id: 1, method: "shutdown", params: {} })}\n`);
    await Promise.race([this.exited, Bun.sleep(10000).then(() => this.proc.kill())]);
    await this.exited;
  }

  kill(): void {
    this.proc.kill();
  }
}

/** A real MCP client talking to the core through `bun cli/magic.ts mcp`. */
export class Agent {
  private constructor(private client: Client) {}

  static async connect(s: Sandbox): Promise<Agent> {
    const client = new Client({ name: "integration", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: "bun",
        args: [join(ROOT, "cli/magic.ts"), "mcp"],
        env: coreEnv(s),
        stderr: "ignore",
      }),
    );
    return new Agent(client);
  }

  /** Calls a tool and returns its structured result; throws on a tool error. */
  async call<K extends ToolName>(tool: K, args: ToolInputs[K]): Promise<ToolResults[K]> {
    const r = await this.raw(tool, args);
    if (r.isError) throw new Error(`${tool} failed: ${r.text}`);
    return r.structured as ToolResults[K];
  }

  async raw(tool: ToolName, args: object): Promise<{ isError: boolean; text: string; structured: unknown }> {
    const r = (await this.client.callTool({ name: tool, arguments: args as Record<string, unknown> })) as {
      isError?: boolean;
      content: { type: string; text?: string }[];
      structuredContent?: unknown;
    };
    return {
      isError: r.isError === true,
      text: r.content.map((c) => c.text ?? "").join("\n"),
      structured: r.structuredContent,
    };
  }

  close = (): Promise<void> => this.client.close();
}
