import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { appOrigin, cspFor, HARDEN_SCRIPT, HARDEN_SCRIPT_HASH, RUNTIME_WS_PATH } from "./contracts.ts";
import { Hub } from "./hub.ts";
import { type AppServer, KEY_PARAM, runtimeKey, runtimeWsUrl, startAppServer, windowUrl } from "./serve.ts";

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
  await Bun.write(join(appDir, "sw.js"), "self.onfetch = (e) => e.respondWith(new Response('no csp'));\n");
  await Bun.write(
    join(appDir, "other.html"),
    '<!DOCTYPE html>\n<html><head><script src="/main.tsx"></script></head><body></body></html>\n',
  );
  await Bun.write(join(appDir, "bare.html"), '<script src="/main.tsx"></script><p>hi</p>\n');
  await Bun.write(
    join(appDir, "lead.html"),
    " \n<!doctype html><html><head><title>t</title></head></html>\n",
  );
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

const UPGRADE = {
  Connection: "Upgrade",
  Upgrade: "websocket",
  "Sec-WebSocket-Version": "13",
  "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
};

type Raw = { status: number; headers: Headers; body: string };

/** A hand-written HTTP/1.1 request, so the Host header is exactly `host` (fetch would set its own). */
function raw(host: string, path: string, headers: Record<string, string> = {}): Promise<Raw> {
  const all = { Connection: "close", ...headers };
  const req = [`GET ${path} HTTP/1.1`, `Host: ${host}`, ...Object.entries(all).map(([k, v]) => `${k}: ${v}`)];
  return new Promise((resolve, reject) => {
    let out = "";
    let settled = false;
    /** The parsed response once its head and Content-Length body are in (a 101 has no body). */
    const parse = (): Raw | undefined => {
      const end = out.indexOf("\r\n\r\n");
      if (end < 0) return undefined;
      const [first = "", ...lines] = out.slice(0, end).split("\r\n");
      const h = new Headers(
        lines.map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]),
      );
      const status = Number(first.split(" ")[1]);
      const body = out.slice(end + 4);
      if (status !== 101 && body.length < Number(h.get("content-length") ?? 0)) return undefined;
      return { status, headers: h, body };
    };
    Bun.connect({
      hostname: "127.0.0.1",
      port: server.port,
      socket: {
        open: (sock) => void sock.write(`${req.join("\r\n")}\r\n\r\n`),
        data: (sock, chunk) => {
          out += chunk.toString();
          const r = parse();
          if (r && !settled) {
            settled = true;
            sock.end();
            resolve(r);
          }
        },
        close: () => {
          if (!settled) reject(new Error(`connection closed: ${out}`));
        },
        error: (_s, e) => reject(e),
      },
    }).catch(reject);
  });
}

/** The runtime WebSocket path with this server's key. */
const WS_KEYED = () => `${RUNTIME_WS_PATH}?${KEY_PARAM}=${runtimeKey(server.port)}`;

const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  fetch(base + path, { method, headers });

describe("the hardening script", () => {
  const tag = `<script>${HARDEN_SCRIPT}</script>`;
  const firstInHead = (body: string) => {
    const doc = new Window().document;
    doc.write(body);
    return (
      doc.head.firstElementChild?.textContent === HARDEN_SCRIPT &&
      doc.scripts[0]?.textContent === HARDEN_SCRIPT
    );
  };
  test("the generated page runs it first in <head>, allowed by its hash", async () => {
    const res = await get("/");
    const body = await res.text();
    expect(body).toContain(`<head>${tag}`);
    expect(firstInHead(body)).toBe(true);
    expect(res.headers.get("content-security-policy")).toContain(`'${HARDEN_SCRIPT_HASH}'`);
  });
  test("an app's own .html file gets it before anything else, after the doctype", async () => {
    const res = await get("/other.html");
    expect(res.headers.get("content-type")).toContain("text/html");
    const body = await res.text();
    expect(body.startsWith(`<!DOCTYPE html><html><head>${tag}\n<html>`)).toBe(true);
    expect(firstInHead(body)).toBe(true);
    expect(res.headers.get("content-security-policy")).toContain(`'${HARDEN_SCRIPT_HASH}'`);
  });
  test("an .html file with no doctype or head gets it at the top", async () => {
    const body = await (await get("/bare.html")).text();
    expect(body.startsWith(`<html><head>${tag}<script src="/main.tsx">`)).toBe(true);
    expect(firstInHead(body)).toBe(true);
    const lead = await (await get("/lead.html")).text();
    expect(lead.startsWith(` \n<!doctype html><html><head>${tag}<html>`)).toBe(true);
  });
  test("other files are served untouched", async () => {
    expect(await (await get("/lib/preact.js")).text()).toBe("export const marker = 1;\n");
  });
});

describe("Content-Security-Policy", () => {
  const cases: [string, string, number, Record<string, string>?, string?][] = [
    ["the page", "/", 200],
    ["a module", "/main.tsx", 200],
    ["a /lib/ file", "/lib/preact.js", 200],
    ["a 404", "/missing.js", 404],
    ["a transpile 500", "/broken.ts", 500],
    ["a 405", "/", 405, {}, "POST"],
    ["a 426 (WebSocket path without upgrade)", "WS_KEYED", 426, { Origin: "" }],
    ["the 403 for a bad WebSocket Origin", RUNTIME_WS_PATH, 403, { Origin: "http://evil.test" }],
    ["a 403 for a cross-site request", "/main.tsx", 403, { "Sec-Fetch-Site": "cross-site" }],
  ];
  for (const [what, path, status, headers, method] of cases) {
    test(`${what} carries the exact CSP`, async () => {
      const h = { ...headers };
      if (h.Origin === "") h.Origin = base;
      const res = await get(path === "WS_KEYED" ? WS_KEYED() : path, h, method);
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

  test("Host 127.0.0.1:<port> and localhost:<port> are served, for a file and the WebSocket", async () => {
    for (const host of [`127.0.0.1:${server.port}`, `localhost:${server.port}`]) {
      expect((await raw(host, "/main.tsx")).status).toBe(200);
      expect((await raw(host, WS_KEYED(), { ...UPGRADE, Origin: base })).status).toBe(101);
    }
  });

  test("a foreign Host (DNS rebinding) is refused with the CSP, for a file and the WebSocket", async () => {
    for (const host of [`rebind.attacker:${server.port}`, "127.0.0.1", `127.0.0.1:${server.port + 1}`]) {
      const file = await raw(host, "/main.tsx", { Origin: `http://${host}` });
      expect(file.status).toBe(403);
      expect(file.headers.get("content-security-policy")).toBe(cspFor(server.port));
      expect(file.body).toBe("forbidden host");
      // Same-origin GET from the rebinding page: no Origin at all.
      expect((await raw(host, "/main.tsx")).status).toBe(403);
      expect((await raw(host, WS_KEYED(), { ...UPGRADE, Origin: base })).status).toBe(403);
    }
  });

  test("a WebSocket upgrade with no Origin is refused", async () => {
    expect((await raw(`127.0.0.1:${server.port}`, WS_KEYED(), UPGRADE)).status).toBe(403);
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
  });

  test("the WebSocket opens from the app's origin and not from a same-site page", async () => {
    const open = (headers: Record<string, string>) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(runtimeWsUrl(server.port), { headers } as never);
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

describe("service workers", () => {
  // A service worker could answer the page's navigations with responses lacking the CSP.
  for (const [what, headers] of [
    ["Service-Worker: script", { "Service-Worker": "script" }],
    ["Sec-Fetch-Dest: serviceworker", { "Sec-Fetch-Dest": "serviceworker" }],
  ] as const) {
    test(`a script fetched with ${what} is refused, with the CSP`, async () => {
      for (const path of ["/sw.js", "/lib/preact.js", "/"]) {
        const res = await get(path, { ...headers, "Sec-Fetch-Site": "same-origin" });
        expect(res.status).toBe(403);
        expect(await res.text()).toBe("no service workers");
        expect(res.headers.get("content-security-policy")).toBe(cspFor(server.port));
      }
    });
  }

  test("dedicated and shared worker scripts are still served", async () => {
    for (const dest of ["worker", "sharedworker", "script"])
      expect((await get("/sw.js", { "Sec-Fetch-Dest": dest })).status).toBe(200);
  });
});

describe("the runtime key", () => {
  const host = () => `127.0.0.1:${server.port}`;
  const upgrade = (path: string) => raw(host(), path, { ...UPGRADE, Origin: base });

  test("an upgrade with the right Origin and Host but no key, or a wrong one, is refused", async () => {
    const key = runtimeKey(server.port);
    const wrong = (key[0] === "0" ? "1" : "0") + key.slice(1);
    for (const path of [
      RUNTIME_WS_PATH,
      `${RUNTIME_WS_PATH}?${KEY_PARAM}=`,
      `${RUNTIME_WS_PATH}?${KEY_PARAM}=${wrong}`,
      `${RUNTIME_WS_PATH}?${KEY_PARAM}=${key.slice(0, -1)}`,
      `${RUNTIME_WS_PATH}?${KEY_PARAM}=${runtimeKey(server.port + 1)}`,
    ]) {
      const res = await upgrade(path);
      expect(res.status).toBe(403);
      expect(res.body).toBe("forbidden");
    }
    expect((await upgrade(WS_KEYED())).status).toBe(101);
  });

  test("the window URL carries the key only in its fragment, and no page serves it", async () => {
    const url = new URL(windowUrl(server.port));
    expect(url.origin).toBe(base);
    expect(url.pathname + url.search).toBe("/");
    expect(new URLSearchParams(url.hash.slice(1)).get(KEY_PARAM)).toBe(runtimeKey(server.port));
    expect(runtimeKey(server.port)).toMatch(/^[0-9a-f]{64}$/);
    expect(runtimeKey(server.port)).not.toBe(runtimeKey(server.port + 1));
    expect(await (await get("/")).text()).not.toContain(runtimeKey(server.port));
  });
});
