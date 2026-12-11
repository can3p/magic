import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { type ComponentChild, h, render as preactRender } from "preact";
import { type CapTransport, type CheckContext, type GrantStatus, LIB_FILES } from "../core/contracts.ts";
import { build } from "./build.ts";
import { Button, Checkbox, DateInput, Dialog, List, Table, Tabs, TextArea, TextInput } from "./ui.tsx";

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
/** Preact runs effects after paint (rAF or a 100 ms timeout), so tests that use useEffect wait this long. */
const settle = () => new Promise((r) => setTimeout(r, 120));

/** Dispatches a DOM event on an element of the happy-dom window. */
function fire(el: Element, type: string): void {
  el.dispatchEvent(new win.Event(type) as unknown as Event);
}

const mounted: HTMLElement[] = [];

function mountInto(vnode: ComponentChild): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  mounted.push(root);
  preactRender(vnode, root);
  return root;
}

// Unmounts every root a test mounted, so an open Dialog's document listener does not outlive its test.
afterEach(() => {
  for (const root of mounted.splice(0)) {
    preactRender(null, root);
    root.remove();
  }
});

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

  test("TextArea and DateInput are labelled and report their values", () => {
    const onText = mock((_v: string) => {});
    const onDate = mock((_v: string) => {});
    const root = mountInto(
      h("div", {}, [
        h(TextArea, { key: "t", label: "Notes", value: "Hi", onChange: onText }),
        h(DateInput, { key: "d", label: "Start", value: "2026-03-04", onChange: onDate }),
      ]),
    );
    const area = root.querySelector("textarea");
    expect(area?.value).toBe("Hi");
    expect(area?.closest("label")?.textContent).toContain("Notes");
    const date = root.querySelector("input[type=date]") as HTMLInputElement | null;
    expect(date?.value).toBe("2026-03-04");
    expect(date?.closest("label")?.textContent).toContain("Start");
    if (area) {
      area.value = "Bye";
      fire(area, "input");
    }
    expect(onText).toHaveBeenCalledWith("Bye");
    if (date) {
      date.value = "2026-04-01";
      fire(date, "input");
    }
    expect(onDate).toHaveBeenCalledWith("2026-04-01");
  });

  test("Table is a real table: header cells, one row per item in column order, then the empty row", () => {
    const columns = [
      { key: "name", label: "Name" },
      { key: "nights", label: "Nights" },
    ] as const;
    type Stop = { name: string; nights: number };
    const full = mountInto(
      h(Table<Stop>, {
        columns,
        rows: [
          { name: "Lisbon", nights: 3 },
          { name: "Porto", nights: 2 },
        ],
      }),
    );
    expect(full.querySelector("table")).not.toBeNull();
    const heads = [...full.querySelectorAll("thead th")];
    expect(heads.map((th) => th.textContent)).toEqual(["Name", "Nights"]);
    expect(heads.map((th) => th.getAttribute("scope"))).toEqual(["col", "col"]);
    const rows = [...full.querySelectorAll("tbody tr")];
    expect(rows.length).toBe(2);
    expect([...(rows[0]?.querySelectorAll("td") ?? [])].map((td) => td.textContent)).toEqual(["Lisbon", "3"]);

    const empty = mountInto(h(Table<Stop>, { columns, rows: [], empty: "No stops" }));
    expect(empty.querySelectorAll("th").length).toBe(2);
    const emptyCells = empty.querySelectorAll("tbody td");
    expect(emptyCells.length).toBe(1);
    expect(emptyCells[0]?.textContent).toBe("No stops");
    expect(emptyCells[0]?.getAttribute("colspan")).toBe("2");
  });

  test("Tabs: a tablist of tabs with aria-selected, the active child as the tabpanel, clicks report the id", () => {
    const onChange = mock((_id: string) => {});
    const tabs = [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ];
    const root = mountInto(h(Tabs, { tabs, value: "a", onChange }, h("p", {}, "Panel A")));
    expect(root.querySelectorAll("[role=tablist]").length).toBe(1);
    const tabEls = [...root.querySelectorAll("[role=tab]")] as HTMLElement[];
    expect(tabEls.map((t) => t.textContent)).toEqual(["Alpha", "Beta"]);
    expect(tabEls.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    const panel = root.querySelector("[role=tabpanel]") as HTMLElement;
    expect(panel.textContent).toBe("Panel A");
    expect(panel.getAttribute("aria-labelledby")).toBe(tabEls[0]?.id ?? "");
    if (tabEls[1]) fire(tabEls[1], "click");
    expect(onChange).toHaveBeenCalledWith("b");
  });

  test("Tabs shows the child of the value it is given", () => {
    const tabs = [
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ];
    const root = mountInto(h(Tabs, { tabs, value: "a", onChange: () => {} }, h("p", {}, "Panel A")));
    preactRender(h(Tabs, { tabs, value: "b", onChange: () => {} }, h("p", {}, "Panel B")), root);
    const tabEls = [...root.querySelectorAll("[role=tab]")];
    expect(tabEls.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(root.querySelector("[role=tabpanel]")?.textContent).toBe("Panel B");
    expect(root.querySelector("[role=tabpanel]")?.getAttribute("aria-labelledby")).toBe(tabEls[1]?.id);
  });

  test("a closed Dialog renders nothing", () => {
    const root = mountInto(h(Dialog, { open: false, title: "Trip", onClose: () => {} }, "body"));
    expect(root.querySelector("[role=dialog]")).toBeNull();
    expect(root.textContent).toBe("");
  });

  test("an open Dialog is a modal dialog named by its title, holding its children", async () => {
    const root = mountInto(h(Dialog, { open: true, title: "Trip", onClose: () => {} }, h("p", {}, "Body")));
    const dialog = root.querySelector("[role=dialog]");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const labelId = dialog?.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(root.querySelector(`[id="${labelId}"]`)?.textContent).toBe("Trip");
    expect(dialog?.textContent).toContain("Body");
    await settle();
    expect(document.activeElement).toBe(dialog);
  });

  test("Escape closes an open Dialog and no other key does; a closed one never listens", async () => {
    const onClose = mock(() => {});
    const closedClose = mock(() => {});
    mountInto(h(Dialog, { open: false, title: "Closed", onClose: closedClose }, "x"));
    mountInto(h(Dialog, { open: true, title: "Open", onClose }, "x"));
    await settle();
    document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter" }) as unknown as Event);
    expect(onClose).toHaveBeenCalledTimes(0);
    document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(closedClose).toHaveBeenCalledTimes(0);
  });
});

describe("checks", () => {
  test("checks() returns its argument unchanged", async () => {
    const { checks } = await import("./index.tsx");
    const defs = {
      "adds a stop": async (t: CheckContext) => {
        await t.see("Lisbon");
      },
    };
    expect(checks(defs)).toBe(defs);
  });
});

describe("reference", () => {
  // Types cannot be listed at run time, so they are named here by hand.
  const TYPE_EXPORTS = [
    "ButtonVariant",
    "SelectOption",
    "ComponentChildren",
    "ComponentType",
    "Signal",
    "ReadonlySignal",
    "Checks",
    "CheckContext",
    "GrantStatus",
    "GrantState",
    "MapMarker",
    "MapProps",
  ];

  test("REFERENCE.md mentions every export of magic", async () => {
    const magic = await import("./index.tsx");
    const ref = readFileSync(join(import.meta.dir, "REFERENCE.md"), "utf8");
    const names = [...Object.keys(magic), ...TYPE_EXPORTS];
    expect(names.filter((n) => !new RegExp(`\\b${n}\\b`).test(ref))).toEqual([]);
  });

  test("REFERENCE.md stays under 10500 characters (sdk/README.md)", () => {
    const ref = readFileSync(join(import.meta.dir, "REFERENCE.md"), "utf8");
    expect(ref.length).toBeLessThan(10500);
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

describe("capabilities", () => {
  /** A fake runtime caps transport: `set` changes the statuses and sends `cap.changed` to the listener. */
  function fakeCaps(initial: GrantStatus[]) {
    let current = initial;
    let listener: ((g: GrantStatus[]) => void) | undefined;
    const transport = {
      call: async () => null,
      subscribe: () => ({ ready: Promise.resolve(null), close() {} }),
      status: () => current,
      onStatus(fn: (g: GrantStatus[]) => void) {
        listener = fn;
        return () => {
          listener = undefined;
        };
      },
    };
    return {
      transport: transport as unknown as CapTransport,
      set(next: GrantStatus[]) {
        current = next;
        listener?.(next);
      },
    };
  }

  const item = (driver: GrantStatus["driver"], name: string, state: GrantStatus["state"]): GrantStatus => ({
    driver,
    item: name,
    text: `Use ${name}`,
    sensitive: false,
    state,
  });

  const useCaps = (transport: CapTransport) => {
    (globalThis as { __magic?: unknown }).__magic = { reportError: () => {}, caps: transport };
  };

  test("granted() is true only for an allowed item of that driver, or any allowed item of it", async () => {
    const fake = fakeCaps([
      item("net", "api.test", "allowed"),
      item("files", "/d/x", "pending"),
      item("notifications", "notifications", "denied"),
    ]);
    useCaps(fake.transport);
    const { granted, capabilities } = await import("./index.tsx");
    expect(granted("net")).toBe(true);
    expect(granted("net", "api.test")).toBe(true);
    expect(granted("net", "other.test")).toBe(false);
    expect(granted("files")).toBe(false);
    expect(granted("files", "/d/x")).toBe(false);
    expect(granted("notifications")).toBe(false);
    expect(capabilities().map((g) => g.state)).toEqual(["allowed", "pending", "denied"]);
  });

  test("a status change re-renders a component that reads granted()", async () => {
    const fake = fakeCaps([item("files", "/d/x", "pending")]);
    useCaps(fake.transport);
    const { granted } = await import("./index.tsx");
    const Reader = () => h("p", {}, granted("files", "/d/x") ? "reading" : "waiting");
    const root = mountInto(h(Reader, {}));
    expect(root.textContent).toBe("waiting");
    fake.set([item("files", "/d/x", "allowed")]);
    await tick();
    expect(root.textContent).toBe("reading");
    fake.set([item("files", "/d/x", "denied")]);
    await tick();
    expect(root.textContent).toBe("waiting");
  });

  test("capabilities() follows the transport it is given", async () => {
    const first = fakeCaps([item("net", "a.test", "allowed")]);
    useCaps(first.transport);
    const { granted, capabilities } = await import("./index.tsx");
    expect(granted("net", "a.test")).toBe(true);
    const second = fakeCaps([item("net", "b.test", "pending")]);
    useCaps(second.transport);
    expect(granted("net", "a.test")).toBe(false);
    expect(capabilities().map((g) => g.item)).toEqual(["b.test"]);
    second.set([item("net", "b.test", "allowed")]);
    expect(granted("net", "b.test")).toBe(true);
  });

  test("without the runtime, capabilities() and granted() throw", async () => {
    delete (globalThis as { __magic?: unknown }).__magic;
    const { granted, capabilities } = await import("./index.tsx");
    expect(() => capabilities()).toThrow("not available");
    expect(() => granted("net")).toThrow("not available");
  });
});
