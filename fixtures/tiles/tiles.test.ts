import { afterAll, expect, test } from "bun:test";
import { startTiles, tilePng } from "./index.ts";

const tiles = startTiles({ port: 0 });
afterAll(() => tiles.stop());

test("serves a valid, deterministic 256x256 PNG for a tile", async () => {
  const res = await fetch(`${tiles.url}/3/4/2.png`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(16)).toBe(256);
  expect(view.getUint32(20)).toBe(256);
  expect([...bytes]).toEqual([...tilePng(3, 4, 2)]);
  expect([...tilePng(3, 4, 3)]).not.toEqual([...bytes]);
});

test("a tile outside the grid or a bad path is a 404", async () => {
  expect((await fetch(`${tiles.url}/2/4/0.png`)).status).toBe(404);
  expect((await fetch(`${tiles.url}/nope`)).status).toBe(404);
});
