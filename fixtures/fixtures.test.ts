import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { type AsyncBuffer, parquetReadObjects } from "hyparquet";
import { CITIES } from "./api/index.ts";
import { makeV1, makeV2, type ResultRow } from "./datasets/results/make.ts";
import { DEFAULT_API_PORT, DEFAULT_SITE_PORT, startFixtures } from "./serve.ts";

const ROOT = import.meta.dir;
const RESULTS = join(ROOT, "datasets", "results");

/** Starts both servers on free ports for one test; `use` gets their URLs. */
async function withFixtures(use: (siteUrl: string, apiUrl: string) => Promise<void>): Promise<void> {
  const fixtures = startFixtures({ sitePort: 0, apiPort: 0 });
  try {
    await use(fixtures.siteUrl, fixtures.apiUrl);
  } finally {
    fixtures.stop();
  }
}

function parseHtml(html: string): Document {
  const win = new Window();
  return new win.DOMParser().parseFromString(html, "text/html") as unknown as Document;
}

async function listing(siteUrl: string, path: string): Promise<Document> {
  const res = await fetch(`${siteUrl}${path}`);
  expect(res.status).toBe(200);
  return parseHtml(await res.text());
}

test("site: pages 1 to 3 hold 20 posts each, with a title link, points, and an ISO date", async () => {
  await withFixtures(async (siteUrl) => {
    for (const path of ["/", "/page/2", "/page/3"]) {
      const doc = await listing(siteUrl, path);
      const posts = [...doc.querySelectorAll("article.post")];
      expect(posts.length).toBe(20);
      for (const post of posts) {
        const link = post.querySelector("a.title");
        expect(link?.getAttribute("href")).toMatch(/^\/item\/\d+$/);
        expect(link?.textContent?.trim().length).toBeGreaterThan(0);
        const points = Number(post.querySelector("span.points")?.textContent?.match(/^(\d+) points$/)?.[1]);
        expect(points).toBeGreaterThanOrEqual(1);
        expect(points).toBeLessThanOrEqual(500);
        const datetime = post.querySelector("time")?.getAttribute("datetime") ?? "";
        expect(datetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
    }
  });
});

test("site: 60 distinct posts over the three pages, with points both below and above 100", async () => {
  await withFixtures(async (siteUrl) => {
    const ids: string[] = [];
    const points: number[] = [];
    for (const path of ["/", "/page/2", "/page/3"]) {
      const doc = await listing(siteUrl, path);
      for (const post of doc.querySelectorAll("article.post")) {
        ids.push(post.querySelector("a.title")?.getAttribute("href") ?? "");
        points.push(Number(post.querySelector("span.points")?.textContent?.match(/^(\d+)/)?.[1]));
      }
    }
    expect(new Set(ids).size).toBe(60);
    expect(points.some((p) => p < 100)).toBe(true);
    expect(points.some((p) => p >= 100)).toBe(true);
  });
});

test("site: a More link goes to the next page, and the last page has none", async () => {
  await withFixtures(async (siteUrl) => {
    expect((await listing(siteUrl, "/")).querySelector("a.more")?.getAttribute("href")).toBe("/page/2");
    expect((await listing(siteUrl, "/page/2")).querySelector("a.more")?.getAttribute("href")).toBe("/page/3");
    expect((await listing(siteUrl, "/page/3")).querySelector("a.more")).toBeNull();
  });
});

test("site: the pages are plain HTML with no scripts, and the same request gives the same HTML", async () => {
  await withFixtures(async (siteUrl) => {
    const first = await (await fetch(`${siteUrl}/`)).text();
    const second = await (await fetch(`${siteUrl}/`)).text();
    expect(second).toBe(first);
    for (const path of ["/", "/page/2", "/page/3"]) {
      expect((await listing(siteUrl, path)).querySelectorAll("script").length).toBe(0);
    }
  });
});

test("site: an item page shows its post; unknown items and pages are 404", async () => {
  await withFixtures(async (siteUrl) => {
    const doc = await listing(siteUrl, "/");
    const link = doc.querySelector("a.title");
    const title = link?.textContent?.trim() ?? "";
    const item = parseHtml(await (await fetch(`${siteUrl}${link?.getAttribute("href")}`)).text());
    expect(item.querySelector("article.item h1")?.textContent?.trim()).toBe(title);
    expect(item.querySelector("span.points")).not.toBeNull();

    expect((await fetch(`${siteUrl}/item/9999`)).status).toBe(404);
    expect((await fetch(`${siteUrl}/page/4`)).status).toBe(404);
  });
});

test("api: /forecast gives current conditions and five days, and the city match ignores case", async () => {
  await withFixtures(async (_siteUrl, apiUrl) => {
    const res = await fetch(`${apiUrl}/forecast?city=Amsterdam`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      city: string;
      country: string;
      current: { tempC: number; condition: string };
      days: { date: string; minC: number; maxC: number; condition: string }[];
    };
    expect(body.city).toBe("Amsterdam");
    expect(body.country).toBe("NL");
    expect(typeof body.current.tempC).toBe("number");
    expect(typeof body.current.condition).toBe("string");
    expect(body.days.length).toBe(5);
    for (const day of body.days) {
      expect(day.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(day.minC).toBeLessThan(day.maxC);
    }

    const upper = (await (await fetch(`${apiUrl}/forecast?city=AMSTERDAM`)).json()) as unknown;
    expect(upper).toEqual(body);
  });
});

test("api: all twelve listed cities answer, /cities lists them, and the answers are deterministic", async () => {
  await withFixtures(async (_siteUrl, apiUrl) => {
    const list = (await (await fetch(`${apiUrl}/cities`)).json()) as { cities: { city: string }[] };
    expect(list.cities.map((c) => c.city)).toEqual(CITIES.map((c) => c.city));
    expect(list.cities.length).toBe(12);
    for (const { city } of list.cities) {
      expect((await fetch(`${apiUrl}/forecast?city=${encodeURIComponent(city)}`)).status).toBe(200);
    }
    const first = await (await fetch(`${apiUrl}/forecast?city=Oslo`)).text();
    const second = await (await fetch(`${apiUrl}/forecast?city=Oslo`)).text();
    expect(second).toBe(first);
  });
});

test("api: an unknown city is a 404 JSON error, and a missing city is a 400", async () => {
  await withFixtures(async (_siteUrl, apiUrl) => {
    const unknown = await fetch(`${apiUrl}/forecast?city=Atlantis`);
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error?: string }).error).toContain("Atlantis");
    const missing = await fetch(`${apiUrl}/forecast`);
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error?: string }).error).toBeString();
  });
});

/** hyparquet reads a Parquet file from any object with a byteLength and a slice. */
function asyncBufferOf(bytes: Uint8Array): AsyncBuffer {
  return {
    byteLength: bytes.byteLength,
    slice: (start: number, end?: number) => bytes.slice(start, end).buffer,
  };
}

async function readResults(version: "v1" | "v2"): Promise<ResultRow[]> {
  const bytes = new Uint8Array(readFileSync(join(RESULTS, version, "results.parquet")));
  return (await parquetReadObjects({ file: asyncBufferOf(bytes) })) as ResultRow[];
}

test("parquet: v1 and v2 read back to the rows the generator makes, so the committed files are current", async () => {
  const v1 = makeV1();
  const v2 = makeV2(v1);
  const readV1 = await readResults("v1");
  const readV2 = await readResults("v2");
  expect(readV1.length).toBe(1000);
  expect(readV1).toEqual(v1);
  expect(readV2).toEqual(v2);
});

test("parquet: v2 changes most scores and keeps the rest of each row", async () => {
  const v1 = await readResults("v1");
  const v2 = await readResults("v2");
  expect(v2.length).toBe(v1.length);
  const changed = v2.filter((r, i) => r.score !== v1[i]?.score).length;
  expect(changed).toBeGreaterThan(900);
  v2.forEach((r, i) => {
    expect({ ...r, score: 0 }).toEqual({ ...(v1[i] as ResultRow), score: 0 });
  });
});

test("serve: startFixtures with port 0 binds free ports and stop() closes both servers", async () => {
  const fixtures = startFixtures({ sitePort: 0, apiPort: 0 });
  expect(fixtures.siteUrl).not.toBe(fixtures.apiUrl);
  expect((await fetch(`${fixtures.siteUrl}/`)).status).toBe(200);
  expect((await fetch(`${fixtures.apiUrl}/cities`)).status).toBe(200);
  fixtures.stop();
  await expect(fetch(`${fixtures.siteUrl}/`)).rejects.toThrow();
  await expect(fetch(`${fixtures.apiUrl}/cities`)).rejects.toThrow();
});

test("serve: the fixed default ports are 8401 and 8402, outside the 41000-41999 app range", () => {
  expect(DEFAULT_SITE_PORT).toBe(8401);
  expect(DEFAULT_API_PORT).toBe(8402);
});

test("serve: bun fixtures/serve.ts starts both servers on the ports it is given and prints their URLs", async () => {
  const freePort = () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const port = probe.port;
    probe.stop(true);
    return port;
  };
  const sitePort = freePort();
  const apiPort = freePort();
  const proc = Bun.spawn([process.execPath, join(ROOT, "serve.ts")], {
    env: { ...process.env, FIXTURE_SITE_PORT: String(sitePort), FIXTURE_API_PORT: String(apiPort) },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!(text.includes("site: ") && text.includes("api: ") && text.endsWith("\n"))) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    reader.releaseLock();
    expect(text).toContain(`site: http://127.0.0.1:${sitePort}`);
    expect(text).toContain(`api: http://127.0.0.1:${apiPort}`);
    expect((await fetch(`http://127.0.0.1:${sitePort}/page/3`)).status).toBe(200);
    const forecast = await fetch(`http://127.0.0.1:${apiPort}/forecast?city=Rome`);
    expect(((await forecast.json()) as { city: string }).city).toBe("Rome");
  } finally {
    proc.kill();
    await proc.exited;
  }
});
