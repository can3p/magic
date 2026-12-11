// The core's entry: `bun core/main.ts`. Speaks the host protocol on stdin/stdout (one JSON per line),
// logs to stderr only.

import { randomBytes } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { type CoreEvent, type CoreResponse, ENV, type HostRequest, paths } from "./contracts.ts";
import { startBridge } from "./mcp/index.ts";
import { createOps } from "./ops.ts";

// Anything that would print to stdout belongs on stderr: stdout is the protocol.
console.log = console.error;

async function version(): Promise<string> {
  if (process.env[ENV.version]) return process.env[ENV.version] as string;
  try {
    const pkg = (await Bun.file(`${import.meta.dir}/../package.json`).json()) as { version?: string };
    return pkg.version ?? "0.0.0-dev";
  } catch {
    return "0.0.0-dev";
  }
}

const send = (msg: CoreEvent | CoreResponse): void => {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
};

async function main(): Promise<void> {
  const p = paths();
  const ver = await version();
  const core = createOps({ paths: p, emit: send });
  await core.start();

  await mkdir(p.dataDir, { recursive: true });
  if (!(await Bun.file(p.token).exists())) {
    await Bun.write(p.token, randomBytes(32).toString("hex"));
    await chmod(p.token, 0o600);
  }
  let bridge: { close(): Promise<void> } | undefined;
  try {
    bridge = await startBridge({ ops: core, paths: p, version: ver });
  } catch (e) {
    console.error(`MCP bridge not started: ${(e as Error).message}`);
  }

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await bridge?.close().catch(() => {});
    await core.stop();
    process.exit(0);
  };

  async function handle(req: HostRequest): Promise<unknown> {
    switch (req.method) {
      case "apps.list":
        return core.list();
      case "window.frame":
        await core.setFrame(req.params.name, req.params.frame);
        return null;
      case "app.pin":
        return core.pin(req.params.name, req.params.pins);
      case "app.delete":
        await core.deleteApp(req.params.name);
        return null;
      case "confirm.answer":
        if (typeof req.params.ok !== "boolean" || !Number.isInteger(req.params.id))
          throw new Error("confirm.answer needs an integer id and a boolean ok");
        core.answerConfirm(req.params.id, req.params.ok);
        return null;
      case "grant.answer":
        core.answerGrant(req.params);
        return null;
      case "grant.set":
        await core.setGrant(req.params);
        return null;
      case "grants.list":
        return core.listGrants();
      case "audit.list":
        return core.auditList(req.params);
      case "shutdown":
        return null;
      default:
        throw new Error(`unknown method ${(req as { method: string }).method}`);
    }
  }

  send({ event: "ready", version: ver, socket: p.socket });

  let buf = "";
  const onLine = async (line: string): Promise<void> => {
    if (!line.trim()) return;
    let req: HostRequest;
    try {
      req = JSON.parse(line) as HostRequest;
    } catch {
      console.error(`ignoring malformed line from host: ${line.slice(0, 200)}`);
      return;
    }
    try {
      send({ id: req.id, result: await handle(req) });
    } catch (e) {
      send({ id: req.id, error: { message: (e as Error).message } });
    }
    if (req.method === "shutdown") await stop();
  };
  const decoder = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      // Not awaited: a request that waits (app.delete behind an app's pending write) must not hold up
      // the ones after it, such as the confirm.answer that write may be waiting for.
      void onLine(line);
      nl = buf.indexOf("\n");
    }
  }
  await stop();
}

main().catch((e) => {
  console.error("core failed:", e);
  process.exit(1);
});
