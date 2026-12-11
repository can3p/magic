// The `magic` command: `bun cli/magic.ts <command>`. Only `mcp` exists in M1.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import {
  BRIDGE_LAUNCH_TIMEOUT_MS,
  type BridgeHello,
  type BridgeWelcome,
  BUNDLE_ID,
  ENV,
  paths,
} from "../core/contracts.ts";

/** Test override of BRIDGE_LAUNCH_TIMEOUT_MS, in milliseconds. */
export const LAUNCH_TIMEOUT_ENV = "MAGIC_LAUNCH_TIMEOUT_MS";
const RETRY_MS = 250;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function tryConnect(socketPath: string): Promise<Socket | null> {
  return new Promise((resolve) => {
    const s = connect(socketPath);
    s.once("connect", () => {
      s.off("error", onError);
      resolve(s);
    });
    const onError = () => {
      s.destroy();
      resolve(null);
    };
    s.once("error", onError);
  });
}

function launch(): void {
  const cmd = process.env[ENV.launch];
  const child = cmd
    ? spawn("/bin/sh", ["-c", cmd], { stdio: "ignore", detached: true })
    : spawn("open", ["-b", BUNDLE_ID], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

/** Reads one line from the socket; returns it and any bytes after it. */
function readLine(s: Socket): Promise<{ line: string; rest: Buffer } | null> {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    const done = (v: { line: string; rest: Buffer } | null) => {
      s.off("data", onData);
      s.off("close", onClose);
      resolve(v);
    };
    const onData = (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
      const i = buf.indexOf("\n");
      if (i !== -1) done({ line: buf.toString("utf8", 0, i), rest: buf.subarray(i + 1) });
    };
    const onClose = () => done(null);
    s.on("data", onData);
    s.on("close", onClose);
  });
}

async function mcp(): Promise<number> {
  const p = paths();
  const timeout = Number(process.env[LAUNCH_TIMEOUT_ENV]) || BRIDGE_LAUNCH_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  let socket = await tryConnect(p.socket);
  if (!socket) {
    launch();
    while (!socket && Date.now() < deadline) {
      await sleep(RETRY_MS);
      socket = await tryConnect(p.socket);
    }
  }
  if (!socket) {
    process.stderr.write(`magic: could not reach Magic at ${p.socket} within ${timeout} ms\n`);
    return 1;
  }
  let token: string;
  try {
    token = readFileSync(p.token, "utf8").trim();
  } catch {
    process.stderr.write(`magic: cannot read token ${p.token}\n`);
    return 1;
  }
  const hello: BridgeHello = { magic: "bridge/1", token };
  socket.write(`${JSON.stringify(hello)}\n`);
  const got = await readLine(socket);
  let welcome: BridgeWelcome | undefined;
  try {
    welcome = got ? JSON.parse(got.line) : undefined;
  } catch {}
  if (!got || !welcome?.ok) {
    const why = welcome && !welcome.ok ? welcome.error : "connection closed";
    process.stderr.write(`magic: Magic refused the connection: ${why}\n`);
    socket.destroy();
    return 1;
  }
  const sock = socket;
  if (got.rest.length > 0) process.stdout.write(got.rest);
  return new Promise<number>((resolve) => {
    sock.on("data", (c) => process.stdout.write(c));
    process.stdin.on("data", (c) => sock.write(c));
    process.stdin.on("end", () => sock.end());
    process.stdin.on("close", () => resolve(0));
    sock.on("close", () => resolve(0));
    sock.on("error", () => resolve(0));
  });
}

const [cmd] = process.argv.slice(2);
if (cmd === "mcp") {
  process.exit(await mcp());
} else {
  process.stderr.write("usage: magic mcp    run the stdio MCP bridge to the running Magic app\n");
  process.exit(2);
}
