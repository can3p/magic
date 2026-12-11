// Speaks MCP over stdio to a server command (host-mac.yml uses it on the installed app): initialize,
// tools/list, tools/call app_list, and with MCP_PROBE_CALL='{"name":…,"arguments":{…}}' one more tool call.
// Prints {tools, appList, call?} as JSON; exits 1 on any failure or after MCP_PROBE_TIMEOUT_MS (default 30 s).
// Usage: bun host/mcp-probe.ts <command> [args...]
import { LineReader } from "./lines.ts";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: mcp-probe <command> [args...]");
  process.exit(2);
}

const child = Bun.spawn([command, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
const waiting = new Map<number, (m: { result?: unknown; error?: unknown }) => void>();
const reader = new LineReader();
void (async () => {
  for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
    for (const line of reader.push(chunk)) {
      try {
        const m = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
        if (m.id !== undefined) waiting.get(m.id)?.(m);
      } catch {}
    }
  }
})();

let nextId = 1;
const send = (o: unknown) => {
  child.stdin.write(`${JSON.stringify(o)}\n`);
  void child.stdin.flush();
};
const call = (method: string, params: unknown) =>
  new Promise<unknown>((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, (m) => (m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)));
    send({ jsonrpc: "2.0", id, method, params });
  });

const timer = setTimeout(() => {
  console.error("mcp-probe: timed out");
  child.kill();
  process.exit(1);
}, Number(process.env.MCP_PROBE_TIMEOUT_MS) || 30_000);

try {
  await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-probe", version: "0" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const list = (await call("tools/list", {})) as { tools?: { name: string }[] };
  const appList = await call("tools/call", { name: "app_list", arguments: {} });
  const extra = process.env.MCP_PROBE_CALL;
  const result = extra ? await call("tools/call", JSON.parse(extra)) : undefined;
  console.log(
    JSON.stringify({
      tools: (list.tools ?? []).map((t) => t.name),
      appList,
      ...(extra ? { call: result } : {}),
    }),
  );
  clearTimeout(timer);
  child.kill();
  process.exit(0);
} catch (e) {
  console.error(`mcp-probe: ${e}`);
  child.kill();
  process.exit(1);
}
