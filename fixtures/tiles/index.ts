// A fixture tile server: GET /{z}/{x}/{y}.png returns a deterministic 256x256 PNG, a coloured square with a
// grid, derived from z, x and y only. No external data.

import { deflateSync } from "node:zlib";

export const TILE_SIZE = 256;
const MAX_Z = 19;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = (crcTable[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** The colour of a tile: a pastel from its coordinates. */
export function tileColor(z: number, x: number, y: number): [number, number, number] {
  const h = (x * 73 + y * 151 + z * 37) % 360;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (0.78 - 0.18 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** A 256x256 RGB PNG: the tile colour with a darker 1 px border and a grid line every 64 px. */
export function tilePng(z: number, x: number, y: number): Uint8Array<ArrayBuffer> {
  const [r, g, b] = tileColor(z, x, y);
  const raw = new Uint8Array(TILE_SIZE * (1 + TILE_SIZE * 3));
  let o = 0;
  for (let py = 0; py < TILE_SIZE; py++) {
    raw[o++] = 0; // filter: none
    for (let px = 0; px < TILE_SIZE; px++) {
      const border = px === 0 || py === 0;
      const grid = px % 64 === 0 || py % 64 === 0;
      const k = border ? 0.45 : grid ? 0.75 : 1;
      raw[o++] = Math.round(r * k);
      raw[o++] = Math.round(g * k);
      raw[o++] = Math.round(b * k);
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, TILE_SIZE);
  v.setUint32(4, TILE_SIZE);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.length, 0)));
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

export type Tiles = { url: string; stop(): void };

/** Starts the tile server on 127.0.0.1; port 0 picks a free port. */
export function startTiles({ port = 0 }: { port?: number } = {}): Tiles {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req) {
      const m = /^\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(new URL(req.url).pathname);
      if (!m) return new Response("not found", { status: 404 });
      const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
      if (z > MAX_Z || x >= 2 ** z || y >= 2 ** z) return new Response("out of range", { status: 404 });
      return new Response(tilePng(z, x, y) as BlobPart, {
        headers: { "content-type": "image/png", "cache-control": "max-age=3600" },
      });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

if (import.meta.main) {
  console.log(`tiles: ${startTiles({ port: Number(process.env.FIXTURE_TILES_PORT ?? 8403) }).url}`);
}
