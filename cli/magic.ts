// The `magic` command: `bun cli/magic.ts <command>`: `mcp` (stdio MCP bridge for agents) and `open <name>`.
import { connectBridge } from "./bridge.ts";
import { openApp } from "./open.ts";

async function mcp(): Promise<number> {
  const bridge = await connectBridge();
  if (!bridge) return 1;
  const sock = bridge.socket;
  if (bridge.rest.length > 0) process.stdout.write(bridge.rest);
  return new Promise<number>((resolve) => {
    sock.on("data", (c) => process.stdout.write(c));
    process.stdin.on("data", (c) => sock.write(c));
    process.stdin.on("end", () => sock.end());
    process.stdin.on("close", () => resolve(0));
    sock.on("close", () => resolve(0));
    sock.on("error", () => resolve(0));
  });
}

async function open(name: string | undefined): Promise<number> {
  if (!name) {
    process.stderr.write("usage: magic open <name>\n");
    return 2;
  }
  const bridge = await connectBridge();
  if (!bridge) return 1;
  const r = await openApp(bridge, name);
  if (r.ok) process.stdout.write(`${r.message}\n`);
  else process.stderr.write(`magic: ${r.message}\n`);
  return r.ok ? 0 : 1;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "mcp") {
  process.exit(await mcp());
} else if (cmd === "open") {
  process.exit(await open(arg));
} else {
  process.stderr.write(
    "usage: magic mcp           run the stdio MCP bridge to the running Magic app\n       magic open <name>   open an app's window (starts Magic if needed)\n",
  );
  process.exit(2);
}
