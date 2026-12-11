// The M1 loop end to end: a real MCP client through `magic mcp`, the real core, and a browser page per
// app window standing in for the host. Tests run in order and share one core.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Agent,
  Core,
  makeSandbox,
  pickBrowser,
  removeSandbox,
  type Sandbox,
  TestHost,
  waitFor,
} from "./harness.ts";

const POMODORO = join(import.meta.dir, "../../examples/pomodoro");
const pomodoroFiles = () =>
  readdirSync(POMODORO)
    .filter((f) => f !== "app.json")
    .map((f) => ({ path: f, content: readFileSync(join(POMODORO, f), "utf8") }));

let sb: Sandbox;
let host: TestHost;
let core: Core;
let agent: Agent;

async function startCore(): Promise<void> {
  const browser = await pickBrowser();
  host = new TestHost(browser, sb.browsers);
  core = new Core(sb, host);
  await core.ready();
  agent = await Agent.connect(sb);
}

async function stopCore(): Promise<void> {
  await agent.close().catch(() => {});
  await host.closeAll();
  await core.shutdown();
}

const logs = async (name: string, after?: number) =>
  (await agent.call("app_logs", { name, ...(after !== undefined && { after }) })).entries;

beforeAll(async () => {
  sb = await makeSandbox();
  await startCore();
}, 60000);

afterAll(async () => {
  await agent?.close().catch(() => {});
  await host?.closeAll().catch(() => {});
  core?.kill();
  if (sb) removeSandbox(sb);
}, 30000);

let firstRev = "";
let firstSnapshot = "";

describe("create, write, revert", () => {
  test("app_create opens a window with the app's snapshot, fast; app_list shows it open", async () => {
    const t0 = Date.now();
    const r = await agent.call("app_create", { name: "pomodoro", title: "Pomodoro", files: pomodoroFiles() });
    expect(Date.now() - t0).toBeLessThan(10000);
    expect(r.errors).toEqual([]);
    expect(r.open).toBe(true);
    expect(r.snapshot).toContain('heading "Pomodoro"');
    expect(r.snapshot).toContain('button "Start"');
    firstRev = r.rev;
    firstSnapshot = r.snapshot ?? "";
    const list = await agent.call("app_list", {});
    expect(list.apps).toEqual([{ name: "pomodoro", title: "Pomodoro", open: true, rev: firstRev }]);
  }, 30000);

  test("app_write patch swaps the window in place and the snapshot shows the change", async () => {
    const page = await host.page("pomodoro");
    await page.evaluate(() => {
      (globalThis as { marker?: number }).marker = 1;
    });
    const r = await agent.call("app_write", {
      name: "pomodoro",
      patches: [{ path: "main.tsx", old: "Pomodoro", new: "Tomato" }],
    });
    expect(r.saved).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.rev).not.toBe(firstRev);
    expect(r.snapshot).toContain('heading "Tomato"');
    expect(r.snapshot).not.toContain('heading "Pomodoro"');
    expect(r.verified).toBe(true);
    // Swapped in place, not reloaded: our marker on the page is still there.
    expect(await page.evaluate(() => (globalThis as { marker?: number }).marker)).toBe(1);
  });

  test("a transpile error saves nothing: saved false, same rev, same page", async () => {
    const before = await agent.call("app_list", {});
    const snapBefore = (await agent.call("app_snapshot", { name: "pomodoro" })).snapshot;
    const page = await host.page("pomodoro");
    const urlBefore = page.url();
    const r = await agent.call("app_write", {
      name: "pomodoro",
      files: [{ path: "broken.tsx", content: "export const x = <div>;" }],
    });
    expect(r.saved).toBe(false);
    expect(r.errors.some((e) => e.kind === "transpile" && e.path === "broken.tsx")).toBe(true);
    expect(r.rev).toBe(before.apps[0]?.rev ?? "");
    expect((await agent.call("app_list", {})).apps[0]?.rev).toBe(r.rev);
    expect((await agent.call("app_snapshot", { name: "pomodoro" })).snapshot).toBe(snapBefore);
    expect(page.url()).toBe(urlBefore);
    const files = await agent.call("app_read", { name: "pomodoro" });
    expect(files.files.map((f) => f.path)).not.toContain("broken.tsx");
  });

  test("app_revert to the first rev restores the first snapshot", async () => {
    const r = await agent.call("app_revert", { name: "pomodoro", rev: firstRev });
    expect(r.errors).toEqual([]);
    expect(r.rev).not.toBe(firstRev); // a new commit, history is not rewritten
    expect(r.snapshot).toBe(firstSnapshot);
    expect(r.snapshot).toContain('heading "Pomodoro"');
  });
});

describe("state survives", () => {
  test("store() state survives closing and reopening the window", async () => {
    const page = await host.page("pomodoro");
    await page.getByLabel("Working on").fill("write docs");
    await waitFor("state saved", async () =>
      (await agent.call("app_snapshot", { name: "pomodoro" })).snapshot?.includes("write docs"),
    );
    await host.close("pomodoro");
    await waitFor("app closed", async () => (await agent.call("app_list", {})).apps[0]?.open === false);
    const r = await agent.call("app_open", { name: "pomodoro" });
    expect(r.open).toBe(true);
    expect(r.snapshot).toContain("write docs");
  }, 30000);

  test("a full core restart keeps the port, the app and its state", async () => {
    const portBefore = (await host.page("pomodoro")).url().match(/:(\d+)\//)?.[1];
    expect(portBefore).toBeDefined();
    const revBefore = (await agent.call("app_list", {})).apps[0]?.rev;
    await stopCore();
    await startCore();
    const list = await agent.call("app_list", {});
    expect(list.apps).toEqual([{ name: "pomodoro", title: "Pomodoro", open: false, rev: revBefore ?? "" }]);
    const r = await agent.call("app_open", { name: "pomodoro" });
    expect(r.open).toBe(true);
    expect(r.snapshot).toContain("write docs");
    expect((await host.page("pomodoro")).url()).toContain(`:${portBefore}/`);
  }, 60000);
});

describe("errors and logs", () => {
  test("console.log output shows in app_logs with increasing seq and after= filtering", async () => {
    const r = await agent.call("app_write", {
      name: "pomodoro",
      files: [
        {
          path: "main.tsx",
          content: `import { render, Heading } from "magic";
console.log("hello one");
console.warn("hello two");
render(() => <Heading>Logs</Heading>);
`,
        },
      ],
    });
    expect(r.saved).toBe(true);
    expect(r.errors).toEqual([]);
    const entries = await logs("pomodoro");
    const one = entries.find((e) => e.text === "hello one");
    const two = entries.find((e) => e.text === "hello two");
    expect(one?.level).toBe("log");
    expect(two?.level).toBe("warn");
    expect(two?.seq).toBeGreaterThan(one?.seq ?? Infinity);
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i]?.seq).toBeGreaterThan(entries[i - 1]?.seq ?? Infinity);
    }
    const after = await logs("pomodoro", one?.seq);
    expect(after.map((e) => e.text)).toContain("hello two");
    expect(after.map((e) => e.text)).not.toContain("hello one");
    expect(await logs("pomodoro", entries[entries.length - 1]?.seq)).toEqual([]);
  });

  test("a render-time throw is kept out: not saved, a render error, the app keeps its version", async () => {
    const r = await agent.call("app_write", {
      name: "pomodoro",
      files: [
        {
          path: "main.tsx",
          content: `import { render } from "magic";
function Bad(): never { throw new Error("render boom"); }
render(() => <Bad />);
`,
        },
      ],
    });
    expect(r.saved).toBe(false);
    expect(r.errors.some((e) => e.kind === "render" && e.message.includes("render boom"))).toBe(true);
    expect(r.snapshot ?? "").not.toContain("render boom");
    const entries = await logs("pomodoro");
    expect(entries.some((e) => e.level === "warn" && e.text.includes("render boom"))).toBe(true);
  });

  test("a throw from a button handler shows up in app_logs as a window error", async () => {
    const r = await agent.call("app_write", {
      name: "pomodoro",
      files: [
        {
          path: "main.tsx",
          content: `import { render, Button } from "magic";
render(() => <Button onClick={() => { throw new Error("click boom"); }}>Go</Button>);
`,
        },
      ],
    });
    expect(r.errors).toEqual([]);
    const last = (await logs("pomodoro")).at(-1)?.seq ?? 0;
    await (await host.page("pomodoro")).getByRole("button", { name: "Go" }).click();
    const entry = await waitFor("handler error in logs", async () =>
      (await logs("pomodoro", last)).find((e) => e.text.includes("click boom")),
    );
    expect(entry.level).toBe("error");
    expect(entry.text.startsWith("window:")).toBe(true);
  });
});

describe("isolation and closed apps", () => {
  test("a page of app A can neither open app B's /__magic/ws nor read B's files", async () => {
    await agent.call("app_create", {
      name: "other",
      title: "Other",
      files: [
        {
          path: "main.tsx",
          content: `import { render, Heading } from "magic";\nrender(() => <Heading>Secret</Heading>);\n`,
        },
      ],
    });
    const b = (await host.page("other")).url();
    const bOrigin = new URL(b).origin;
    const a = await host.page("pomodoro");
    const wsOutcome = await a.evaluate(
      (origin) =>
        new Promise<string>((resolve) => {
          // The CSP blocks it: WebKit throws at once, Chromium fails the connection; the server also refuses.
          let ws: WebSocket;
          try {
            ws = new WebSocket(`${origin.replace("http", "ws")}/__magic/ws`);
          } catch {
            resolve("refused");
            return;
          }
          ws.onopen = () => resolve("open");
          ws.onerror = () => resolve("refused");
          ws.onclose = () => resolve("refused");
        }),
      bOrigin,
    );
    expect(wsOutcome).toBe("refused");
    const fetched = await a.evaluate(async (origin) => {
      try {
        const res = await fetch(`${origin}/main.tsx`);
        return `read:${await res.text()}`;
      } catch {
        return "failed";
      }
    }, bOrigin);
    expect(fetched).not.toContain("Secret");
    // B itself is unaffected.
    expect((await agent.call("app_snapshot", { name: "other" })).snapshot).toContain("Secret");
  }, 30000);

  test("app_snapshot and app_write on a closed app return open false and open no window", async () => {
    await agent.call("app_create", { name: "quiet", title: "Quiet", open: false });
    const openedBefore = [...host.opened];
    const eventsBefore = core.events.filter((e) => e.event === "window.open").length;
    const snap = await agent.call("app_snapshot", { name: "quiet" });
    expect(snap.open).toBe(false);
    expect(snap.snapshot).toBeUndefined();
    const w = await agent.call("app_write", {
      name: "quiet",
      files: [{ path: "extra.ts", content: "export const x = 1;\n" }],
    });
    expect(w.saved).toBe(true);
    expect(w.open).toBe(false);
    expect(w.snapshot).toBeUndefined();
    expect(core.events.filter((e) => e.event === "window.open").length).toBe(eventsBefore);
    expect(host.opened).toEqual(openedBefore);
    expect(host.isOpen("quiet")).toBe(false);
  }, 30000);
});

describe("drafts", () => {
  test("a swap keeps what was typed into a field held only in component state", async () => {
    const form = (heading: string) =>
      `import { render, TextInput, useState, Heading } from "magic";
export function App() {
  const [note, setNote] = useState("");
  return (<div><Heading>${heading}</Heading><TextInput label="Note" value={note} onChange={setNote} /><p>said: {note}</p></div>);
}
render(App);
`;
    const c = await agent.call("app_create", {
      name: "form",
      title: "Form",
      files: [{ path: "main.tsx", content: form("One") }],
    });
    expect(c.errors).toEqual([]);
    const page = await host.page("form");
    await page.getByLabel("Note").fill("half a thought");
    const r = await agent.call("app_write", {
      name: "form",
      files: [{ path: "main.tsx", content: form("Two") }],
    });
    expect(r.saved).toBe(true);
    expect(r.snapshot).toContain('heading "Two"');
    expect(await page.getByLabel("Note").inputValue()).toBe("half a thought");
    // Back in the app's state, not only the DOM: the render shows it.
    expect(r.snapshot).toContain('text "half a thought"');
    await host.close("form");
  }, 30000);
});
