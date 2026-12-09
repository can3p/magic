import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { type ComponentChild, h, render as preactRender } from "preact";
import { LIB_FILES } from "../core/contracts.ts";
import { build } from "./build.ts";
import { Button, Checkbox, List, TextInput } from "./ui.tsx";

// happy-dom is installed as globals for this file only, and removed afterwards.
const GLOBALS = ["window", "document", "Node", "Element", "HTMLElement", "Text", "Event"] as const;
const saved = new Map<string, unknown>();
let win: Window;

beforeAll(() => {
  win = new Window({ url: "http://127.0.0.1:41000/" });
  const g = globalThis as Record<string, unknown>;
  for (const k of GLOBALS) saved.set(k, g[k]);
  Object.assign(g, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Text: win.Text,
    Event: win.Event,
  });
});

afterAll(() => {
  for (const [k, v] of saved) (globalThis as Record<string, unknown>)[k] = v;
  delete (globalThis as { __magic?: unknown }).__magic;
});

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Dispatches a DOM event on an element of the happy-dom window. */
function fire(el: Element, type: string): void {
  el.dispatchEvent(new win.Event(type) as unknown as Event);
}

function mountInto(vnode: ComponentChild): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  preactRender(vnode, root);
  return root;
}

describe("build", () => {
  let out: string;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "magic-sdk-test-"));
    await build(out);
  });

  afterAll(() => {
    rmSync(out, { recursive: true, force: true });
  });

  test("writes every LIB_FILES file", () => {
    const files = [...Object.values(LIB_FILES.imports), LIB_FILES.runtime, LIB_FILES.reference];
    expect(files.filter((f) => !existsSync(join(out, f)))).toEqual([]);
    expect(readFileSync(join(out, LIB_FILES.reference), "utf8")).toBe(
      readFileSync(join(import.meta.dir, "REFERENCE.md"), "utf8"),
    );
  });

  test("the built imports share one preact: their exports are the same bindings", async () => {
    const magic = await import(join(out, LIB_FILES.imports.magic));
    const hooks = await import(join(out, LIB_FILES.imports["preact/hooks"]));
    const signals = await import(join(out, LIB_FILES.imports["@preact/signals"]));
    expect(magic.useState).toBe(hooks.useState);
    expect(magic.signal).toBe(signals.signal);
  });

  test("a component built against the bundle's preact uses the bundle's hooks and signals", async () => {
    // Rendered with the built preact, so a second preact copy would break the hook calls.
    const preact = await import(join(out, LIB_FILES.imports.preact));
    const magic = await import(join(out, LIB_FILES.imports.magic));
    const count = magic.signal(1);
    const Counter = () => {
      const [label] = magic.useState("n");
      return preact.h("p", {}, `${label}=${count.value}`);
    };
    const root = document.createElement("div");
    document.body.append(root);
    preact.render(preact.h(Counter, {}), root);
    expect(root.textContent).toBe("n=1");
    count.value = 2;
    await tick();
    expect(root.textContent).toBe("n=2");
  });

  test("runtime.js has no import or export statements", () => {
    const text = readFileSync(join(out, LIB_FILES.runtime), "utf8");
    expect(/^\s*(import|export)\b/m.test(text)).toBe(false);
  });
});

describe("components", () => {
  test("a labelled text input and a button, with their values and handlers", () => {
    const onChange = mock((_v: string) => {});
    const onClick = mock(() => {});
    const root = mountInto(
      h("div", {}, [
        h(TextInput, { key: "in", label: "Name", value: "Ada", onChange }),
        h(Button, { key: "btn", variant: "primary", onClick }, "Save"),
      ]),
    );
    const input = root.querySelector("input");
    expect(input?.value).toBe("Ada");
    expect(input?.closest("label")?.textContent).toContain("Name");
    const button = root.querySelector("button");
    expect(button?.textContent).toBe("Save");
    expect(button?.getAttribute("type")).toBe("button");
    if (button) fire(button, "click");
    expect(onClick).toHaveBeenCalledTimes(1);
    if (input) {
      input.value = "Grace";
      fire(input, "input");
    }
    expect(onChange).toHaveBeenCalledWith("Grace");
  });

  test("a labelled checkbox reports its checked state", () => {
    const onChange = mock((_c: boolean) => {});
    const root = mountInto(h(Checkbox, { label: "Done", checked: false, onChange }));
    const box = root.querySelector("input[type=checkbox]") as HTMLInputElement | null;
    expect(box?.closest("label")?.textContent).toContain("Done");
    if (box) {
      box.checked = true;
      fire(box, "change");
    }
    expect(onChange).toHaveBeenCalledWith(true);
  });

  test("List shows its empty state, then one li per item", () => {
    const none: string[] = [];
    const empty = mountInto(
      h(List, { items: none, render: (s: unknown) => String(s), empty: "Nothing yet" }),
    );
    expect(empty.textContent).toBe("Nothing yet");
    expect(empty.querySelector("ul")).toBeNull();
    const full = mountInto(h(List, { items: ["a", "b"], render: (s: unknown) => String(s) }));
    expect(full.querySelectorAll("li").length).toBe(2);
  });
});

describe("store", () => {
  test("persists through globalThis.__magic.state and loads a saved value", async () => {
    const values = new Map<string, unknown>([["sdk-test.saved", 7]]);
    (globalThis as { __magic?: unknown }).__magic = {
      reportError: () => {},
      state: { get: (k: string) => values.get(k), set: (k: string, v: unknown) => values.set(k, v) },
    };
    const { store } = await import("./store.ts");
    const s = store("sdk-test.saved", 0);
    expect(s.value).toBe(7);
    s.value = 9;
    expect(values.get("sdk-test.saved")).toBe(9);
    const fresh = store("sdk-test.fresh", "x");
    expect(fresh.value).toBe("x");
    expect(values.get("sdk-test.fresh")).toBe("x");
    expect(store("sdk-test.saved", 0)).toBe(s);
  });

  test("falls back to memory without the runtime", async () => {
    delete (globalThis as { __magic?: unknown }).__magic;
    const { store } = await import("./store.ts");
    const s = store("sdk-test.memory", 1);
    s.value = 2;
    expect(s.value).toBe(2);
  });
});

/** Unmounts whatever an earlier test rendered: a boundary that failed keeps its state on a re-render. */
function resetPage(): void {
  preactRender(null, document.body);
  document.body.innerHTML = "";
}

describe("render", () => {
  test("a render error is reported with source render and an alert is shown", async () => {
    const reportError = mock((_e: unknown, _source: string) => {});
    (globalThis as { __magic?: unknown }).__magic = {
      reportError,
      state: { get: () => undefined, set: () => {} },
    };
    resetPage();
    const { render } = await import("./index.tsx");
    const boom = new Error("boom");
    const Broken = () => {
      throw boom;
    };
    render(Broken);
    expect(reportError).toHaveBeenCalledWith(boom, "render");
    await tick();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("hit an error");
  });

  test("the stylesheet is injected once", async () => {
    resetPage();
    const { render } = await import("./index.tsx");
    const Ok = () => h("p", {}, "ok");
    render(Ok);
    render(Ok);
    await tick();
    expect(document.querySelectorAll("#magic-sdk-style").length).toBe(1);
    expect(document.body.textContent).toContain("ok");
  });
});
