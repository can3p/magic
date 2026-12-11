// The `net` SDK wrapper (sdk/caps/net.ts) over a fake caps transport, in happy-dom.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { net } from "../../../sdk/caps/net.ts";
import type { CapTransport, Json } from "../../contracts.ts";

const g = globalThis as Record<string, unknown>;
const calls: [string, string, Json][] = [];
let reply: (method: string, args: Json) => Json = () => null;
let win: Window;
const saved = new Map<string, unknown>();

beforeAll(() => {
  win = new Window({ url: "http://127.0.0.1:41000/" });
  for (const k of ["DOMParser", "__magic"]) saved.set(k, g[k]);
  g.DOMParser = win.DOMParser;
  const caps: CapTransport = {
    call: async (driver, method, args) => {
      calls.push([driver, method, args]);
      return reply(method, args);
    },
    subscribe: () => ({ ready: Promise.resolve(null), close() {} }),
    status: () => [],
    onStatus: () => () => {},
  };
  g.__magic = { caps };
});
afterAll(async () => {
  for (const [k, v] of saved) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
  await win.happyDOM.close();
});

const res = (body: Json, headers: Record<string, string> = {}): Json => ({
  status: 200,
  url: "https://x.test/",
  headers,
  body,
});

test("fetch sends the wire args and returns the wire result", async () => {
  calls.length = 0;
  reply = () => res("hi");
  const r = await net.fetch("https://x.test/a", { method: "POST", body: "b", headers: { a: "1" } });
  expect(r.body).toBe("hi");
  expect(calls).toEqual([
    ["net", "fetch", { url: "https://x.test/a", method: "POST", body: "b", headers: { a: "1" } }],
  ]);
});

test("json asks for json and returns the body", async () => {
  calls.length = 0;
  reply = () => res({ t: 21 });
  expect(await net.json("https://x.test/w")).toEqual({ t: 21 });
  expect(calls[0]?.[2]).toEqual({ url: "https://x.test/w", as: "json" });
});

test("html parses a Document whose scripts never run", async () => {
  reply = () =>
    res(
      `<html><body><h1>News</h1><script>window.__ran = true; globalThis.__ran = true;</script>` +
        `<img src="x" onerror="window.__ran = true"></body></html>`,
    );
  const doc = await net.html("https://x.test/");
  expect(doc.querySelector("h1")?.textContent).toBe("News");
  expect(doc.querySelectorAll("script").length).toBe(1);
  await Bun.sleep(20);
  expect((win as unknown as Record<string, unknown>).__ran).toBeUndefined();
  expect(g.__ran).toBeUndefined();
});

test("image returns a blob URL with the bytes and content type", async () => {
  reply = () =>
    res({ base64: Buffer.from([137, 80, 78, 71]).toString("base64") }, { "content-type": "image/png" });
  const url = await net.image("https://x.test/i.png");
  expect(url.startsWith("blob:")).toBe(true);
  const blob = await (await fetch(url)).blob();
  expect(blob.type).toBe("image/png");
  expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([137, 80, 78, 71]);
  URL.revokeObjectURL(url);
});

test("open calls net.open; errors from the core reach the caller", async () => {
  calls.length = 0;
  reply = () => null;
  await net.open("https://x.test/p");
  expect(calls).toEqual([["net", "open", { url: "https://x.test/p" }]]);
  reply = () => {
    throw Object.assign(new Error("net: x.test is not granted"), { name: "CapError", code: "not-granted" });
  };
  await expect(net.fetch("https://x.test/")).rejects.toMatchObject({ code: "not-granted" });
});
