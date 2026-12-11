// The fake driver: scripted MCP calls that build tiny apps which pass the evals' checks. It lets CI
// cover the harness, the recorder and the checks without a model.
import { toolCall } from "../calls.ts";
import type { DriverFactory, ToolCall, TurnRecord } from "../types.ts";

const POMODORO = `/** @jsxImportSource preact */
import { Button, Heading, Page, Row, render, store, Text, useEffect, useState } from "magic";

const remaining = store("pomodoro.remaining", 25 * 60);
const clock = (s: number) => \`\${Math.floor(s / 60)}:\${String(s % 60).padStart(2, "0")}\`;

function App() {
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => { if (remaining.value > 0) remaining.value -= 1; }, 1000);
    return () => clearInterval(id);
  }, [running]);
  return (
    <Page title="Pomodoro">
      <Heading level={2}>Focus</Heading>
      <Text>{clock(remaining.value)}</Text>
      <Row>
        <Button variant="primary" onClick={() => setRunning(!running)}>{running ? "Pause" : "Start"}</Button>
        <Button onClick={() => { setRunning(false); remaining.value = 25 * 60; }}>Reset</Button>
      </Row>
    </Page>
  );
}

render(App);
`;

/** The trip planner with its first `level` changes applied; level 0 is the first version. */
export function tripSource(level: number): string {
  const has = (n: number) => level >= n;
  return `/** @jsxImportSource preact */
import { Button, Card, collection, Heading, List, Page, render, Row, Stack, store, Tabs, Text, TextInput } from "magic";

type Trip = { name: string; start: string; end: string; notes?: string };
const trips = collection<Trip>("trips");
const draft = store("draft", { name: "", start: "", end: "", notes: "" });
const tab = store("tab", "all");
const filter = store("filter", "");

function App() {
  const d = draft.value;
  const all = [...trips.all.value]${has(3) ? ".sort((a, b) => a.start.localeCompare(b.start))" : ""};
  const shown = all.filter((t) => ${has(4) ? "t.name.toLowerCase().includes(filter.value.toLowerCase())" : "true"});
  return (
    <Page title="${has(10) ? "Trip planner" : "Trips"}">
      <Stack gap={3}>
        <TextInput label="Name" value={d.name} onChange={(v: string) => (draft.value = { ...d, name: v })} />
        <TextInput label="Start" value={d.start} onChange={(v: string) => (draft.value = { ...d, start: v })} />
        <TextInput label="End" value={d.end} onChange={(v: string) => (draft.value = { ...d, end: v })} />
        ${has(1) ? `<TextInput label="Notes" value={d.notes} onChange={(v: string) => (draft.value = { ...d, notes: v })} />` : ""}
        <Button variant="primary" onClick={() => { trips.add({ name: d.name, start: d.start, end: d.end${has(1) ? ", notes: d.notes" : ""} }); draft.value = { name: "", start: "", end: "", notes: "" }; }}>Add trip</Button>
        ${has(4) ? `<Row><TextInput label="Filter" value={filter.value} onChange={(v: string) => (filter.value = v)} />${has(9) ? `<Button onClick={() => (filter.value = "")}>Clear filter</Button>` : ""}</Row>` : ""}
        ${has(5) ? "<Text muted>{shown.length} trips</Text>" : ""}
        ${has(2) ? `<Tabs tabs={[{ id: "all", label: "All trips" }, { id: "upcoming", label: "Upcoming" }]} value={tab.value} onChange={(id: string) => (tab.value = id)} />` : ""}
        <List items={shown} label="Trips" render={(t) => (
          ${has(8) ? "<Card title={t.name}>" : "<Row>"}
            ${has(8) ? "" : "<Text>{t.name}</Text>"}
            <Text muted>{t.start} to {t.end}${has(7) ? " ({Math.max(0, Math.round((Date.parse(t.end) - Date.parse(t.start)) / 86400000))} days)" : ""}</Text>
            ${has(1) ? "{t.notes ? <Text>{t.notes}</Text> : null}" : ""}
            ${has(6) ? `<Button variant="danger" onClick={() => trips.remove(t.id)}>Delete</Button>` : ""}
          ${has(8) ? "</Card>" : "</Row>"}
        )} />
      </Stack>
    </Page>
  );
}

render(App);
`;
}

const appJson = (name: string, capabilities: object) =>
  JSON.stringify({ name, title: name, capabilities }, null, 2);

/** Scenario 2: the headlines of a site, read live through `net`. */
export const wrapSource = (
  siteUrl: string,
): string => `import { net, Page, render, Stack, Text, granted } from "magic";
import { signal } from "@preact/signals";
const posts = signal<{ title: string; points: string }[]>([]);
const asked = { v: false };
async function load() {
  asked.v = true;
  const doc = await net.html("${siteUrl}/");
  posts.value = [...doc.querySelectorAll("article.post")].map((a) => ({
    title: a.querySelector("a.title")?.textContent ?? "",
    points: a.querySelector("span.points")?.textContent ?? "",
  }));
}
function App() {
  if (granted("net") && !asked.v) load();
  return <Page title="Fixture News"><Stack>{posts.value.map((p) => <Text>{p.title + " (" + p.points + ")"}</Text>)}</Stack></Page>;
}
render(App);
`;

/** Scenario 4: figures over the linked `results` table. */
export const exploreSource = (): string => `import { Page, query, render, Stack, Text } from "magic";
const total = query<{ n: number; avg: number }>("SELECT COUNT(*) AS n, AVG(score) AS avg FROM results");
const byModel = query<{ model: string; avg: number }>("SELECT model, AVG(score) AS avg FROM results GROUP BY model ORDER BY model");
function App() {
  const t = total.value[0] as { n: number; avg: number } | undefined;
  return (
    <Page title="Results">
      <Stack>
        <Text>{t && t.n !== undefined ? "Runs: " + t.n + " Average: " + Number(t.avg).toFixed(4) : "loading"}</Text>
        {byModel.value.map((m) => <Text>{m.model + ": " + Number(m.avg).toFixed(4)}</Text>)}
      </Stack>
    </Page>
  );
}
render(App);
`;

/** A keyless API app: three cities, one request each. */
export const weatherSource = (
  apiUrl: string,
  cities: string[],
): string => `import { granted, net, Page, render, Stack, Text } from "magic";
import { signal } from "@preact/signals";
const lines = signal<string[]>([]);
const asked = { v: false };
async function load() {
  asked.v = true;
  lines.value = await Promise.all(${JSON.stringify(cities)}.map(async (c) => {
    const f = await net.json<{ city: string; current: { tempC: number; condition: string } }>("${apiUrl}/forecast?city=" + c);
    return f.city + ": " + f.current.tempC + " C, " + f.current.condition;
  }));
}
function App() {
  if (granted("net") && !asked.v) load();
  return <Page title="Weather"><Stack>{lines.value.map((l) => <Text>{l}</Text>)}</Stack></Page>;
}
render(App);
`;

export const CITIES = ["Amsterdam", "Lisbon", "Oslo"];

export const fakeDriver: DriverFactory = (env) => ({
  name: "fake",
  async turn(prompt, index): Promise<TurnRecord> {
    const t0 = Date.now();
    const calls: ToolCall[] = [];
    const call = async (tool: string, args: object) => {
      const r = await env.mcp.call(tool, args);
      calls.push(toolCall(tool, args, r.isError, r.text));
      return r;
    };
    await env.mcp.readResource("magic://sdk");
    calls.push({ name: "read_resource", input: "magic://sdk", ok: true });
    let error: string | undefined;
    if (env.evalId === "pomodoro") {
      await call("app_create", {
        name: "pomodoro",
        title: "Pomodoro",
        files: [{ path: "main.tsx", content: POMODORO }],
      });
    } else if (env.evalId === "wrap-site") {
      await call("app_create", {
        name: "news",
        title: "News",
        files: [{ path: "main.tsx", content: wrapSource(env.vars.siteUrl ?? "") }],
      });
      // The request is the manifest; the user's sheet answer comes from the eval host.
      await call("app_write", {
        name: "news",
        files: [{ path: "app.json", content: appJson("news", { net: [env.vars.siteHost] }) }],
      });
    } else if (env.evalId === "explore-results") {
      if (index === 0) {
        await call("app_create", {
          name: "explorer",
          title: "Explorer",
          data: [env.vars.results],
          files: [{ path: "main.tsx", content: exploreSource() }],
        });
      } else await call("app_snapshot", { name: "explorer" });
    } else if (env.evalId === "weather") {
      await call("app_create", {
        name: "weather",
        title: "Weather",
        files: [{ path: "main.tsx", content: weatherSource(env.vars.apiUrl ?? "", CITIES) }],
      });
      await call("app_write", {
        name: "weather",
        files: [{ path: "app.json", content: appJson("weather", { net: [env.vars.apiHost] }) }],
      });
    } else if (index === 0) {
      await call("app_create", {
        name: "trips",
        title: "Trips",
        files: [{ path: "main.tsx", content: tripSource(0) }],
      });
    } else {
      await call("app_write", { name: "trips", files: [{ path: "main.tsx", content: tripSource(index) }] });
    }
    if (calls.some((c) => !c.ok)) error = "a scripted call failed";
    return {
      prompt,
      toolCalls: calls,
      tokens: { input: 100, output: 50, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0,
      numTurns: 1,
      ms: Date.now() - t0,
      text: "scripted",
      ...(error && { error }),
    };
  },
  async close() {},
});
