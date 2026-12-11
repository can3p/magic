// The trip-planner loop (milestone M2) end to end through a real MCP client: ten changes to a running app,
// each keeping the user's data and UI state, changes that must be refused, a revert, a dataset update that
// orphans a mark, a relaunch, then deleting the app and recreating it under the same name. Steps run in
// order and share one core; each step is its own test so a failure names it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import type { ChangeResult, FileWrite, Registry } from "../../core/contracts.ts";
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

const NAME = "trip";
const DATASETS = join(import.meta.dir, "../../fixtures/datasets/monuments");
const dataset = (v: "v1" | "v2"): FileWrite[] =>
  ["dataset.json", "monuments.csv"].map((f) => ({
    path: `data/monuments/${f}`,
    content: readFileSync(join(DATASETS, v, "monuments", f), "utf8"),
  }));

const MAIN = `import { render, Page, Stack, Row, Tabs, TextInput, DateInput, Button, List, Table, Text, Checkbox, store, collection, dataset, query } from "magic";
import { useState } from "preact/hooks";

const trips = collection<{ name: string; start: string; end: string }>("trips");
const visited = collection<{ visited: boolean }>("visited", { of: "monuments" });
dataset("monuments");
const tab = store("trip.tab", "trips");
const draft = store("trip.draft", "");
const monuments = query<{ id: string; name: string; city: string }>("SELECT id, name, city FROM monuments WHERE id IN ('m0001','m0002','m0003','m0024','m0049') ORDER BY id");
const marks = query<{ id: string; name: string | null }>("SELECT v.id AS id, m.name AS name FROM visited v LEFT JOIN monuments m ON m.id = v.id WHERE json_extract(v.doc, '$.visited') = 1 ORDER BY v.id");

function AddTrip() {
  const [name, setName] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  return (
    <Stack>
      <TextInput label="Trip name" value={name} onChange={setName} />
      <DateInput label="Start" value={start} onChange={setStart} />
      <DateInput label="End" value={end} onChange={setEnd} />
      <Button variant="primary" onClick={async () => { await trips.add({ name, start, end }); setName(""); setStart(""); setEnd(""); }}>Add trip</Button>
    </Stack>
  );
}

function MonumentsTab() {
  const seen = new Set(visited.all.value.filter((v) => v.visited).map((v) => v.id));
  return (
    <Stack>
      <List items={monuments.value} render={(m) => <Checkbox label={m.name} checked={seen.has(m.id)} onChange={(c) => visited.put(m.id, { visited: c })} />} />
      <Table columns={[{ key: "name", label: "Name" }, { key: "city", label: "City" }]} rows={monuments.value} />
      <List label="Visited" items={marks.value} render={(m) => <Text>{m.name ?? m.id + " (no longer listed)"}</Text>} empty="Nothing visited yet" />
    </Stack>
  );
}

function App() {
  return (
    <Page title="Trip planner">
      <Stack>
        <Text>{"Trips: " + (trips.all.value.map((t) => t.name + " " + t.start + ".." + t.end).join("; ") || "none")}</Text>
        <Text>{"Visited marks: " + visited.all.value.filter((v) => v.visited).length}</Text>
        <Text>{"Orphans: " + (visited.orphans.value.join(", ") || "none")}</Text>
        <TextInput label="Notes" value={draft.value} onChange={(v) => { draft.value = v; }} />
        <Tabs tabs={[{ id: "trips", label: "Trips" }, { id: "monuments", label: "Monuments" }]} value={tab.value} onChange={(id) => { tab.value = id; }}>
          {tab.value === "trips" ? <AddTrip /> : <MonumentsTab />}
        </Tabs>
      </Stack>
    </Page>
  );
}

render(App);
`;

const CHECKS = `import { checks } from "magic";

export default checks({
  "shows the trip summary": async (t) => {
    await t.see("Trips:");
  },
  "lists monuments": async (t) => {
    await t.click("Monuments");
    await t.see("Sint-Bavokerk");
  },
});
`;

const NOTES = `import { TextInput, store } from "magic";

export function Notes() {
  const draft = store("trip.draft", "");
  return <TextInput label="Notes" value={draft.value} onChange={(v) => { draft.value = v; }} />;
}
`;

const initialFiles = (): FileWrite[] => [
  { path: "main.tsx", content: MAIN },
  { path: "checks.ts", content: CHECKS },
  ...dataset("v1"),
];

let sb: Sandbox;
let host: TestHost;
let core: Core;
let agent: Agent;

async function startCore(): Promise<void> {
  host = new TestHost(await pickBrowser(), sb.browsers);
  core = new Core(sb, host);
  await core.ready();
  agent = await Agent.connect(sb);
}

async function stopCore(): Promise<void> {
  await agent.close().catch(() => {});
  await host.closeAll();
  await core.shutdown();
}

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

// What the page shows now: the h1 and the notes label change as the app is changed.
const ui = { title: "Trip planner", notes: "Notes" };
let page: Page;
let rev = "";
let marked = ["Huis Van Leeuwen", "Veenmonument"];
const markCount = 2;

// biome-ignore lint/performance/useDomNodeTextContent: the rendered text, with line breaks between blocks
const body = (p: Page) => p.evaluate(() => document.body.innerText);

/** The user's data and UI state are all there, in the same page (the marker was set before any change). */
async function expectIntact(): Promise<void> {
  expect(await page.evaluate(() => (globalThis as { marker?: number }).marker)).toBe(1);
  await waitFor(
    "the trip, the marks, the draft and the tab",
    async () => {
      const text = await body(page);
      return (
        text.includes("Lisbon 2026-05-01..2026-05-04") === true ||
        /Lisbon[^\n]*2026-05-01[^\n]*2026-05-04/.test(text)
      );
    },
    5000,
  );
  const text = await body(page);
  expect(text).toMatch(new RegExp(`Visited marks: ${markCount}\\b`));
  expect(await page.getByRole("tab", { name: "Monuments" }).getAttribute("aria-selected")).toBe("true");
  expect(await page.getByRole("tab", { name: "Trips" }).getAttribute("aria-selected")).toBe("false");
  expect(await page.getByLabel(ui.notes).inputValue()).toBe("pack sunscreen");
  expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(ui.title);
  for (const m of marked) expect(await page.getByRole("checkbox", { name: m }).isChecked()).toBe(true);
  expect(await page.getByRole("checkbox", { name: "Sint-Bavokerk" }).isChecked()).toBe(false);
}

/** One saved, verified change that did not reload the page. */
async function change(r: ChangeResult): Promise<void> {
  expect(r.errors).toEqual([]);
  expect(r.saved).toBe(true);
  expect(r.verified).toBe(true);
  expect(r.checks.length).toBe(2);
  expect(r.checks.every((c) => c.ok)).toBe(true);
  expect(r.rev).not.toBe(rev);
  rev = r.rev;
  expect((await agent.call("app_list", {})).apps.find((a) => a.name === NAME)?.rev).toBe(rev);
  await expectIntact();
}

const write = (input: { files?: FileWrite[]; patches?: { path: string; old: string; new: string }[] }) =>
  agent.call("app_write", { name: NAME, ...input });
const patch = (old: string, to: string, path = "main.tsx") => ({ path, old, new: to });

describe("build the trip planner and enter data", () => {
  test("app_create opens the app with its dataset and checks", async () => {
    const r = await agent.call("app_create", { name: NAME, title: "Trip planner", files: initialFiles() });
    expect(r.errors).toEqual([]);
    expect(r.open).toBe(true);
    expect(r.snapshot).toContain("Trips: none");
    expect(r.snapshot).toContain("Visited marks: 0");
    rev = r.rev;
    page = await host.page(NAME);
    await page.evaluate(() => {
      (globalThis as { marker?: number }).marker = 1;
    });
  }, 30000);

  test("enter a trip, mark two monuments, write a draft and select the Monuments tab", async () => {
    await page.getByLabel("Trip name").fill("Lisbon");
    await page.getByLabel("Start").fill("2026-05-01");
    await page.getByLabel("End").fill("2026-05-04");
    await page.getByRole("button", { name: "Add trip" }).click();
    await waitFor("the trip in the summary", async () =>
      (await body(page)).includes("Lisbon 2026-05-01..2026-05-04"),
    );
    await page.getByLabel("Notes").fill("pack sunscreen");
    await page.getByRole("tab", { name: "Monuments" }).click();
    for (const m of marked) {
      await page.getByRole("checkbox", { name: m }).click();
      await waitFor(`${m} marked`, () => page.getByRole("checkbox", { name: m }).isChecked());
    }
    await waitFor("both marks counted", async () => (await body(page)).includes("Visited marks: 2"));
    expect(await body(page)).toContain("Huis Van Leeuwen");
    await expectIntact();
  }, 30000);
});

describe("ten changes while the app is open", () => {
  test("1 rename the heading", async () => {
    const r = await write({ patches: [patch('title="Trip planner"', 'title="Journey planner"')] });
    ui.title = "Journey planner";
    expect(r.snapshot).toContain('heading "Journey planner"');
    await change(r);
  }, 30000);

  test("2 add a Budget field kept in store()", async () => {
    const r = await write({
      patches: [
        patch("Row, Tabs,", "Row, NumberInput, Tabs,"),
        patch(
          'const draft = store("trip.draft", "");',
          'const draft = store("trip.draft", "");\nconst budget = store("trip.budget", 0);',
        ),
        patch(
          '<TextInput label="Notes"',
          '<NumberInput label="Budget" value={budget.value} onChange={(v) => { budget.value = v; }} />\n        <TextInput label="Notes"',
        ),
      ],
    });
    await change(r);
    expect(await page.getByLabel("Budget").inputValue()).toBe("0");
  }, 30000);

  test("3 add a Year column", async () => {
    const r = await write({
      patches: [
        patch("SELECT id, name, city FROM", "SELECT id, name, city, year FROM"),
        patch("city: string }>(", "city: string; year: number }>("),
        patch(
          '{ key: "city", label: "City" }]',
          '{ key: "city", label: "City" }, { key: "year", label: "Year" }]',
        ),
      ],
    });
    await change(r);
    expect(await page.getByRole("columnheader", { name: "Year" }).count()).toBe(1);
  }, 30000);

  test("4 restyle: the table goes in a card", async () => {
    const r = await write({
      patches: [
        patch("Row, NumberInput,", "Row, Card, NumberInput,"),
        patch("<Table columns", '<Card title="Overview"><Table columns'),
        patch("rows={monuments.value} />", "rows={monuments.value} /></Card>"),
      ],
    });
    await change(r);
    expect(await page.getByRole("heading", { name: "Overview" }).count()).toBe(1);
  }, 30000);

  test("5 split the notes input into its own file", async () => {
    const r = await write({
      files: [{ path: "notes.tsx", content: NOTES }],
      patches: [
        patch(
          'import { useState } from "preact/hooks";',
          'import { useState } from "preact/hooks";\nimport { Notes } from "./notes.tsx";',
        ),
        patch('const draft = store("trip.draft", "");\n', ""),
        patch(
          '<TextInput label="Notes" value={draft.value} onChange={(v) => { draft.value = v; }} />',
          "<Notes />",
        ),
      ],
    });
    await change(r);
    expect((await agent.call("app_read", { name: NAME })).files.map((f) => f.path)).toContain("notes.tsx");
  }, 30000);

  test("6 change the label of the notes input, whose draft is kept in store()", async () => {
    const r = await write({ patches: [patch('label="Notes"', 'label="Packing notes"', "notes.tsx")] });
    ui.notes = "Packing notes";
    await change(r);
  }, 30000);

  test("a change that fails to load is refused: not saved, HEAD and the live page unchanged", async () => {
    const before = (await agent.call("app_history", { name: NAME })).entries;
    const files = (await agent.call("app_read", { name: NAME })).files;
    const text = await body(page);
    const r = await write({
      files: [{ path: "boom.tsx", content: 'throw new Error("boom at load");\nexport const x = 1;\n' }],
      patches: [
        patch(
          'import { useState } from "preact/hooks";',
          'import { useState } from "preact/hooks";\nimport "./boom.tsx";',
        ),
      ],
    });
    expect(r.saved).toBe(false);
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.errors.map((e) => e.message).join("\n")).toContain("boom at load");
    expect(r.rev).toBe(rev);
    expect((await agent.call("app_history", { name: NAME })).entries).toEqual(before);
    // The working tree is back at HEAD: no stray file, no patched main.tsx.
    const after = await agent.call("app_read", { name: NAME });
    expect(after.files).toEqual(files);
    expect(after.files.map((f) => f.path)).not.toContain("boom.tsx");
    const main = await agent.call("app_read", { name: NAME, paths: ["main.tsx"] });
    expect(main.files[0]?.content).not.toContain("boom");
    expect(await body(page)).toBe(text);
    await expectIntact();
  }, 30000);

  test("a change whose checks fail is refused: not saved, the failed check is named", async () => {
    const before = (await agent.call("app_history", { name: NAME })).entries;
    const r = await write({ patches: [patch('"Trips: "', '"Journeys: "')] });
    expect(r.saved).toBe(false);
    expect(r.verified).toBe(true);
    expect(r.checks.find((c) => c.name === "shows the trip summary")?.ok).toBe(false);
    expect(r.checks.find((c) => c.name === "lists monuments")?.ok).toBe(true);
    expect(r.errors.some((e) => e.kind === "check" && e.message.includes("shows the trip summary"))).toBe(
      true,
    );
    expect(r.rev).toBe(rev);
    expect((await agent.call("app_history", { name: NAME })).entries).toEqual(before);
    const main = await agent.call("app_read", { name: NAME, paths: ["main.tsx"] });
    expect(main.files[0]?.content).toContain('"Trips: "');
    expect(main.files[0]?.content).not.toContain("Journeys");
    expect(await body(page)).not.toContain("Journeys");
    await expectIntact();
  }, 30000);

  test("7 add a footer note (the refused changes left nothing behind)", async () => {
    const r = await write({
      patches: [patch("</Tabs>", "</Tabs>\n        <Text muted>Data: monuments v1</Text>")],
    });
    expect(r.snapshot).toContain("Data: monuments v1");
    await change(r);
  }, 30000);

  test("8 mute the orphans line", async () => {
    await change(await write({ patches: [patch('<Text>{"Orphans: "', '<Text muted>{"Orphans: "')] }));
  }, 30000);

  test("9 change the trip summary format", async () => {
    const r = await write({
      patches: [patch('t.name + " " + t.start + ".." + t.end', 't.name + ", " + t.start + " to " + t.end')],
    });
    expect(r.snapshot).toContain("Lisbon, 2026-05-01 to 2026-05-04");
    await change(r);
  }, 30000);

  test("10 rename the heading again", async () => {
    const r = await write({ patches: [patch('title="Journey planner"', 'title="Journey planner 10"')] });
    ui.title = "Journey planner 10";
    await change(r);
  }, 30000);
});

describe("revert, dataset update, relaunch", () => {
  test("app_revert to the rev after change 6 swaps in place and touches no data", async () => {
    const history = (await agent.call("app_history", { name: NAME })).entries;
    // Newest first: 10, 9, 8, 7, then 6.
    const target = history[4];
    expect(target?.message).toBeDefined();
    const r = await agent.call("app_revert", { name: NAME, rev: target?.rev ?? "" });
    expect(r.errors).toEqual([]);
    expect(r.saved).toBe(true);
    expect(r.verified).toBe(true);
    expect(r.snapshot).not.toContain("Data: monuments v1");
    expect(r.snapshot).toContain('heading "Journey planner"');
    ui.title = "Journey planner";
    rev = r.rev;
    await expectIntact();
  }, 30000);

  test("a dataset update drops two ids: the mark is kept and reported as an orphan, the other stays", async () => {
    const r = await write({ files: dataset("v2") });
    expect(r.errors).toEqual([]);
    expect(r.saved).toBe(true);
    rev = r.rev;
    await waitFor("orphan reported", async () => (await body(page)).includes("Orphans: m0024"));
    // Both removed ids are gone from the list, but Veenmonument's mark counts and the visited list names it.
    expect(await page.getByRole("checkbox", { name: "Veenmonument" }).count()).toBe(0);
    marked = ["Huis Van Leeuwen"];
    await expectIntact();
    expect(await body(page)).toContain("m0024 (no longer listed)");
    expect(await body(page)).not.toContain("m0049");
  }, 30000);

  test("closing and reopening the window keeps the data and the UI state", async () => {
    await host.close(NAME);
    await waitFor("app closed", async () => (await agent.call("app_list", {})).apps[0]?.open === false);
    const r = await agent.call("app_open", { name: NAME });
    expect(r.open).toBe(true);
    page = await host.page(NAME);
    await page.evaluate(() => {
      (globalThis as { marker?: number }).marker = 1;
    });
    await expectIntact();
    expect(await body(page)).toContain("Orphans: m0024");
  }, 30000);

  test("restarting the core keeps the data and the UI state", async () => {
    await stopCore();
    await startCore();
    const r = await agent.call("app_open", { name: NAME });
    expect(r.open).toBe(true);
    page = await host.page(NAME);
    await page.evaluate(() => {
      (globalThis as { marker?: number }).marker = 1;
    });
    await expectIntact();
    expect(await body(page)).toContain("Orphans: m0024");
  }, 60000);
});

describe("delete and recreate", () => {
  let id = "";
  const dataFile = () => join(sb.dataDir, "apps", id, "user.db");
  const registryId = () =>
    (JSON.parse(readFileSync(join(sb.dataDir, "registry.json"), "utf8")) as Registry).apps[NAME]?.id ?? "";

  test("the user says no: deleted false and everything is intact", async () => {
    id = registryId();
    expect(id).not.toBe("");
    core.confirmMode = "no";
    const r = await agent.call("app_delete", { name: NAME });
    expect(r.deleted).toBe(false);
    expect(core.confirms.length).toBe(1);
    expect(core.deleted()).toEqual([]);
    expect(existsSync(join(sb.appsDir, NAME, "app.json"))).toBe(true);
    expect(existsSync(dataFile())).toBe(true);
    expect(existsSync(sb.trashDir) ? readdirSync(sb.trashDir) : []).toEqual([]);
    expect((await agent.call("app_list", {})).apps.map((a) => a.name)).toEqual([NAME]);
    expect(host.isOpen(NAME)).toBe(true);
    await expectIntact();
  }, 30000);

  test("the user says yes: the folder and the data go to the trash, the app is gone", async () => {
    core.confirmMode = "yes";
    const r = await agent.call("app_delete", { name: NAME });
    expect(r.deleted).toBe(true);
    expect(core.confirms.length).toBe(2);
    const trashed = readdirSync(sb.trashDir);
    expect(trashed.length).toBe(1);
    const dest = join(sb.trashDir, trashed[0] ?? "");
    expect(trashed[0]).toStartWith(`${NAME} (Magic app, deleted `);
    expect(existsSync(join(dest, "app", "app.json"))).toBe(true);
    expect(existsSync(join(dest, "app", "main.tsx"))).toBe(true);
    expect(existsSync(join(dest, "data", "user.db"))).toBe(true);
    expect(existsSync(join(sb.appsDir, NAME))).toBe(false);
    expect(existsSync(dataFile())).toBe(false);
    expect((await agent.call("app_list", {})).apps).toEqual([]);
    await waitFor("app.deleted", () => core.deleted().length === 1);
    expect(core.deleted()[0]).toMatchObject({ name: NAME, id });
    await waitFor("window closed", () => !host.isOpen(NAME));
  }, 30000);

  test("created again under the same name, it starts empty", async () => {
    const r = await agent.call("app_create", { name: NAME, title: "Trip planner", files: initialFiles() });
    expect(r.errors).toEqual([]);
    expect(r.snapshot).toContain("Trips: none");
    expect(r.snapshot).toContain("Visited marks: 0");
    expect(registryId()).not.toBe(id);
    page = await host.page(NAME);
    await waitFor("empty page", async () => (await body(page)).includes("Orphans: none"));
    expect(await body(page)).toContain("Trips: none");
    expect(await page.getByRole("tab", { name: "Trips" }).getAttribute("aria-selected")).toBe("true");
    expect(await page.getByLabel("Notes").inputValue()).toBe("");
    await page.getByRole("tab", { name: "Monuments" }).click();
    expect(await page.getByRole("checkbox", { name: "Huis Van Leeuwen" }).isChecked()).toBe(false);
    expect(await body(page)).toContain("Nothing visited yet");
  }, 30000);
});
