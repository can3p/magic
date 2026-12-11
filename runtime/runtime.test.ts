import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { SNAPSHOT_MAX_CHARS } from "../core/contracts.ts";
import { type Env, install, type SocketLike, stringify } from "./runtime.ts";
import { snapshot } from "./snapshot.ts";

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onmessage: SocketLike["onmessage"] = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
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
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  msgs(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s));
  }
}

function setup(url = "http://127.0.0.1:41000/?v=abc123", html = "", prep?: (win: Window) => void) {
  FakeSocket.all = [];
  const win = new Window({ url });
  win.document.body.innerHTML = html;
  prep?.(win);
  const timers: (() => void)[] = [];
  const frames: (() => void)[] = [];
  (win as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = (f: () => void) => {
    frames.push(f);
    return frames.length;
  };
  const calls: string[] = [];
  const original: string[] = [];
  const fakeConsole = {
    log: (...a: unknown[]) => original.push(`log:${a.join(",")}`),
    info() {},
    warn() {},
    error() {},
    debug() {},
  } as unknown as Console;
  const replaced: string[] = [];
  (win.location as unknown as { replace: (u: string) => void }).replace = (u) => {
    replaced.push(u);
  };
  const env: Env = {
    win: win as unknown as Env["win"],
    WebSocket: FakeSocket,
    console: fakeConsole,
    setTimeout: (fn) => timers.push(fn),
  };
  const conn = install(env);
  const sock = () => FakeSocket.all[FakeSocket.all.length - 1] as FakeSocket;
  const runFrames = () => {
    while (frames.length) frames.shift()?.();
  };
  return { win, conn, sock, console: fakeConsole, original, replaced, calls, timers, frames, runFrames };
}

const SAMPLE = `
<h1>Pomodoro</h1>
<div><div><span>25:00</span></div></div>
<button>Start</button>
<label for="task">Task</label><input id="task" type="text" value="write docs">
<label><input type="checkbox" checked> Done</label>
<ul><li>Buy milk</li><li>Eggs</li><li>Bread</li></ul>
<p hidden>secret</p>
<div aria-hidden="true">also secret</div>
<div style="display:none">gone</div>
<script>var x = 1</script>
`;

describe("snapshot", () => {
  test("renders roles, names, state and nesting exactly", () => {
    const win = new Window();
    win.document.body.innerHTML = SAMPLE;
    expect(snapshot(win.document.body as unknown as Node)).toBe(
      [
        'heading "Pomodoro" level=1',
        'text "25:00"',
        'button "Start"',
        'textbox "Task" value="write docs"',
        'checkbox "Done" checked',
        "list (3)",
        '  listitem "Buy milk"',
        '  listitem "Eggs"',
        '  listitem "Bread"',
      ].join("\n"),
    );
  });

  test("is cut at SNAPSHOT_MAX_CHARS with the cut line", () => {
    const win = new Window();
    win.document.body.innerHTML = Array.from(
      { length: 400 },
      (_, i) => `<button>Button number ${i}</button>`,
    ).join("");
    const text = snapshot(win.document.body as unknown as Node);
    expect(text.length).toBeLessThanOrEqual(SNAPSHOT_MAX_CHARS);
    expect(text.length).toBeGreaterThan(SNAPSHOT_MAX_CHARS - 100);
    expect(text.endsWith("\n… (cut)")).toBe(true);
    expect(
      text
        .split("\n")
        .slice(0, -1)
        .every((l) => /^button "Button number \d+"$/.test(l)),
    ).toBe(true);
  });

  test("names come from aria-label, labelledby, alt and title; selects show their value", () => {
    const win = new Window();
    win.document.body.innerHTML = `<button aria-label="Close">x</button><span id="n">Name</span>
      <input aria-labelledby="n" value="v"><img alt="Logo" src="a.png"><a href="/x" title="T"></a>
      <select aria-label="Pick"><option>A</option><option selected>B</option></select>`;
    expect(snapshot(win.document.body as unknown as Node)).toBe(
      [
        'button "Close"',
        'text "Name"',
        'textbox "Name" value="v"',
        'img "Logo"',
        'link "T"',
        'combobox "Pick" value="B"',
      ].join("\n"),
    );
  });
});

describe("console", () => {
  test("calls become log messages and still reach the original", () => {
    const t = setup();
    t.sock().open();
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    t.console.log("hi", { a: [1, 2] }, new Error("boom"), cyc);
    t.console.warn("w");
    expect(t.original).toEqual(["log:hi,[object Object],Error: boom,[object Object]"]);
    const logs = t
      .sock()
      .msgs()
      .filter((m) => m.t === "log");
    expect(logs[0]).toMatchObject({
      level: "log",
      text: 'hi {"a":[1,2]} Error: boom {"a":1,"self":"[Circular]"}',
    });
    expect(logs[1]).toMatchObject({ level: "warn", text: "w" });
  });

  test("args are cut to 2000 chars", () => {
    expect((stringify("x".repeat(10)) as string).length).toBe(10);
    const t = setup();
    t.sock().open();
    t.console.log("x".repeat(5000));
    const log = t
      .sock()
      .msgs()
      .find((m) => m.t === "log") as { text: string };
    expect(log.text.length).toBeLessThanOrEqual(2001);
    expect(log.text.startsWith("xxxx")).toBe(true);
  });
});

describe("errors", () => {
  test("window errors, unhandled rejections and reportError carry the right source", async () => {
    const t = setup();
    t.sock().open();
    t.win.dispatchEvent(
      new t.win.ErrorEvent("error", { message: "bad thing", error: new Error("bad thing") }),
    );
    const rej = new t.win.Event("unhandledrejection");
    (rej as unknown as { reason: unknown }).reason = new Error("nope");
    t.win.dispatchEvent(rej);
    (t.win as unknown as { __magic: { reportError(e: unknown, s: string): void } }).__magic.reportError(
      new Error("render fail"),
      "render",
    );
    const errs = t
      .sock()
      .msgs()
      .filter((m) => m.t === "error");
    expect(errs.map((e) => [e.source, e.message])).toEqual([
      ["window", "bad thing"],
      ["promise", "nope"],
      ["render", "render fail"],
    ]);
    expect(typeof errs[0]?.stack).toBe("string");
  });

  test("a CSP block is a warning that names the capability way, once per blocked URL", () => {
    const t = setup();
    t.sock().open();
    const violation = (uri: string, directive: string) => {
      const ev = new t.win.Event("securitypolicyviolation");
      Object.assign(ev, { blockedURI: uri, effectiveDirective: directive });
      t.win.dispatchEvent(ev);
    };
    violation("http://127.0.0.1:8402/forecast", "connect-src");
    violation("http://127.0.0.1:8402/forecast", "connect-src");
    violation("https://cdn.example/x.js", "script-src-elem");
    const logs = t
      .sock()
      .msgs()
      .filter((m) => m.t === "log") as { level: string; text: string }[];
    expect(logs.map((l) => l.level)).toEqual(["warn", "warn"]);
    expect(logs[0]?.text).toContain("http://127.0.0.1:8402/forecast");
    expect(logs[0]?.text).toContain('"capabilities": { "net"');
    expect(logs[0]?.text).toContain("net.json");
    expect(logs[1]?.text).toContain('"magic", "preact"');
  });

  test("a script element failing to load is a load error", () => {
    const t = setup();
    t.sock().open();
    const s = t.win.document.createElement("script");
    s.setAttribute("src", "/main.tsx");
    t.win.document.body.appendChild(s);
    s.dispatchEvent(new t.win.Event("error"));
    const errs = t
      .sock()
      .msgs()
      .filter((m) => m.t === "error");
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ source: "load", message: "Failed to load /main.tsx" });
  });

  test("a failed dynamic import is a load error", () => {
    const t = setup();
    t.sock().open();
    const rej = new t.win.Event("unhandledrejection");
    (rej as unknown as { reason: unknown }).reason = new TypeError(
      "Failed to fetch dynamically imported module: /x.js",
    );
    t.win.dispatchEvent(rej);
    expect(
      t
        .sock()
        .msgs()
        .find((m) => m.t === "error"),
    ).toMatchObject({ source: "load" });
  });
});

describe("ready", () => {
  test("is sent after load and two animation frames, with the rev", () => {
    const t = setup();
    t.sock().open();
    const readies = () =>
      t
        .sock()
        .msgs()
        .filter((m) => m.t === "ready");
    t.win.dispatchEvent(new t.win.Event("error")); // not a load
    expect(readies()).toHaveLength(0);
    t.win.dispatchEvent(new t.win.Event("load"));
    expect(readies()).toHaveLength(0);
    t.frames.shift()?.();
    expect(readies()).toHaveLength(0);
    t.runFrames();
    expect(readies()).toEqual([{ t: "ready", rev: "abc123" }]);
    for (const f of t.timers) f();
    expect(readies()).toHaveLength(1);
  });

  test("is sent even when errors happened", () => {
    const t = setup();
    t.sock().open();
    t.win.dispatchEvent(new t.win.ErrorEvent("error", { message: "x", error: new Error("x") }));
    t.win.dispatchEvent(new t.win.Event("load"));
    t.runFrames();
    const kinds = t
      .sock()
      .msgs()
      .map((m) => m.t);
    expect(kinds).toEqual(["hello", "data.sync", "error", "ready"]);
  });
});

describe("core messages", () => {
  test("hello carries the rev and the url is the app's own socket", () => {
    const t = setup();
    expect(t.sock().url).toBe("ws://127.0.0.1:41000/__magic/ws");
    t.sock().open();
    expect(t.sock().msgs()[0]).toEqual({ t: "hello", rev: "abc123" });
  });

  test("the runtime key in the fragment goes on the socket url, into sessionStorage, and off the address", () => {
    const t = setup("http://127.0.0.1:41000/?v=abc123#magic-key=k1");
    expect(t.sock().url).toBe("ws://127.0.0.1:41000/__magic/ws?magic-key=k1");
    expect(t.win.location.href).toBe("http://127.0.0.1:41000/?v=abc123");
    expect(t.win.sessionStorage.getItem("magic:key")).toBe("k1");
  });

  test("after a reload the key comes from sessionStorage, and a fragment without one is left alone", () => {
    const t = setup("http://127.0.0.1:41000/?v=def456#tab=2", "", (w) =>
      w.sessionStorage.setItem("magic:key", "k1"),
    );
    expect(t.sock().url).toBe("ws://127.0.0.1:41000/__magic/ws?magic-key=k1");
    expect(t.win.location.href).toBe("http://127.0.0.1:41000/?v=def456#tab=2");
  });

  test("reload replaces the location with /?v=", () => {
    const t = setup();
    t.sock().open();
    t.sock().receive({ t: "reload", rev: "def456" });
    expect(t.replaced).toEqual(["/?v=def456"]);
  });

  test("snapshot request is answered with the page text and the id", () => {
    const t = setup(undefined, "<h1>Hi</h1><button>Go</button>");
    t.sock().open();
    t.sock().receive({ t: "snapshot", id: 7 });
    expect(t.sock().msgs().at(-1)).toEqual({
      t: "snapshot",
      id: 7,
      text: 'heading "Hi" level=1\nbutton "Go"',
    });
  });
});

describe("connection", () => {
  test("messages sent while disconnected are delivered after reconnect, after hello", () => {
    const t = setup();
    t.console.log("early");
    expect(t.sock().sent).toHaveLength(0);
    t.sock().open();
    const first = t.sock();
    expect(first.msgs().map((m) => m.t)).toEqual(["hello", "log", "data.sync"]);
    first.drop();
    t.console.log("while down");
    t.console.log("while down 2");
    expect(FakeSocket.all).toHaveLength(1);
    t.timers.shift()?.(); // backoff elapsed
    expect(FakeSocket.all).toHaveLength(2);
    t.sock().open();
    const second = t.sock().msgs();
    expect(second.map((m) => m.t)).toEqual(["hello", "log", "log", "data.sync"]);
    expect(second.slice(1, 3).map((m) => m.text)).toEqual(["while down", "while down 2"]);
  });

  test("the queue is bounded, dropping the oldest", () => {
    const t = setup();
    for (let i = 0; i < 300; i++) t.console.log(`m${i}`);
    t.sock().open();
    const logs = t
      .sock()
      .msgs()
      .filter((m) => m.t === "log");
    expect(logs).toHaveLength(200);
    expect(logs[0]?.text).toBe("m100");
  });
});

describe("state", () => {
  test("round-trips JSON and survives a corrupt value", () => {
    const t = setup();
    const state = (
      t.win as unknown as {
        __magic: { state: { get(k: string): unknown; set(k: string, v: unknown): void } };
      }
    ).__magic.state;
    expect(state.get("missing")).toBeUndefined();
    state.set("todos", { items: [1, "two"], done: false });
    expect(state.get("todos")).toEqual({ items: [1, "two"], done: false });
    expect(t.win.localStorage.getItem("magic:state:todos")).toBe('{"items":[1,"two"],"done":false}');
    t.win.localStorage.setItem("magic:state:bad", "{not json");
    expect(state.get("bad")).toBeUndefined();
    state.set("todos", undefined);
    expect(state.get("todos")).toBeUndefined();
  });
});
