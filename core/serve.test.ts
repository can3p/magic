import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appOrigin, cspFor, RUNTIME_WS_PATH } from "./contracts.ts";
import { Hub } from "./hub.ts";
import { type AppServer, startAppServer } from "./serve.ts";

let root: string;
let server: AppServer;
let base: string;
let failAppJson = false;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "magic-serve-"));
  const appDir = join(root, "app");
  const libDir = join(root, "lib");
  await mkdir(appDir, { recursive: true });
  await mkdir(libDir, { recursive: true });
  await Bun.write(join(appDir, "main.tsx"), "export const x: number = 1;\n");
  await Bun.write(join(appDir, "broken.ts"), "export const = ;\n");
  await Bun.write(join(libDir, "preact.js"), "export const marker = 1;\n");
  server = startAppServer(
    {
      name: "demo",
      appDir,
      libDir,
      hub: new Hub(),
      readAppJson: async () => {
        if (failAppJson) throw new Error("app.json unreadable");
        return { name: "demo", title: "Demo" };
      },
    },
    0,
  );
  base = appOrigin(server.port);
});

afterAll(async () => {
  server.stop();
  await rm(root, { recursive: true, force: true });
});

const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  fetch(base + path, { method, headers });

describe("Content-Security-Policy", () => {
  const cases: [string, string, number, Record<string, string>?, string?][] = [
    ["the page", "/", 200],
    ["a module", "/main.tsx", 200],
    ["a /lib/ file", "/lib/preact.js", 200],
    ["a 404", "/missing.js", 404],
    ["a transpile 500", "/broken.ts", 500],
    ["a 405", "/", 405, {}, "POST"],
    ["a 426 (WebSocket path without upgrade)", RUNTIME_WS_PATH, 426, { Origin: "" }],
    ["the 403 for a bad WebSocket Origin", RUNTIME_WS_PATH, 403, { Origin: "http://evil.test" }],
    ["a 403 for a cross-site request", "/main.tsx", 403, { "Sec-Fetch-Site": "cross-site" }],
  ];
  for (const [what, path, status, headers, method] of cases) {
    test(`${what} carries the exact CSP`, async () => {
      const h = { ...headers };
      if (h.Origin === "") h.Origin = base;
      const res = await get(path, h, method);
      expect(res.status).toBe(status);
      expect(res.headers.get("content-security-policy")).toBe(cspFor(server.port));
    });
  }

  test("a 500 from a thrown error carries the CSP", async () => {
    failAppJson = true;
    try {
      const res = await get("/");
      expect(res.status).toBe(500);
      expect(res.headers.get("content-security-policy")).toBe(cspFor(server.port));
    } finally {
      failAppJson = false;
    }
  });
});

describe("requests from elsewhere", () => {
  test("another app's Origin is refused", async () => {
    const res = await get("/main.tsx", { Origin: appOrigin(server.port + 1) });
    expect(res.status).toBe(403);
  });

  test("any foreign Origin is refused, even on the page", async () => {
    expect((await get("/", { Origin: "https://example.com" })).status).toBe(403);
    expect((await get("/lib/preact.js", { Origin: "null" })).status).toBe(403);
  });

  test("the app's own Origin is served", async () => {
    expect((await get("/main.tsx", { Origin: base })).status).toBe(200);
  });

  test("Sec-Fetch-Site cross-site is refused", async () => {
    expect((await get("/", { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });

  test("Sec-Fetch-Site same-site (another port on 127.0.0.1) is refused", async () => {
    expect((await get("/main.tsx", { "Sec-Fetch-Site": "same-site" })).status).toBe(403);
  });

  test("Sec-Fetch-Site same-origin and none are served", async () => {
    expect((await get("/main.tsx", { "Sec-Fetch-Site": "same-origin" })).status).toBe(200);
    expect((await get("/", { "Sec-Fetch-Site": "none" })).status).toBe(200);
  });

  test("a request with neither header is served", async () => {
    expect((await get("/lib/preact.js")).status).toBe(200);
  });

  test("a refused request gets no content", async () => {
    const res = await get("/main.tsx", { "Sec-Fetch-Site": "same-site" });
    expect(await res.text()).toBe("forbidden origin");
    expect(await (await get("/lib/preact.js", { Origin: "http://127.0.0.1:1" })).text()).not.toContain(
      "marker",
    );
  });

  test("the WebSocket opens from the app's origin and not from a same-site page", async () => {
    const open = (headers: Record<string, string>) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}${RUNTIME_WS_PATH}`, { headers } as never);
        ws.onopen = () => {
          ws.close();
          resolve(true);
        };
        ws.onerror = () => resolve(false);
      });
    expect(await open({ Origin: base, "Sec-Fetch-Site": "same-origin" })).toBe(true);
    expect(await open({ Origin: base, "Sec-Fetch-Site": "same-site" })).toBe(false);
  });
});
