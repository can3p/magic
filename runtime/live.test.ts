import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { CoreToRuntime, RuntimeGlobal } from "../core/contracts.ts";
import { runChecks } from "./checks.ts";
import { type Env, install, type ShadowHost, type SocketLike } from "./runtime.ts";

class Sock implements SocketLike {
  static all: Sock[] = [];
  sent: string[] = [];
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onmessage: SocketLike["onmessage"] = null;
  constructor(public url: string) {
    Sock.all.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {}
  open() {
    this.onopen?.();
  }
  drop() {
    this.onclose?.();
  }
  receive(msg: CoreToRuntime) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  msgs(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s));
  }
  of(t: string) {
    return this.msgs().filter((m) => m.t === t);
  }
}

class NoSocket {
  constructor() {
    throw new Error("a shadow must not open a socket");
  }
}

const URL0 = "http://127.0.0.1:41000/?v=r1";
const until = async (fn: () => unknown, ms = 1500) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${fn}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Page = {
  win: Window;
  magic: RuntimeGlobal;
  sock: () => Sock;
  replaced: string[];
  env: Env;
};

function page(
  opts: {
    url?: string;
    html?: string;
    importModule?: Env["importModule"];
    host?: ShadowHost;
    ws?: Env["WebSocket"];
  } = {},
): Page {
  Sock.all = [];
  const win = new Window({ url: opts.url ?? URL0, settings: { disableIframePageLoading: true } });
  win.document.body.innerHTML = opts.html ?? "";
  const replaced: string[] = [];
  (win.location as unknown as { replace(u: string): void }).replace = (u) => {
    replaced.push(u);
  };
  const rawSetTimeout = win.setTimeout.bind(win);
  const env: Env = {
    win: win as unknown as Env["win"],
    WebSocket: opts.ws ?? Sock,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } as unknown as Console,
    setTimeout: (fn, ms) => rawSetTimeout(fn, ms),
    ...(opts.importModule ? { importModule: opts.importModule } : {}),
    ...(opts.host ? { host: opts.host } : {}),
  };
  install(env);
  const magic = (win as unknown as { __magic: RuntimeGlobal }).__magic;
  return { win, magic, sock: () => Sock.all[Sock.all.length - 1] as Sock, replaced, env };
}

describe("swap", () => {
  /** A fake app module: starts an interval and a window listener, renders a field and a button. */
  function fakeApp(p: () => Page) {
    const ticks: Record<string, number> = {};
    const resizes: Record<string, number> = {};
    const loads: string[] = [];
    const importModule = async (url: string) => {
      loads.push(url);
      if (url.includes("broken")) throw new Error("boom");
      const gen = url.split("v=")[1] as string;
      const { win, magic } = p();
      ticks[gen] = 0;
      resizes[gen] = 0;
      win.setInterval(() => {
        ticks[gen] = (ticks[gen] ?? 0) + 1;
      }, 5);
      win.addEventListener("resize", () => {
        resizes[gen] = (resizes[gen] ?? 0) + 1;
      });
      win.document.addEventListener("click", () => {
        resizes[`doc${gen}`] = (resizes[`doc${gen}`] ?? 0) + 1;
      });
      win.document.body.innerHTML = `<label for="task">Task</label><input id="task"><button>Save ${gen}</button>`;
      magic.onDispose(() => {
        win.document.body.innerHTML = "";
      });
      return {};
    };
    return { ticks, resizes, loads, importModule };
  }

  test("keeps store() values and focus, stops the old generation, keeps the runtime's own listeners", async () => {
    let p!: Page;
    const app = fakeApp(() => p);
    p = page({ importModule: app.importModule });
    p.sock().open();
    await p.env.importModule?.("/main.tsx?v=r1");
    p.magic.state.set("draft", { text: "keep me" });
    const input = p.win.document.getElementById("task") as unknown as HTMLInputElement;
    input.focus();
    input.value = "typed";
    expect(p.win.document.activeElement as unknown).toBe(input);

    p.sock().receive({ t: "swap", rev: "r2", entry: "main.tsx" });
    await until(() => p.sock().of("swapped").length === 1);
    expect(p.sock().of("swapped")[0]).toEqual({ t: "swapped", rev: "r2", ok: true });
    expect(app.loads.at(-1)).toBe("/main.tsx?v=r2");

    // store() values and focus survived (the field is a new element with the same id)
    expect(p.magic.state.get("draft")).toEqual({ text: "keep me" });
    const now = p.win.document.activeElement as unknown as HTMLElement;
    expect(now.id).toBe("task");
    expect(now).not.toBe(input as unknown as Element);

    // the old generation's interval and listeners are gone, the new one's run
    const before = app.ticks.r1;
    p.win.dispatchEvent(new p.win.Event("resize"));
    p.win.document.dispatchEvent(new p.win.Event("click"));
    await sleep(40);
    expect(app.ticks.r1).toBe(before);
    expect(app.ticks.r2).toBeGreaterThan(2);
    expect(app.resizes.r1).toBe(0);
    expect(app.resizes.r2).toBe(1);
    expect(app.resizes.docr1).toBeUndefined();
    expect(app.resizes.docr2).toBe(1);

    // the runtime's own error listener still reports
    p.win.dispatchEvent(
      new p.win.ErrorEvent("error", { message: "after swap", error: new Error("after swap") }),
    );
    expect(p.sock().of("error").at(-1)).toMatchObject({ message: "after swap" });
    expect(p.replaced).toEqual([]);
  });

  test("focus without an id comes back by accessible name", async () => {
    let p!: Page;
    const importModule = async () => {
      p.win.document.body.innerHTML = `<button aria-label="Add item">+</button>`;
      return {};
    };
    p = page({ importModule });
    p.sock().open();
    await importModule();
    (p.win.document.querySelector("button") as unknown as HTMLElement).focus();
    p.sock().receive({ t: "swap", rev: "r2", entry: "main.tsx" });
    await until(() => p.sock().of("swapped").length === 1);
    expect(p.win.document.activeElement?.getAttribute("aria-label")).toBe("Add item");
  });

  test("disposers run once per swap, and the runtime's frames and timers are not stopped", async () => {
    let disposed = 0;
    let p!: Page;
    p = page({
      importModule: async () => {
        p.magic.onDispose(() => {
          disposed++;
        });
        return {};
      },
    });
    p.sock().open();
    await p.env.importModule?.("/main.tsx?v=r1");
    for (const rev of ["r2", "r3"]) {
      p.sock().receive({ t: "swap", rev, entry: "main.tsx" });
      await until(() =>
        p
          .sock()
          .of("swapped")
          .some((m) => m.rev === rev),
      );
    }
    expect(disposed).toBe(2);
  });

  test("a failing import answers ok:false and reloads as /?v=<rev>", async () => {
    let p!: Page;
    const app = fakeApp(() => p);
    p = page({ importModule: app.importModule });
    p.sock().open();
    p.sock().receive({ t: "swap", rev: "broken", entry: "broken.tsx" });
    await until(() => p.sock().of("swapped").length === 1);
    expect(p.sock().of("swapped")[0]).toEqual({ t: "swapped", rev: "broken", ok: false, error: "boom" });
    expect(p.replaced).toEqual(["/?v=broken"]);
  });
});

describe("try", () => {
  const checksModule = {
    default: {
      "adds a task": async (t: {
        type(l: string, x: string): Promise<void>;
        click(n: string): Promise<void>;
        see(x: string): Promise<void>;
      }) => {
        await t.type("Task", "buy milk");
        await t.click("Add");
        await t.see("buy milk");
      },
      "finds a missing button": async (t: { click(n: string): Promise<void> }) => {
        await t.click("Nope");
      },
    },
  };

  /** Plays the shadow: when the parent adds its iframe, install a shadow runtime in a second window. */
  async function runTry(
    parent: Page,
    opts: { checks: boolean; mod?: unknown; fail?: boolean; skipSend?: boolean },
  ) {
    if (!opts.skipSend)
      parent.sock().receive({ t: "try", id: 9, v: "c1", entry: "main.tsx", checks: opts.checks });
    await until(() => parent.win.document.querySelector("iframe"));
    const frame = parent.win.document.querySelector("iframe") as unknown as HTMLIFrameElement;
    const host = (parent.win as unknown as { __magicHost: ShadowHost }).__magicHost;
    const shadowWin = new Window({ url: "http://127.0.0.1:41000/?v=c1&shadow=1" });
    shadowWin.document.body.innerHTML = `<label for="t">Task</label><input id="t"><button>Add</button><ul></ul>`;
    const ul = shadowWin.document.querySelector("ul") as unknown as HTMLElement;
    shadowWin.document.querySelector("button")?.addEventListener("click", () => {
      const li = shadowWin.document.createElement("li");
      li.textContent = (shadowWin.document.getElementById("t") as unknown as HTMLInputElement).value;
      ul.appendChild(li as unknown as Node);
    });
    const importCalls: string[] = [];
    const sraw = shadowWin.setTimeout.bind(shadowWin);
    install({
      win: shadowWin as unknown as Env["win"],
      WebSocket: NoSocket as unknown as Env["WebSocket"],
      console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } as unknown as Console,
      setTimeout: (fn, ms) => sraw(fn, ms),
      host,
      importModule: async (url) => {
        importCalls.push(url);
        return opts.mod ?? checksModule;
      },
    });
    const sm = (shadowWin as unknown as { __magic: RuntimeGlobal }).__magic;
    // what the shadow's app does while loading: writes everywhere it can
    sm.state.set("draft", "changed in shadow");
    sm.state.set("shadowOnly", 1);
    await sm.data.write([{ op: "put", collection: "tasks", id: "t9", doc: { title: "x" } }]);
    if (opts.fail) {
      shadowWin.dispatchEvent(
        new shadowWin.ErrorEvent("error", { message: "kaput", error: new Error("kaput") }),
      );
    }
    await until(() => parent.sock().of("attempt").length === 1);
    return {
      frame,
      sm,
      shadowWin,
      importCalls,
      attempt: parent.sock().of("attempt")[0] as Record<string, unknown>,
    };
  }

  test("loads a hidden same-origin iframe, runs checks, reports failures by name, saves nothing", async () => {
    const p = page();
    p.sock().open();
    p.win.localStorage.setItem("magic:state:draft", JSON.stringify("parent value"));
    const lsBefore = JSON.stringify(Object.entries(p.win.localStorage));
    p.sock().receive({ t: "try", id: 9, v: "c1", entry: "main.tsx", checks: true });
    await until(() => p.win.document.querySelector("iframe"));
    const f = p.win.document.querySelector("iframe") as unknown as HTMLElement;
    expect(f.getAttribute("src")).toBe("/?v=c1&shadow=1");
    expect(f.style.cssText).toContain("position: fixed");
    expect(f.style.cssText).toContain("opacity: 0");
    expect(f.style.cssText).not.toContain("display");
    const r = await runTry(p, { checks: true, skipSend: true });
    expect(r.attempt).toMatchObject({ t: "attempt", id: 9, ok: false });
    expect(r.attempt.checks).toEqual([
      expect.objectContaining({ name: "adds a task", ok: true }),
      expect.objectContaining({
        name: "finds a missing button",
        ok: false,
        message: expect.stringContaining('"Nope"'),
      }),
    ]);
    expect(r.attempt.snapshot).toContain('listitem "buy milk"');
    expect(r.importCalls).toEqual(["/checks.ts?v=c1"]);
    expect(p.win.document.querySelector("iframe")).toBeNull();
    // the shadow opened no socket and nothing it did reached the page's socket, storage or data
    expect(Sock.all).toHaveLength(1);
    expect(
      p
        .sock()
        .msgs()
        .map((m) => m.t),
    ).toEqual(["hello", "data.sync", "ready", "attempt"]);
    expect(JSON.stringify(Object.entries(p.win.localStorage))).toBe(lsBefore);
    expect(p.magic.data.current().docs).toEqual([]);
  });

  test("the shadow works on copies: parent state and data in, nothing back", async () => {
    const p = page();
    p.sock().open();
    p.sock().receive({
      t: "data.feed",
      seq: 3,
      changes: [{ seq: 3, ts: 1, op: "put", collection: "tasks", id: "t1", doc: { title: "a" } }],
    });
    p.win.localStorage.setItem("magic:state:draft", JSON.stringify("parent value"));
    const r = await runTry(p, { checks: false });
    expect(r.sm.shadow).toBe(true);
    expect(r.sm.state.get("shadowOnly")).toBe(1);
    expect(
      r.sm.data
        .current()
        .docs.map((d) => d.id)
        .sort(),
    ).toEqual(["t1", "t9"]);
    expect(p.win.localStorage.getItem("magic:state:draft")).toBe('"parent value"');
    expect(p.win.localStorage.getItem("magic:state:shadowOnly")).toBeNull();
    expect(r.shadowWin.localStorage.getItem("magic:state:shadowOnly")).toBeNull();
    expect(p.magic.data.current().docs.map((d) => d.id)).toEqual(["t1"]);
    expect(p.sock().of("data.write")).toEqual([]);
    expect(Sock.all).toHaveLength(1);
    expect(r.importCalls).toEqual([]);
    expect(r.attempt).toMatchObject({ ok: true, checks: [], errors: [] });
  });

  test("a load or window error in the shadow fails the attempt and is reported", async () => {
    const p = page();
    p.sock().open();
    const r = await runTry(p, { checks: false, fail: true });
    expect(r.attempt.ok).toBe(false);
    expect(r.attempt.errors).toEqual([expect.objectContaining({ source: "window", message: "kaput" })]);
  });

  test("a shadow that never becomes ready fails the attempt", async () => {
    const p = page();
    p.env.shadowReadyMs = 30;
    p.sock().open();
    p.sock().receive({ t: "try", id: 4, v: "c2", entry: "main.tsx", checks: true });
    await until(() => p.sock().of("attempt").length === 1);
    expect(p.sock().of("attempt")[0]).toMatchObject({
      id: 4,
      ok: false,
      errors: [{ source: "load" }],
      checks: [],
    });
    expect(p.win.document.querySelector("iframe")).toBeNull();
  });

  test("checks that throw, hang or exceed the total are reported by name", async () => {
    const win = new Window({ url: URL0 });
    const pg = { win, doc: win.document } as unknown as Parameters<typeof runChecks>[1];
    const results = await runChecks(
      {
        boom: () => {
          throw new Error("bad");
        },
        hang: () => new Promise<void>(() => {}),
        hangToo: () => new Promise<void>(() => {}),
        late: () => {},
      },
      pg,
      { sleep: (ms) => sleep(ms), now: Date.now, setTimeout: (fn, ms) => setTimeout(fn, ms) },
      { each: 20, total: 25 },
    );
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["boom", false],
      ["hang", false],
      ["hangToo", false],
      ["late", false],
    ]);
    expect(results[0]?.message).toBe("bad");
    expect(results[1]?.message).toContain("timed out");
    expect(results[3]?.message).toContain("skipped");
  });
});

describe("eval", () => {
  async function ask(js: string) {
    const p = page({ html: "<h1>Hi</h1>" });
    p.sock().open();
    p.sock().receive({ t: "eval", id: 3, js });
    await until(() => p.sock().of("eval").length === 1);
    return p.sock().of("eval")[0];
  }

  test("an expression and a body with return, with await", async () => {
    expect(await ask("1 + 1")).toEqual({ t: "eval", id: 3, ok: true, value: "2" });
    expect(await ask("document.querySelector('h1').textContent")).toMatchObject({ value: '"Hi"' });
    expect(await ask("const a = await Promise.resolve(2); return { x: a * 3 }")).toMatchObject({
      ok: true,
      value: '{"x":6}',
    });
    expect(await ask("await Promise.resolve([1])")).toMatchObject({ value: "[1]" });
  });

  test("unserializable results fall back to String(x), long ones are cut, errors are ok:false", async () => {
    expect(await ask("undefined")).toMatchObject({ ok: true, value: "undefined" });
    expect(await ask("const o = {}; o.o = o; return o")).toMatchObject({
      ok: true,
      value: "[object Object]",
    });
    const long = (await ask("'x'.repeat(10000)")) as { value: string };
    expect(long.value.length).toBe(4000);
    expect(await ask("throw new Error('nope')")).toEqual({ t: "eval", id: 3, ok: false, error: "nope" });
    expect(await ask("missing.thing")).toMatchObject({ ok: false });
  });
});

describe("data transport", () => {
  const put = (seq: number, id: string, title = id) =>
    ({ seq, ts: 1, op: "put", collection: "tasks", id, doc: { title } }) as const;

  test("syncs after every connect with the last seq, applies feed and snapshot, notifies", async () => {
    const p = page();
    const batches: [number, boolean][] = [];
    p.magic.data.subscribe((c, reset) => batches.push([c.length, reset]));
    p.sock().open();
    expect(p.sock().of("data.sync")).toEqual([{ t: "data.sync", since: 0 }]);
    let ready = false;
    void p.magic.data.ready.then(() => {
      ready = true;
    });
    await sleep(5);
    expect(ready).toBe(false);

    p.sock().receive({ t: "data.feed", seq: 2, changes: [put(1, "a"), put(2, "b")] });
    await sleep(5);
    expect(ready).toBe(true);
    expect(p.magic.data.current().seq).toBe(2);
    expect(p.magic.data.current().docs.map((d) => d.id)).toEqual(["a", "b"]);
    // an older change is not applied twice
    p.sock().receive({
      t: "data.feed",
      seq: 3,
      changes: [put(2, "b", "again"), { seq: 3, ts: 2, op: "delete", collection: "tasks", id: "a" }],
    });
    expect(p.magic.data.current().docs).toEqual([{ collection: "tasks", id: "b", doc: { title: "b" } }]);
    expect(batches).toEqual([
      [2, false],
      [1, false],
    ]);

    p.sock().drop();
    await sleep(0);
    // reconnect: backoff timer fires on the real clock
    await until(() => Sock.all.length === 2, 1000);
    p.sock().open();
    expect(p.sock().of("data.sync")).toEqual([{ t: "data.sync", since: 3 }]);

    p.sock().receive({
      t: "data.snapshot",
      seq: 10,
      docs: [{ collection: "tasks", id: "z", doc: { title: "z" } }],
    });
    expect(p.magic.data.current()).toEqual({
      seq: 10,
      docs: [{ collection: "tasks", id: "z", doc: { title: "z" } }],
    });
    expect(batches.at(-1)).toEqual([0, true]);
  });

  test("write resolves on ack (after its feed), rejects on reject, and waits while disconnected", async () => {
    const p = page();
    p.sock().receive({ t: "data.feed", seq: 0, changes: [] }); // no-op before open
    const early = p.magic.data.write([{ op: "put", collection: "tasks", id: "q", doc: 1 }]);
    p.sock().open();
    // the write made while disconnected is sent after hello
    expect(
      p
        .sock()
        .msgs()
        .map((m) => m.t),
    ).toEqual(["hello", "data.write", "data.sync"]);
    const w1 = p.sock().of("data.write")[0] as { id: number };
    p.sock().receive({ t: "data.ack", id: w1.id, seq: 1 });
    // the ack came before the feed: not resolved until the change is applied, and the missing feed is asked for
    let done = false;
    void early.then(() => {
      done = true;
    });
    await sleep(5);
    expect(done).toBe(false);
    expect(p.sock().of("data.sync").at(-1)).toEqual({ t: "data.sync", since: 0 });
    p.sock().receive({ t: "data.feed", seq: 1, changes: [put(1, "q")] });
    await early;
    expect(p.magic.data.current().seq).toBe(1);

    // feed first, then ack
    const w2p = p.magic.data.write([{ op: "delete", collection: "tasks", id: "q" }]);
    const w2 = p.sock().of("data.write")[1] as { id: number };
    expect(w2.id).not.toBe(w1.id);
    p.sock().receive({
      t: "data.feed",
      seq: 2,
      changes: [{ seq: 2, ts: 1, op: "delete", collection: "tasks", id: "q" }],
    });
    p.sock().receive({ t: "data.ack", id: w2.id, seq: 2 });
    await w2p;

    const w3p = p.magic.data.write([{ op: "put", collection: "tasks", id: "bad", doc: null }]);
    const w3 = p.sock().of("data.write")[2] as { id: number };
    p.sock().receive({ t: "data.reject", id: w3.id, error: "document too large" });
    await expect(w3p).rejects.toThrow("document too large");
  });
});
