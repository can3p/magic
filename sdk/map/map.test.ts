import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render as preactRender } from "preact";
import { MapView } from "./map.tsx";
import { project, tileUrl, unproject, visibleTiles } from "./math.ts";

describe("tile math", () => {
  test("a coordinate lands in the right tile", () => {
    // Greenwich/equator is the corner of tiles 2,2 at zoom 2; Berlin at zoom 10 is tile 550,335.
    const p = project(0, 0, 2);
    expect([p.x / 256, p.y / 256]).toEqual([2, 2]);
    const b = project(52.52, 13.405, 10);
    expect([Math.floor(b.x / 256), Math.floor(b.y / 256)]).toEqual([550, 335]);
  });

  test("unproject inverts project", () => {
    const p = project(48.85, 2.35, 7);
    const c = unproject(p.x, p.y, 7);
    expect(c.lat).toBeCloseTo(48.85, 6);
    expect(c.lon).toBeCloseTo(2.35, 6);
  });

  test("visible tiles for a centre and zoom", () => {
    const tiles = visibleTiles([0, 0], 1, 256, 256);
    // The centre is the corner of four tiles, so a 256 px view needs all four, each offset by half a tile.
    expect(tiles.map((t) => [t.z, t.x, t.y, t.left, t.top])).toEqual([
      [1, 0, 0, -128, -128],
      [1, 1, 0, 128, -128],
      [1, 0, 1, -128, 128],
      [1, 1, 1, 128, 128],
    ]);
  });

  test("x wraps around the date line and y never leaves the grid", () => {
    const tiles = visibleTiles([0, 179.9], 1, 512, 512);
    expect(tiles.every((t) => t.x >= 0 && t.x <= 1 && t.y >= 0 && t.y <= 1)).toBe(true);
    expect(visibleTiles([84, 0], 2, 512, 512).every((t) => t.y >= 0)).toBe(true);
  });

  test("tile URLs from a base and from a template", () => {
    expect(tileUrl("http://127.0.0.1:8403/", 3, 4, 2)).toBe("http://127.0.0.1:8403/3/4/2.png");
    expect(tileUrl("https://t.example/{z}/{x}/{y}@2x.png", 3, 4, 2)).toBe("https://t.example/3/4/2@2x.png");
  });
});

describe("Map", () => {
  let win: Window;
  const requested: string[] = [];
  let denied = false;
  const roots: HTMLElement[] = [];

  beforeAll(() => {
    win = new Window({ url: "http://127.0.0.1:41000/" });
    const g = globalThis as Record<string, unknown>;
    Object.assign(g, {
      window: win,
      document: win.document,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      Text: win.Text,
      Event: win.Event,
    });
    g.__magic = {
      caps: {
        async call(_driver: string, _method: string, args: { url: string }) {
          requested.push(args.url);
          if (denied) {
            const e = new Error(`net: ${new URL(args.url).host} is not granted`);
            e.name = "CapError";
            throw e;
          }
          return { status: 200, headers: { "content-type": "image/png" }, body: { base64: "iVBORw0KGgo=" } };
        },
      },
    };
  });

  afterEach(() => {
    for (const r of roots.splice(0)) {
      preactRender(null, r);
      r.remove();
    }
    requested.length = 0;
    denied = false;
  });

  afterAll(() => {
    const g = globalThis as Record<string, unknown>;
    for (const k of ["window", "document", "Node", "Element", "HTMLElement", "Text", "Event", "__magic"])
      delete g[k];
  });

  const mount = (props: Parameters<typeof MapView>[0]): HTMLElement => {
    const root = document.createElement("div");
    document.body.append(root);
    roots.push(root);
    preactRender(h(MapView, props), root);
    return root;
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));

  test("loads the tiles for the centre and zoom through net and shows them", async () => {
    const root = mount({ tiles: "http://127.0.0.1:8403", center: [0, 0], zoom: 1, width: 256, height: 256 });
    await settle();
    expect(requested.sort()).toEqual(
      ["0/0", "0/1", "1/0", "1/1"].map((p) => `http://127.0.0.1:8403/1/${p}.png`),
    );
    expect(root.querySelectorAll("img").length).toBe(4);
  });

  test("markers are buttons named by their label and call onMarker", async () => {
    const clicked: string[] = [];
    const root = mount({
      tiles: "http://127.0.0.1:8403",
      center: [52.5, 13.4],
      zoom: 10,
      markers: [
        { id: "ber", lat: 52.52, lon: 13.405, label: "Berlin" },
        { id: "far", lat: -33.9, lon: 151.2, label: "Sydney" },
      ],
      onMarker: (id) => clicked.push(id),
    });
    const buttons = [...root.querySelectorAll("button.magic-map-marker")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Berlin"]);
    (buttons[0] as HTMLElement).click();
    expect(clicked).toEqual(["ber"]);
    await settle();
  });

  test("zoom buttons change the zoom and request new tiles", async () => {
    const root = mount({ tiles: "http://127.0.0.1:8403", center: [0, 0], zoom: 1, width: 256, height: 256 });
    await settle();
    (root.querySelector('button[aria-label="Zoom in"]') as HTMLElement).click();
    await settle();
    expect(requested.some((u) => u.includes("/2/"))).toBe(true);
  });

  test("a tile host that is not granted shows a message instead of throwing", async () => {
    denied = true;
    const root = mount({ tiles: "http://127.0.0.1:8403", center: [0, 0], zoom: 1, width: 256, height: 256 });
    await settle();
    const status = root.querySelector('[role="status"]');
    expect(status?.textContent).toContain("127.0.0.1:8403 is not granted");
    expect(root.querySelectorAll("img").length).toBe(0);
  });

  test("the attribution text is shown", () => {
    const root = mount({
      tiles: "http://127.0.0.1:8403",
      center: [0, 0],
      zoom: 1,
      attribution: "Fixture tiles",
    });
    expect(root.textContent).toContain("Fixture tiles");
  });
});
