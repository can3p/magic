// Web Mercator tile math for the slippy map. Pure functions; world pixels are at 256 px per tile.

export const TILE = 256;
export const MIN_ZOOM = 0;
export const MAX_ZOOM = 19;
const MAX_LAT = 85.0511287798;

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z)));
const clampLat = (lat: number): number => Math.min(MAX_LAT, Math.max(-MAX_LAT, lat));

/** World pixel of a coordinate at a zoom. */
export function project(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const scale = TILE * 2 ** zoom;
  const s = Math.sin((clampLat(lat) * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}

/** The coordinate under a world pixel at a zoom. */
export function unproject(x: number, y: number, zoom: number): { lat: number; lon: number } {
  const scale = TILE * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return { lat: (180 / Math.PI) * Math.atan(Math.sinh(n)), lon: (x / scale) * 360 - 180 };
}

/** Fills `{z}`, `{x}` and `{y}`; a template without them is a base URL that gets `/{z}/{x}/{y}.png`. */
export function tileUrl(tiles: string, z: number, x: number, y: number): string {
  const template = tiles.includes("{z}") ? tiles : `${tiles.replace(/\/+$/, "")}/{z}/{x}/{y}.png`;
  return template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
}

export type TilePlacement = { z: number; x: number; y: number; left: number; top: number };

/** The tiles covering a width x height viewport centred on a coordinate, with each one's pixel offset in it. */
export function visibleTiles(
  center: [number, number],
  zoom: number,
  width: number,
  height: number,
): TilePlacement[] {
  const z = clampZoom(zoom);
  const c = project(center[0], center[1], z);
  const originX = c.x - width / 2;
  const originY = c.y - height / 2;
  const n = 2 ** z;
  const out: TilePlacement[] = [];
  for (let ty = Math.floor(originY / TILE); ty <= Math.floor((originY + height - 1) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(originX / TILE); tx <= Math.floor((originX + width - 1) / TILE); tx++) {
      out.push({ z, x: ((tx % n) + n) % n, y: ty, left: tx * TILE - originX, top: ty * TILE - originY });
    }
  }
  return out;
}
