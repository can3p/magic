// The MCP bridge: listens on Paths.socket for `magic mcp` connections, checks the token, then runs an
// MCP server per connection. It validates input shapes and renders results as text; the work is CoreOps.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  type BridgeHello,
  type BridgeWelcome,
  type ChangeResult,
  type CoreOps,
  LIB_FILES,
  type LoadResult,
  MCP_SERVER,
  type StartBridge,
  TOOLS,
  ToolError,
  type ToolName,
  type ToolResults,
} from "../contracts.ts";

const HELLO_TIMEOUT_MS = 5000;
const HELLO_MAX_BYTES = 4096;

const str = z.string();
const fileWrite = z.object({ path: str, content: str, encoding: z.enum(["utf8", "base64"]).optional() });
const name = z.object({ name: str });
const SCHEMAS: Record<ToolName, z.ZodType> = {
  app_list: z.object({}),
  app_create: z.object({
    name: str,
    title: str,
    description: str.optional(),
    files: z.array(fileWrite).optional(),
    open: z.boolean().optional(),
    data: z.array(str).optional(),
  }),
  app_read: z.object({ name: str, paths: z.array(str).optional() }),
  app_write: z.object({
    name: str,
    files: z.array(fileWrite).optional(),
    patches: z.array(z.object({ path: str, old: str, new: str })).optional(),
    delete: z.array(str).optional(),
    message: str.optional(),
  }),
  app_snapshot: name,
  app_logs: z.object({ name: str, after: z.number().int().optional(), limit: z.number().int().optional() }),
  app_open: name,
  app_revert: z.object({ name: str, rev: str }),
  app_history: z.object({ name: str, limit: z.number().int().optional() }),
  app_eval: z.object({ name: str, js: str }),
  app_delete: name,
  grant_request: name,
};

function renderLoad(r: LoadResult): string {
  const lines = [`rev ${r.rev} · ${r.open ? "open" : "not open (call app_open to see it)"}`];
  if (r.errors.length > 0) {
    lines.push("errors:");
    for (const e of r.errors) {
      const where = e.path ? `${e.path}${e.line !== undefined ? `:${e.line}:${e.column ?? 0}` : ""} ` : "";
      lines.push(`- [${e.kind}] ${where}${e.message}`);
    }
  }
  if (r.snapshot !== undefined) lines.push("snapshot:", r.snapshot);
  return lines.join("\n");
}

function renderChange(r: ChangeResult): string {
  const head = r.saved
    ? r.verified
      ? "saved and swapped in"
      : "saved (not tried: no window shows the app)"
    : "not saved: the app keeps its previous version";
  const failed = r.checks.filter((c) => !c.ok);
  const checks =
    r.checks.length === 0
      ? []
      : [
          `checks: ${r.checks.length - failed.length}/${r.checks.length} passed`,
          ...failed.map((c) => `- ${c.name}: ${c.message ?? "failed"}`),
        ];
  const grants: string[] = [];
  if (r.grants?.pending.length)
    grants.push(
      `capabilities pending (the user must allow them; call grant_request): ${r.grants.pending.map((g) => g.text).join("; ")}`,
    );
  if (r.grants?.denied.length)
    grants.push(`capabilities denied by the user: ${r.grants.denied.map((g) => g.text).join("; ")}`);
  return [head, ...checks, ...grants, renderLoad(r)].join("\n");
}

function renderGrants(r: ToolResults["grant_request"]): string {
  const head = r.asked ? "asked the user; their answer:" : "nothing pending: the user was not asked";
  return [head, ...r.items.map((g) => `- ${g.state}: ${g.text} (${g.driver} ${g.item})`)].join("\n");
}

const RENDER: { [K in ToolName]: (r: ToolResults[K]) => string } = {
  app_list: (r) =>
    r.apps.map((a) => `${a.name} — ${a.title} (${a.open ? "open" : "closed"}, ${a.rev})`).join("\n"),
  app_create: renderChange,
  app_read: (r) =>
    r.files
      .map((f) => (f.content === undefined ? `${f.path} (${f.bytes})` : `=== ${f.path} ===\n${f.content}`))
      .join("\n"),
  app_write: renderChange,
  app_snapshot: (r) => (r.open && r.snapshot !== undefined ? r.snapshot : "not open"),
  app_logs: (r) => r.entries.map((e) => `#${e.seq} ${e.level} ${e.text}`).join("\n"),
  app_open: renderLoad,
  app_revert: renderChange,
  app_history: (r) =>
    r.entries.map((e) => `${e.rev} ${new Date(e.ts).toISOString().slice(0, 16)} ${e.message}`).join("\n"),
  app_eval: (r) => (!r.open ? "not open" : r.ok ? (r.value ?? "undefined") : `error: ${r.error}`),
  app_delete: (r) => (r.deleted ? "deleted (moved to the Trash)" : "not deleted: the user declined"),
  grant_request: renderGrants,
};

type ToolReply = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
const fail = (text: string): ToolReply => ({ content: [{ type: "text", text }], isError: true });

async function callTool(ops: CoreOps, tool: string, args: unknown): Promise<ToolReply> {
  if (!Object.hasOwn(TOOLS, tool)) return fail(`unknown tool: ${tool}`);
  const t = tool as ToolName;
  const parsed = SCHEMAS[t].safeParse(args ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
    return fail(`invalid input: ${issues.join("; ")}`);
  }
  try {
    const result = await (ops[t] as (i: unknown) => Promise<unknown>)(parsed.data);
    const text = (RENDER[t] as (r: unknown) => string)(result);
    return { content: [{ type: "text", text }], structuredContent: result as Record<string, unknown> };
  } catch (e) {
    if (e instanceof ToolError) return fail(e.message);
    return fail(`internal error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** A newline-delimited JSON-RPC transport over a connected socket; `rest` is what followed the hello. */
class SocketTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: Transport["onmessage"];
  private buf = new ReadBuffer();

  constructor(
    private socket: Socket,
    private rest: Buffer,
  ) {}

  async start(): Promise<void> {
    this.socket.on("data", (chunk: Buffer) => this.feed(chunk));
    this.socket.on("close", () => this.onclose?.());
    if (this.rest.length > 0) this.feed(this.rest);
  }

  private feed(chunk: Buffer): void {
    try {
      this.buf.append(chunk);
    } catch (e) {
      this.onerror?.(e as Error);
      this.socket.destroy();
      return;
    }
    for (;;) {
      try {
        const msg = this.buf.readMessage();
        if (msg === null) return;
        this.onmessage?.(msg);
      } catch (e) {
        this.onerror?.(e as Error);
      }
    }
  }

  async send(message: Parameters<Transport["send"]>[0]): Promise<void> {
    if (this.socket.destroyed) return;
    await new Promise<void>((resolve) => this.socket.write(serializeMessage(message), () => resolve()));
  }

  async close(): Promise<void> {
    this.socket.destroy();
  }
}

function tokensEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function ensureToken(dataDir: string, tokenPath: string): string {
  mkdirSync(dataDir, { recursive: true });
  if (existsSync(tokenPath)) {
    const t = readFileSync(tokenPath, "utf8").trim();
    if (t) {
      chmodSync(tokenPath, 0o600);
      return t;
    }
  }
  const token = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, token, { mode: 0o600 });
  chmodSync(tokenPath, 0o600);
  return token;
}

function makeServer(ops: CoreOps, libDir: string, version: string): Server {
  const server = new Server(
    { name: MCP_SERVER.name, version },
    { capabilities: { tools: {}, resources: {} }, instructions: MCP_SERVER.instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(TOOLS).map(([n, t]) => ({
      name: n,
      description: t.description,
      inputSchema: t.inputSchema as { type: "object" },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    callTool(ops, req.params.name, req.params.arguments),
  );
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: MCP_SERVER.resourceSdk,
        name: "Magic SDK reference",
        description: "How to write Magic apps",
        mimeType: "text/markdown",
      },
    ],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (req.params.uri !== MCP_SERVER.resourceSdk) throw new Error(`unknown resource: ${req.params.uri}`);
    const text = readFileSync(`${libDir}/${LIB_FILES.reference}`, "utf8");
    return { contents: [{ uri: MCP_SERVER.resourceSdk, mimeType: "text/markdown", text }] };
  });
  return server;
}

export const startBridge: StartBridge = async ({ ops, paths, version }) => {
  const token = ensureToken(paths.dataDir, paths.token);
  rmSync(paths.socket, { force: true });
  const sockets = new Set<Socket>();

  const handle = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => socket.destroy(), HELLO_TIMEOUT_MS);
    const reject = (error: string) => {
      clearTimeout(timer);
      const w: BridgeWelcome = { ok: false, error };
      socket.end(`${JSON.stringify(w)}\n`);
    };
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const nl = buf.indexOf("\n");
      if (nl === -1) {
        if (buf.length > HELLO_MAX_BYTES) {
          socket.off("data", onData);
          reject("hello too long");
        }
        return;
      }
      socket.off("data", onData);
      clearTimeout(timer);
      let hello: Partial<BridgeHello> = {};
      try {
        hello = JSON.parse(buf.toString("utf8", 0, nl));
      } catch {}
      if (hello?.magic !== "bridge/1") return reject("bad hello");
      if (typeof hello.token !== "string" || !tokensEqual(hello.token, token)) return reject("bad token");
      const welcome: BridgeWelcome = { ok: true, version };
      socket.write(`${JSON.stringify(welcome)}\n`);
      const server = makeServer(ops, paths.libDir, version);
      const transport = new SocketTransport(socket, buf.subarray(nl + 1));
      server.connect(transport).catch(() => socket.destroy());
    };
    socket.on("data", onData);
  };

  const net: NetServer = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    net.once("error", reject);
    net.listen(paths.socket, () => {
      net.off("error", reject);
      resolve();
    });
  });
  chmodSync(paths.socket, 0o600);

  return {
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => net.close(() => resolve()));
      rmSync(paths.socket, { force: true });
    },
  };
};
