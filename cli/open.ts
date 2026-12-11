// `magic open <name>`: a one-shot MCP client over an already connected bridge socket. Calls the app_open tool.
import type { Socket } from "node:net";
import { MCP_SERVER } from "../core/contracts.ts";

/** How long to wait for any one reply (app_open itself waits up to READY_TIMEOUT_MS for the runtime). */
const REPLY_TIMEOUT_MS = 30000;

type Reply = { id?: number; result?: Record<string, unknown>; error?: { message?: string } };

/** Initialize, call `app_open`, close. ok=false carries the error text. `bridge.rest` is bytes already read. */
export async function openApp(
  bridge: { socket: Socket; rest: Buffer },
  name: string,
): Promise<{ ok: boolean; message: string }> {
  const { socket } = bridge;
  const waiting = new Map<number, (r: Reply) => void>();
  let buf = bridge.rest.toString("utf8");
  const feed = (chunk: string) => {
    buf += chunk;
    for (;;) {
      const i = buf.indexOf("\n");
      if (i === -1) return;
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line) as Reply;
        if (m.id !== undefined) waiting.get(m.id)?.(m);
      } catch {}
    }
  };
  let closed = false;
  socket.on("data", (c) => feed(c.toString("utf8")));
  socket.on("close", () => {
    closed = true;
    for (const w of waiting.values()) w({ error: { message: "Magic closed the connection" } });
  });
  socket.on("error", () => {});
  feed("");

  let next = 1;
  const call = (method: string, params: unknown) =>
    new Promise<Reply>((resolve) => {
      if (closed) return resolve({ error: { message: "Magic closed the connection" } });
      const id = next++;
      const timer = setTimeout(
        () => resolve({ error: { message: `no answer to ${method} in ${REPLY_TIMEOUT_MS} ms` } }),
        REPLY_TIMEOUT_MS,
      );
      waiting.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const init = await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: `${MCP_SERVER.name}-open`, version: "0" },
    });
    if (init.error) return { ok: false, message: init.error.message ?? "initialize failed" };
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const r = await call("tools/call", { name: "app_open", arguments: { name } });
    if (r.error) return { ok: false, message: r.error.message ?? "app_open failed" };
    const content = (r.result?.content ?? []) as { type?: string; text?: string }[];
    const text = content
      .map((c) => c.text ?? "")
      .join("\n")
      .trim();
    if (r.result?.isError) return { ok: false, message: text || "app_open failed" };
    // app_open's LoadResult: errors when the app failed to load, open:false when no window showed it
    let load: { open?: boolean; errors?: { message?: string }[] } | undefined = r.result
      ?.structuredContent as typeof load;
    if (!load) {
      try {
        load = JSON.parse(text);
      } catch {}
    }
    if (load?.errors?.length) {
      return { ok: false, message: load.errors.map((e) => e.message ?? JSON.stringify(e)).join("; ") };
    }
    if (load && load.open === false) return { ok: false, message: `${name} did not open a window` };
    return { ok: true, message: `opened ${name}` };
  } finally {
    socket.destroy();
  }
}
