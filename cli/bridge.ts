// Connecting to the running Magic's bridge socket (core/contracts.ts, "MCP bridge"): used by `magic mcp` and `magic open`.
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
export function readLine(s: Socket): Promise<{ line: string; rest: Buffer } | null> {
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

export type Bridge = { socket: Socket; rest: Buffer };

/**
 * Connects to the core's socket (starting Magic if it is down), does the hello/welcome handshake.
 * On failure writes one line to stderr and returns undefined.
 */
export async function connectBridge(): Promise<Bridge | undefined> {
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
    return undefined;
  }
  let token: string;
  try {
    token = readFileSync(p.token, "utf8").trim();
  } catch {
    process.stderr.write(`magic: cannot read token ${p.token}\n`);
    return undefined;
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
    return undefined;
  }
  return { socket, rest: got.rest };
}
