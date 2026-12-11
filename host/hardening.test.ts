// The host's own hardening of app windows (WebRTC removal) and of the core's spawn environment.
import { describe, expect, test } from "bun:test";
import { HARDEN_SCRIPT } from "../core/contracts.ts";
import { coreEnv, WEBRTC_APIS, WEBRTC_PRELOAD } from "./hardening.ts";

/**
 * A fake window with its own DOM classes (its own realm), just enough of the DOM for the script: iframes
 * get a browsing context (another fake window, with WebRTC) once connected, reachable as contentWindow,
 * contentDocument and window[i], like an about:blank frame in WebKit. Only "<iframe>" is parsed from HTML.
 * `insert` is appendChild as it was before the script ran: a path the script does not hook. `load` fires a
 * load event at a frame the way the DOM does: capturing listeners on the document first, then the frame's.
 */
type Win = Record<string | number, unknown> & {
  document: FakeDoc;
  Node: { prototype: Record<string, (...a: unknown[]) => unknown> };
};
type FakeNode = {
  kids: FakeNode[];
  parent: FakeNode | null;
  ownerDocument: FakeDoc | null;
  nodeType: number;
  listeners: Record<string, ((e: unknown) => void)[]>;
} & Record<string, unknown>;
type FakeDoc = FakeNode & { body: FakeNode; defaultView: Win; createElement(t: string): FakeNode };
function fakeWindow(): {
  w: Win;
  doc: FakeDoc;
  insert: (p: unknown, n: unknown) => unknown;
  load: (f: unknown) => void;
} {
  const ins = (p: FakeNode, n: FakeNode, ref: FakeNode | null) => {
    const i = ref ? p.kids.indexOf(ref) : -1;
    p.kids.splice(i < 0 ? p.kids.length : i, 0, n);
    n.parent = p;
    return n;
  };
  const parse = (doc: FakeDoc, html: string) =>
    (html.match(/<iframe/g) ?? []).map(() => doc.createElement("iframe"));
  class Node {
    kids: FakeNode[] = [];
    parent: FakeNode | null = null;
    nodeType = 1;
    listeners: Record<string, ((e: unknown) => void)[]> = {};
    constructor(public ownerDocument: FakeDoc | null) {}
    appendChild(n: FakeNode) {
      return ins(this as never, n, null);
    }
    insertBefore(n: FakeNode, r: FakeNode | null) {
      return ins(this as never, n, r);
    }
    replaceChild(n: FakeNode, o: FakeNode) {
      ins(this as never, n, o);
      this.kids.splice(this.kids.indexOf(o), 1);
      return o;
    }
    addEventListener(t: string, f: (e: unknown) => void) {
      this.listeners[t] = [...(this.listeners[t] ?? []), f];
    }
    get isConnected(): boolean {
      return this.nodeType === 9 || !!this.parent?.isConnected;
    }
  }
  class Element extends Node {
    append(...ns: FakeNode[]) {
      for (const n of ns) ins(this as never, n, null);
    }
    set innerHTML(html: string) {
      this.kids = [];
      for (const n of parse(this.ownerDocument as FakeDoc, html)) ins(this as never, n, null);
    }
    insertAdjacentHTML(_: string, html: string) {
      for (const n of parse(this.ownerDocument as FakeDoc, html)) ins(this as never, n, null);
    }
  }
  const kids = new WeakMap<object, Win>();
  class HTMLIFrameElement extends Element {
    get contentWindow(): Win | null {
      if (!this.isConnected) return null;
      if (!kids.has(this)) kids.set(this, fakeWindow().w);
      return kids.get(this) as Win;
    }
    get contentDocument() {
      return this.contentWindow?.document ?? null;
    }
  }
  class Document extends Node {
    override nodeType = 9;
    body = new Element(this as never);
    defaultView = w;
    constructor() {
      super(null);
      ins(this as never, this.body as never, null);
    }
    createElement(t: string) {
      return t === "iframe" ? new HTMLIFrameElement(this as never) : new Element(this as never);
    }
    write(html: string) {
      for (const n of parse(this as never, html)) ins(this.body as never, n, null);
    }
  }
  const w = { Node, Element, HTMLIFrameElement, Document } as unknown as Win;
  for (const n of WEBRTC_APIS) w[n] = class {};
  const doc = new Document() as unknown as FakeDoc;
  w.document = doc;
  const rawWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow")?.get;
  const frames = () => {
    const out: FakeNode[] = [];
    const walk = (n: FakeNode) => {
      if (n instanceof HTMLIFrameElement) out.push(n as never);
      for (const k of n.kids) walk(k);
    };
    walk(doc);
    return out.map((f) => rawWindow?.call(f));
  };
  Object.defineProperty(w, "length", { get: () => frames().length });
  for (let i = 0; i < 4; i++) Object.defineProperty(w, i, { get: () => frames()[i] });
  const insert = Node.prototype.appendChild;
  const load = (f: unknown) => {
    for (const l of doc.listeners.load ?? []) l({ target: f });
    for (const l of (f as FakeNode).listeners.load ?? []) l({ target: f });
  };
  return { w, doc, insert: (p, n) => insert.call(p as never, n as never), load };
}
const page = fakeWindow;
const run = (w: object) => new Function("window", HARDEN_SCRIPT)(w);
const stripped = (w: unknown) => {
  const win = w as Record<string, unknown> | null;
  return !!win && WEBRTC_APIS.every((n) => typeof win[n] === "undefined");
};

describe("the hardening script", () => {
  const el = (d: FakeDoc) => d.createElement("iframe");
  const call = (o: unknown, m: string, ...a: unknown[]) =>
    (o as Record<string, (...x: unknown[]) => unknown>)[m]?.(...a);
  test("the host preloads the same script the core puts first in every page", () => {
    expect(WEBRTC_PRELOAD).toBe(HARDEN_SCRIPT);
    for (const n of WEBRTC_APIS) expect(HARDEN_SCRIPT).toContain(`"${n}"`);
  });
  test("removes every WebRTC API from the window, and they cannot be put back", () => {
    const { w } = page();
    w.fetch = () => 1;
    run(w);
    expect(stripped(w)).toBe(true);
    expect(() => {
      w.RTCPeerConnection = class {};
    }).toThrow();
    expect(typeof w.RTCPeerConnection).toBe("undefined");
    expect(typeof w.fetch).toBe("function");
  });
  test("survives a window where an API is already missing", () => {
    const { w } = page();
    delete w.RTCDataChannel;
    expect(() => run(w)).not.toThrow();
    expect(typeof w.RTCPeerConnection).toBe("undefined");
  });
  test("without the script, an appended iframe keeps WebRTC (the fake is faithful)", () => {
    const { w, doc } = page();
    call(doc.body, "appendChild", el(doc));
    expect(stripped(w[0])).toBe(false);
  });
  test("an iframe the page appends has no WebRTC, through frames[0] and contentWindow", () => {
    const { w, doc } = page();
    run(w);
    const f = el(doc);
    call(doc.body, "appendChild", f);
    expect(stripped(w[0])).toBe(true);
    expect(stripped(f.contentWindow)).toBe(true);
  });
  const ways: [string, (d: FakeDoc) => void][] = [
    ["insertBefore", (d) => call(d.body, "insertBefore", el(d), null)],
    ["append", (d) => call(d.body, "append", el(d))],
    [
      "innerHTML",
      (d) => {
        d.body.innerHTML = "<iframe></iframe>";
      },
    ],
    ["insertAdjacentHTML", (d) => call(d.body, "insertAdjacentHTML", "beforeend", "<iframe></iframe>")],
    ["document.write", (d) => call(d, "write", "<iframe></iframe>")],
    [
      "replaceChild",
      (d) => {
        const p = d.createElement("p");
        call(d.body, "appendChild", p);
        call(d.body, "replaceChild", el(d), p);
      },
    ],
  ];
  for (const [how, put] of ways)
    test(`an iframe added with ${how} has no WebRTC through frames[0]`, () => {
      const { w, doc } = page();
      run(w);
      put(doc);
      expect(stripped(w[0])).toBe(true);
    });
  test("a frame's own DOM methods are hooked too, so they cannot be borrowed to add an unstripped frame", () => {
    const { w, doc } = page();
    run(w);
    const a = el(doc);
    call(doc.body, "appendChild", a);
    const child = a.contentWindow as Win;
    expect(child.Node).not.toBe(w.Node);
    child.Node.prototype.appendChild?.call(doc.body, el(doc));
    expect(stripped(w[1])).toBe(true);
  });
  test("contentWindow and contentDocument strip a frame added by a path the script does not hook", () => {
    const { w, doc, insert } = page();
    run(w);
    const f = el(doc);
    insert(doc.body, f);
    expect(stripped(w[0])).toBe(false);
    expect(stripped((f.contentDocument as FakeDoc).defaultView)).toBe(true);
    const g = el(doc);
    insert(doc.body, g);
    expect(stripped(g.contentWindow)).toBe(true);
  });
  test("a frame's load event finds it stripped, even from a listener on the frame", () => {
    const { w, doc, insert, load } = page();
    run(w);
    const f = el(doc);
    let seen: unknown;
    call(f, "addEventListener", "load", () => {
      seen = w[0];
    });
    insert(doc.body, f);
    load(f);
    expect(stripped(seen)).toBe(true);
  });
  test("running it twice (host preload, then the page's first script) hooks once", () => {
    const { w } = page();
    run(w);
    const hooked = w.Node.prototype.appendChild;
    run(w);
    expect(w.Node.prototype.appendChild).toBe(hooked);
  });
});

describe("coreEnv", () => {
  const env = {
    HOME: "/h",
    PATH: "/bin",
    TMPDIR: "/t",
    LANG: "C",
    MAGIC_DATA_DIR: "/evil",
    MAGIC_APPS_DIR: "/evil",
    BUN_OPTIONS: "--preload /evil.js",
    BUN_CONFIG_X: "1",
    NODE_OPTIONS: "--require /evil.js",
    MAGIC_HOST_REPORT: "1",
  };
  test("a release build drops MAGIC_*, BUN_* and NODE_OPTIONS and keeps the rest", () => {
    const e = coreEnv(env, false, { MAGIC_LIB_DIR: "/lib" });
    expect(e).toEqual({ HOME: "/h", PATH: "/bin", TMPDIR: "/t", LANG: "C", MAGIC_LIB_DIR: "/lib" });
  });
  test("a CI build keeps the environment", () => {
    const e = coreEnv(env, true, { MAGIC_LIB_DIR: "/lib" });
    expect(e.MAGIC_DATA_DIR).toBe("/evil");
    expect(e.BUN_OPTIONS).toBe("--preload /evil.js");
    expect(e.MAGIC_LIB_DIR).toBe("/lib");
  });
  test("the host's own values win over the inherited ones", () => {
    expect(coreEnv({ MAGIC_LIB_DIR: "/x" }, true, { MAGIC_LIB_DIR: "/lib" }).MAGIC_LIB_DIR).toBe("/lib");
  });
});

describe("host-mac.yml", () => {
  test("probes WebRTC in an app page, a loaded iframe and a fresh about:blank one, and records all three", async () => {
    const yml = await Bun.file(`${import.meta.dir}/../.github/workflows/host-mac.yml`).text();
    expect(yml).toContain("typeof RTCPeerConnection");
    expect(yml).toContain("f.contentWindow.RTCPeerConnection");
    expect(yml).toContain("typeof frames[frames.length - 1].RTCPeerConnection");
    expect(yml).toContain("webrtcRemovedInPage: $webrtcPage");
    expect(yml).toContain("webrtcRemovedInIframe: $webrtcFrame");
    expect(yml).toContain("webrtcRemovedInBlankFrame: $webrtcBlank");
    expect(yml).toContain("for f in webrtc-page webrtc-frame webrtc-blank; do");
    expect(yml).toContain('cat "$OUT/$f.json" "$OUT/$f.err"');
  });
});
