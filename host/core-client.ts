// The host's side of the host↔core IPC (core/contracts.ts): spawns the core, reads CoreToHost lines,
// sends typed HostMethods requests, dispatches CoreEvents, restarts the core once if it dies.
import type { CoreEvent, CoreToHost, HostMethods, HostRequest } from "../core/contracts.ts";
import { LineReader } from "./lines.ts";

export type CoreClientOptions = {
  /** Executable, e.g. `process.execPath` (Bun). */
  command: string;
  /** Arguments, e.g. `[coreEntry]`. */
  args: string[];
  env: Record<string, string | undefined>;
  /** Working directory of the core; the host passes a folder in the bundle so no stray bunfig.toml applies. */
  cwd?: string;
  onEvent: (event: CoreEvent) => void;
  /** The core died and was started again; state it held (open apps) must be asked for again. */
  onRestart?: () => void;
  /** The core died and will not be restarted (second crash, or it never became ready). */
  onFatal?: (reason: string) => void;
  requestTimeoutMs?: number;
  /** How long `shutdown()` waits for the core to exit before killing it. */
  shutdownTimeoutMs?: number;
  /** How long a start waits for the `ready` event. */
  readyTimeoutMs?: number;
  log?: (msg: string) => void;
};

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Child = ReturnType<typeof spawnChild>;

function spawnChild(o: CoreClientOptions) {
  return Bun.spawn([o.command, ...o.args], {
    env: o.env as Record<string, string>,
    cwd: o.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
}

export class CoreClient {
  private child?: Child;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private restarts = 0;
  private stopping = false;
  private readyWaiter?: { resolve: () => void; reject: (e: Error) => void };
  private readonly o: Required<
    Pick<CoreClientOptions, "requestTimeoutMs" | "shutdownTimeoutMs" | "readyTimeoutMs">
  > &
    CoreClientOptions;

  constructor(opts: CoreClientOptions) {
    this.o = { requestTimeoutMs: 10_000, shutdownTimeoutMs: 5_000, readyTimeoutMs: 15_000, ...opts };
  }

  /** Spawns the core and resolves with its `ready` event. */
  start(): Promise<Extract<CoreEvent, { event: "ready" }>> {
    return this.spawn();
  }

  private spawn(): Promise<Extract<CoreEvent, { event: "ready" }>> {
    const child = spawnChild(this.o);
    this.child = child;
    void this.read(child);
    void child.exited.then((code) => this.onExit(child, code));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiter = undefined;
        reject(new Error(`core not ready after ${this.o.readyTimeoutMs} ms`));
      }, this.o.readyTimeoutMs);
      this.readyWaiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve(this.lastReady as Extract<CoreEvent, { event: "ready" }>);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
  }

  private lastReady?: CoreEvent;

  private async read(child: Child) {
    const reader = new LineReader();
    try {
      for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
        for (const line of reader.push(chunk)) this.onLine(line);
      }
    } catch (e) {
      this.o.log?.(`core stdout: ${String(e)}`);
    }
  }

  private onLine(line: string) {
    let msg: CoreToHost;
    try {
      msg = JSON.parse(line) as CoreToHost;
    } catch {
      this.o.log?.(`core sent a non-JSON line: ${line.slice(0, 200)}`);
      return;
    }
    if ("event" in msg) {
      if (msg.event === "ready") {
        this.lastReady = msg;
        this.readyWaiter?.resolve();
        this.readyWaiter = undefined;
      }
      try {
        this.o.onEvent(msg);
      } catch (e) {
        this.o.log?.(`event handler for ${msg.event} threw: ${String(e)}`);
      }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if ("error" in msg) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  }

  private onExit(child: Child, code: number | null) {
    if (child !== this.child) return;
    this.failPending(new Error(`core exited (${code})`));
    if (this.stopping) return;
    const wasStarting = this.readyWaiter !== undefined;
    if (wasStarting) {
      this.readyWaiter?.reject(new Error(`core exited (${code}) before it was ready`));
      this.readyWaiter = undefined;
    }
    if (this.restarts >= 1 || wasStarting) {
      this.o.onFatal?.(`core exited (${code})`);
      return;
    }
    this.restarts++;
    this.o.log?.(`core exited (${code}); restarting once`);
    this.spawn().then(
      () => this.o.onRestart?.(),
      (e) => this.o.onFatal?.(String(e)),
    );
  }

  private failPending(err: Error) {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  /** Sends one request and resolves with its result; rejects on an error response, a timeout or a dead core. */
  request<M extends keyof HostMethods>(
    method: M,
    params: HostMethods[M]["params"],
    timeoutMs: number = this.o.requestTimeoutMs,
  ): Promise<HostMethods[M]["result"]> {
    const child = this.child;
    if (!child || this.stopping) return Promise.reject(new Error("core is not running"));
    const id = this.nextId++;
    const req = { id, method, params } as HostRequest;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify(req)}\n`);
        void child.stdin.flush();
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`write to core failed: ${String(e)}`));
      }
    });
  }

  /** Asks the core to shut down, then kills it if it has not exited in time. Never rejects. */
  async shutdown(): Promise<void> {
    const child = this.child;
    if (!child) return;
    const exited = child.exited;
    const alreadyGone = child.exitCode !== null;
    this.stopping = true;
    if (alreadyGone) return;
    this.child = undefined;
    // `request` refuses while stopping, so write the shutdown request directly.
    try {
      child.stdin.write(`${JSON.stringify({ id: this.nextId++, method: "shutdown", params: {} })}\n`);
      void child.stdin.flush();
    } catch {
      // stdin closed: the core is already going
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const killed = new Promise<"timeout">((r) => {
      timer = setTimeout(() => r("timeout"), this.o.shutdownTimeoutMs);
    });
    const r = await Promise.race([exited.then(() => "exited" as const), killed]);
    clearTimeout(timer);
    if (r === "timeout") {
      this.o.log?.("core did not exit after shutdown; killing it");
      child.kill("SIGKILL");
      await exited;
    }
    this.failPending(new Error("core shut down"));
  }
}
