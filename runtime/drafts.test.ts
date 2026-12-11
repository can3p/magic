import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { useState } from "preact/hooks";
import type { CoreToRuntime } from "../core/contracts.ts";
import { type Env, install, type SocketLike } from "./runtime.ts";

class Sock implements SocketLike {
  static last: Sock;
  sent: string[] = [];
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onmessage: SocketLike["onmessage"] = null;
  constructor(public url: string) {
    Sock.last = this;
  }
  send(d: string) {
    this.sent.push(d);
  }
  close() {}
  receive(msg: CoreToRuntime) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  swapped() {
    return this.sent.map((s) => JSON.parse(s)).filter((m) => m.t === "swapped");
  }
}

const until = async (fn: () => unknown, ms = 1500) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
const tick = () => new Promise((r) => setTimeout(r, 20));

// Components shaped like sdk/ui.tsx: a label wrapping a controlled field.
// biome-ignore lint/suspicious/noExplicitAny: fake SDK
type A = any;
const Field = (label: string, input: A) => h("label", null, h("span", null, label), input);
const TextInput = (p: A) =>
  Field(
    p.label,
    h("input", {
      type: p.type ?? "text",
      value: p.value,
      onInput: (e: A) => p.onChange(e.currentTarget.value),
    }),
  );
const TextArea = (p: A) =>
  Field(p.label, h("textarea", { value: p.value, onInput: (e: A) => p.onChange(e.currentTarget.value) }));
const Checkbox = (p: A) =>
  Field(
    p.label,
    h("input", {
      type: "checkbox",
      checked: p.checked,
      onChange: (e: A) => p.onChange(e.currentTarget.checked),
    }),
  );
const Select = (p: A) =>
  Field(
    p.label,
    h(
      "select",
      { value: p.value, onChange: (e: A) => p.onChange(e.currentTarget.value) },
      p.options.map((o: string) => h("option", { value: o }, o)),
    ),
  );

type Saved = Record<string, unknown>;
function setup(saved: Saved, gate?: () => Promise<void>) {
  const win = new Window({
    url: "http://127.0.0.1:41000/?v=r1",
    settings: { disableIframePageLoading: true },
  });
  (globalThis as A).document = win.document;
  const root = win.document.body;
  let gen = 0;
  const App = (props: { version: number }) => {
    const [title, setTitle] = useState("");
    const [notes, setNotes] = useState("");
    const [done, setDone] = useState(false);
    const [prio, setPrio] = useState("low");
    const [pw, setPw] = useState("");
    return h(
      "div",
      null,
      h("h1", null, `v${props.version}`),
      props.version === 1 && h(TextInput as A, { label: "Legacy", value: "", onChange() {} }),
      h(TextInput as A, {
        label: props.version === 3 ? "Heading" : "Title",
        value: title,
        onChange: setTitle,
      }),
      h(TextArea as A, { label: "Notes", value: notes, onChange: setNotes }),
      h(Checkbox as A, { label: "Done", checked: done, onChange: setDone }),
      h(Select as A, { label: "Priority", value: prio, options: ["low", "high"], onChange: setPrio }),
      h(TextInput as A, { label: "Secret", type: "password", value: pw, onChange: setPw }),
      h(
        "button",
        { type: "button", onClick: () => Object.assign(saved, { title, notes, done, prio, pw }) },
        "Save",
      ),
    );
  };
  const importModule = async () => {
    gen++;
    const version = gen;
    render(h(App, { version }), root as A);
    (win as A).__magic.onDispose(() => render(null, root as A));
    if (gen > 1) await gate?.();
    return {};
  };
  const env: Env = {
    win: win as A,
    WebSocket: Sock,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } as unknown as Console,
    setTimeout: (fn, ms) => win.setTimeout(fn, ms) as A,
    importModule,
  };
  install(env);
  Sock.last.onopen?.();
  const doc = win.document;
  const q = <T>(sel: string) => doc.querySelector(sel) as unknown as T;
  const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    el.focus();
    el.value = v;
    el.dispatchEvent(new (win as A).Event("input", { bubbles: true }));
  };
  const swap = async (rev: string) => {
    const n = Sock.last.swapped().length;
    Sock.last.receive({ t: "swap", rev, entry: "main.tsx" });
    await until(() => Sock.last.swapped().length === n + 1);
    await tick();
  };
  return { win, doc, q, type, swap, importModule };
}

describe("drafts survive a swap", () => {
  test("typed values return, state agrees, focus and caret are kept; passwords are not restored", async () => {
    const saved: Saved = {};
    const t = setup(saved);
    await t.importModule();
    const title = t.q<HTMLInputElement>("input[type=text]:not([value=x])");
    const all = Array.from(t.doc.querySelectorAll("input[type=text]")) as unknown as HTMLInputElement[];
    const titleEl = all.find((i) => i.closest("label")?.textContent === "Title") as HTMLInputElement;
    expect(title).toBeTruthy();
    t.type(titleEl, "Buy milk");
    t.type(t.q("textarea"), "two\nlines");
    const box = t.q<HTMLInputElement>("input[type=checkbox]");
    box.checked = true;
    box.dispatchEvent(new (t.win as A).Event("change", { bubbles: true }));
    const sel = t.q<HTMLSelectElement>("select");
    sel.value = "high";
    sel.dispatchEvent(new (t.win as A).Event("change", { bubbles: true }));
    t.type(t.q("input[type=password]"), "hunter2");
    titleEl.focus();
    titleEl.setSelectionRange(3, 6);
    await tick();

    await t.swap("r2");

    const now = t.q<HTMLInputElement>("input[type=text]");
    expect(t.q<HTMLElement>("h1").textContent).toBe("v2");
    const titleNow = Array.from(t.doc.querySelectorAll("input[type=text]")).find(
      (i) => i.closest("label")?.textContent === "Title",
    ) as unknown as HTMLInputElement;
    expect(now).toBeTruthy();
    expect(titleNow).not.toBe(titleEl);
    expect(titleNow.value).toBe("Buy milk");
    expect(t.q<HTMLTextAreaElement>("textarea").value).toBe("two\nlines");
    expect(t.q<HTMLInputElement>("input[type=checkbox]").checked).toBe(true);
    expect(t.q<HTMLSelectElement>("select").value).toBe("high");
    expect(t.q<HTMLInputElement>("input[type=password]").value).toBe("");
    expect(t.doc.activeElement as unknown).toBe(titleNow);
    expect([titleNow.selectionStart, titleNow.selectionEnd]).toEqual([3, 6]);

    // the component's state agrees: Save sees the restored values
    t.q<HTMLButtonElement>("button").click();
    expect(saved).toEqual({ title: "Buy milk", notes: "two\nlines", done: true, prio: "high", pw: "" });
  });

  test("a removed or renamed field is skipped, a second field with the same name keeps its index", async () => {
    const saved: Saved = {};
    const t = setup(saved);
    await t.importModule();
    const legacy = Array.from(t.doc.querySelectorAll("input[type=text]")).find(
      (i) => i.closest("label")?.textContent === "Legacy",
    ) as unknown as HTMLInputElement;
    t.type(legacy, "gone");
    const title = Array.from(t.doc.querySelectorAll("input[type=text]")).find(
      (i) => i.closest("label")?.textContent === "Title",
    ) as unknown as HTMLInputElement;
    t.type(title, "kept?");
    await t.swap("r2");
    expect(t.doc.body.textContent).not.toContain("Legacy");
    await t.swap("r3"); // Title is renamed to Heading
    const heading = Array.from(t.doc.querySelectorAll("input[type=text]")).find(
      (i) => i.closest("label")?.textContent === "Heading",
    ) as unknown as HTMLInputElement;
    expect(heading.value).toBe("");
    t.q<HTMLButtonElement>("button").click();
    expect(saved.title).toBe("");
  });

  test("a field the user changed while the swap was loading keeps the user's value", async () => {
    const saved: Saved = {};
    let release!: () => void;
    let rendered!: () => void;
    const renderedP = new Promise<void>((r) => (rendered = r));
    const t = setup(saved, () => {
      rendered();
      return new Promise<void>((r) => (release = r));
    });
    await t.importModule();
    const title = () =>
      Array.from(t.doc.querySelectorAll("input[type=text]")).find(
        (i) => i.closest("label")?.textContent === "Title",
      ) as unknown as HTMLInputElement;
    t.type(title(), "old draft");
    await tick();
    Sock.last.receive({ t: "swap", rev: "r2", entry: "main.tsx" });
    await renderedP;
    await tick();
    t.type(title(), "newer"); // typed into the new generation before the swap settles
    release();
    await until(() => Sock.last.swapped().length === 1);
    await tick();
    expect(title().value).toBe("newer");
    t.q<HTMLButtonElement>("button").click();
    expect(saved.title).toBe("newer");
  });
});
