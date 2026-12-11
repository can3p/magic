// The eval's own small host: a core in a temp dir, a browser page per app window (the host's job),
// and an MCP connection through `magic mcp`. Nothing here is shared with tests/integration.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type BrowserContext, type BrowserType, chromium, type Page, webkit } from "playwright";
import type { AppSummary, CoreEvent, GrantItem, HostMethods } from "../core/contracts.ts";
import type { McpConn } from "./types.ts";

export const ROOT = join(import.meta.dir, "..");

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
    await Bun.sleep(50);
  }
}

/** Builds the SDK lib dir once; every eval's core serves from it. */
export async function buildLib(dir: string): Promise<void> {
  const built = await Bun.$`bun ${ROOT}/sdk/build.ts ${dir}`.quiet().nothrow();
  if (built.exitCode !== 0) throw new Error(`sdk build failed: ${built.stderr.toString()}`);
}

/** Playwright's Chromium, or any chromium under PLAYWRIGHT_BROWSERS_PATH when its own build is missing. */
function chromiumPath(): string | undefined {
  if (existsSync(chromium.executablePath())) return undefined;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const dir = base && existsSync(base) ? readdirSync(base).find((d) => /^chromium-\d+$/.test(d)) : undefined;
  const exe = dir && join(base ?? "", dir, "chrome-linux64", "chrome");
  return exe && existsSync(exe) ? exe : undefined;
}

/** WebKit (the engine of the Mac app's windows, and the one CI installs) when it launches, else Chromium. */
let picked: Promise<{ type: BrowserType; executablePath: string | undefined }> | undefined;
const pickBrowser = () =>
  (picked ??= webkit
    .launch()
    .then(async (b) => {
      await b.close();
      return { type: webkit, executablePath: undefined };
    })
    .catch(() => ({ type: chromium, executablePath: chromiumPath() })));

export type Sandbox = {
  root: string;
  env: Record<string, string>;
  browsers: string;
};

export function makeSandbox(libDir: string): Sandbox {
  const root = mkdtempSync(join(tmpdir(), "magic-eval-"));
  const browsers = join(root, "browsers");
  mkdirSync(browsers);
  mkdirSync(join(root, "work"));
  return {
    root,
    browsers,
    env: {
      ...(process.env as Record<string, string>),
      MAGIC_APPS_DIR: join(root, "apps"),
      MAGIC_DATA_DIR: join(root, "data"),
      MAGIC_LIB_DIR: libDir,
      MAGIC_TRASH_DIR: join(root, "trash"),
    },
  };
}

/** Plays the host: a window per `window.open`; answers every `confirm` with no. */
export class EvalHost {
  readonly opened: string[] = [];
  readonly errors = new Map<string, string[]>();
  private windows = new Map<string, { ctx: BrowserContext; page: Page }>();
  private pending = new Set<Promise<void>>();

  constructor(
    private browsersDir: string,
    private answer: (id: number, ok: boolean) => void,
  ) {}

  handle(ev: CoreEvent): void {
    if (ev.event === "window.open") {
      if (this.windows.has(ev.app.name)) return;
      this.opened.push(ev.app.name);
      this.track(this.openWindow(ev.app));
    } else if (ev.event === "window.close") {
      this.track(this.closeWindow(ev.name));
    } else if (ev.event === "confirm") {
      this.answer(ev.id, false);
    }
  }

  private track(p: Promise<void>): void {
    const q = p.catch(() => {}).then(() => void this.pending.delete(q));
    this.pending.add(q);
  }

  private async openWindow(app: AppSummary): Promise<void> {
    const browser = await pickBrowser();
    const ctx = await browser.type.launchPersistentContext(join(this.browsersDir, app.name), {
      executablePath: browser.executablePath,
      viewport: { width: app.window.width, height: app.window.height },
    });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    this.windows.set(app.name, { ctx, page });
    page.on("pageerror", (e) => this.errors.set(app.name, [...(this.errors.get(app.name) ?? []), e.message]));
    await page.goto(app.url).catch(() => {});
  }

  private async closeWindow(name: string): Promise<void> {
    const w = this.windows.get(name);
    if (!w) return;
    this.windows.delete(name);
    await w.ctx.close().catch(() => {});
  }

  async page(name: string): Promise<Page> {
    const w = await waitFor(`a window for ${name}`, () => this.windows.get(name), 20000);
    return w.page;
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.pending);
    await Promise.all([...this.windows.keys()].map((n) => this.closeWindow(n)));
  }
}

/** A core process with the host protocol on its stdin/stdout. */
export class EvalCore {
  private proc: ReturnType<typeof Bun.spawn>;
  private exited: Promise<number>;
  private events: CoreEvent[] = [];
  private nextId = 1;
  private waiting = new Map<number, (r: { result?: unknown; error?: { message: string } }) => void>();
  /** Every grant sheet the core showed; this host plays the user and allows each item. */
  readonly sheets: { app: string; items: GrantItem[] }[] = [];
  readonly host: EvalHost;

  constructor(readonly sb: Sandbox) {
    this.host = new EvalHost(sb.browsers, (id, ok) => this.send("confirm.answer", { id, ok }));
    this.proc = Bun.spawn(["bun", join(ROOT, "core/main.ts")], {
      env: sb.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: Bun.file(join(sb.root, "core.log")),
    });
    this.exited = this.proc.exited;
    void this.pump(this.proc.stdout as ReadableStream<Uint8Array>);
  }

  private send(method: string, params: object): void {
    const stdin = this.proc.stdin as { write(s: string): void };
    stdin.write(`${JSON.stringify({ id: this.nextId++, method, params })}\n`);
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
          continue;
        }
        this.events.push(msg);
        this.host.handle(msg);
        if (msg.event === "grant.request") {
          this.sheets.push({ app: msg.app.name, items: msg.items });
          // The user allows everything; sensitive items count as confirmed with Touch ID.
          this.send("grant.answer", {
            id: msg.id,
            decisions: msg.items.map((i) => ({
              driver: i.driver,
              item: i.item,
              allow: true,
              touchId: i.sensitive,
            })),
          });
        }
      }
    }
  }

  /** A host request whose response is awaited (`grants.list`, `audit.list`). */
  request<M extends keyof HostMethods>(
    method: M,
    params: HostMethods[M]["params"],
  ): Promise<HostMethods[M]["result"]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (r) =>
        r.error ? reject(new Error(r.error.message)) : resolve(r.result as never),
      );
      (this.proc.stdin as { write(s: string): void }).write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  ready = (): Promise<CoreEvent> =>
    waitFor("core ready", () => this.events.find((e) => e.event === "ready"), 20000);

  async shutdown(): Promise<void> {
    this.send("shutdown", {});
    await Promise.race([this.exited, Bun.sleep(10000).then(() => this.proc.kill())]);
    await this.exited;
  }
}

/** An MCP client through `magic mcp`, against the sandbox's core. */
export async function connectMcp(sb: Sandbox): Promise<McpConn & { close(): Promise<void> }> {
  const client = new Client({ name: "eval", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: "bun",
      args: [join(ROOT, "cli/magic.ts"), "mcp"],
      env: sb.env,
      stderr: "ignore",
    }),
  );
  return {
    async listTools() {
      const r = await client.listTools();
      return r.tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema,
      }));
    },
    async call(tool, args) {
      const r = (await client.callTool({ name: tool, arguments: args as Record<string, unknown> })) as {
        isError?: boolean;
        content: { type: string; text?: string }[];
        structuredContent?: unknown;
      };
      return {
        isError: r.isError === true,
        text: r.content.map((c) => c.text ?? "").join("\n"),
        structured: r.structuredContent,
      };
    },
    async readResource(uri) {
      const r = await client.readResource({ uri });
      return r.contents.map((c) => ("text" in c ? c.text : "")).join("\n");
    },
    close: () => client.close(),
  };
}

export const removeSandbox = (s: Sandbox): void => rmSync(s.root, { recursive: true, force: true });
