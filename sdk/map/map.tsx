/** @jsxImportSource preact */
// A small slippy map: Web Mercator tiles loaded through `net.image` (so the tile host must be granted in
// app.json `net`), drag to pan, buttons and wheel to zoom, markers as labelled buttons. No map library.

import { useEffect, useRef, useState } from "preact/hooks";
import { net } from "../caps/net.ts";
import { clampZoom, MAX_ZOOM, MIN_ZOOM, project, TILE, tileUrl, unproject, visibleTiles } from "./math.ts";

export type MapMarker = { id: string; lat: number; lon: number; label: string };

export type MapProps = {
  /** A base URL (gets `/{z}/{x}/{y}.png`) or a template with `{z}`, `{x}` and `{y}`. */
  tiles: string;
  center: [number, number];
  zoom: number;
  markers?: MapMarker[];
  onMarker?(id: string): void;
  attribution?: string;
  width?: number;
  height?: number;
};

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function MapView({
  tiles,
  center: initialCenter,
  zoom: initialZoom,
  markers = [],
  onMarker,
  attribution,
  width = 480,
  height = 320,
}: MapProps) {
  const [center, setCenter] = useState<[number, number]>(initialCenter);
  const [zoom, setZoom] = useState(clampZoom(initialZoom));
  const [images, setImages] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const requested = useRef<Record<string, true>>({});
  const drag = useRef<{ x: number; y: number } | null>(null);

  // A new centre or zoom from the app moves the map.
  useEffect(() => setCenter(initialCenter), [initialCenter[0], initialCenter[1]]);
  useEffect(() => setZoom(clampZoom(initialZoom)), [initialZoom]);

  const placed = visibleTiles(center, zoom, width, height);
  const wanted = placed.map((t) => tileUrl(tiles, t.z, t.x, t.y));

  useEffect(() => {
    for (const url of wanted) {
      if (requested.current[url]) continue;
      requested.current[url] = true;
      net.image(url).then(
        (blob) => setImages((prev) => ({ ...prev, [url]: blob })),
        (e) => setError(message(e)),
      );
    }
  }, [wanted.join("|")]);

  const centerPx = project(center[0], center[1], zoom);
  const zoomBy = (d: number) => setZoom((z) => clampZoom(z + d));

  const onPointerDown = (e: PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const px = project(center[0], center[1], zoom);
    const next = unproject(px.x - (e.clientX - d.x), px.y - (e.clientY - d.y), zoom);
    drag.current = { x: e.clientX, y: e.clientY };
    setCenter([next.lat, next.lon]);
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  return (
    <section class="magic-map" aria-label="Map" style={{ width: `${width}px` }}>
      <div
        class="magic-map-view"
        style={{
          position: "relative",
          width: `${width}px`,
          height: `${height}px`,
          overflow: "hidden",
          touchAction: "none",
          cursor: "grab",
          background: "var(--magic-surface, #f5f5f7)",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        {placed.map((t, i) => {
          const src = images[wanted[i] as string];
          return src ? (
            <img
              key={wanted[i]}
              src={src}
              alt=""
              draggable={false}
              style={{
                position: "absolute",
                left: `${t.left}px`,
                top: `${t.top}px`,
                width: `${TILE}px`,
                height: `${TILE}px`,
              }}
            />
          ) : null;
        })}
        {markers.map((m) => {
          const p = project(m.lat, m.lon, zoom);
          const left = p.x - centerPx.x + width / 2;
          const top = p.y - centerPx.y + height / 2;
          if (left < -20 || top < -20 || left > width + 20 || top > height + 20) return null;
          return (
            <button
              key={m.id}
              type="button"
              class="magic-map-marker"
              aria-label={m.label}
              title={m.label}
              onClick={() => onMarker?.(m.id)}
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: "absolute",
                left: `${left}px`,
                top: `${top}px`,
                width: "16px",
                height: "16px",
                padding: 0,
                transform: "translate(-50%, -50%)",
                borderRadius: "50%",
                border: "2px solid #fff",
                background: "var(--magic-accent, #0a64d6)",
                cursor: "pointer",
              }}
            />
          );
        })}
        <div
          style={{
            position: "absolute",
            top: "8px",
            right: "8px",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
          }}
        >
          <button
            type="button"
            class="magic-button magic-secondary"
            aria-label="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => zoomBy(1)}
          >
            +
          </button>
          <button
            type="button"
            class="magic-button magic-secondary"
            aria-label="Zoom out"
            disabled={zoom <= MIN_ZOOM}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => zoomBy(-1)}
          >
            −
          </button>
        </div>
        {error ? (
          <div
            role="status"
            class="magic-map-error"
            style={{
              position: "absolute",
              left: "8px",
              bottom: "8px",
              right: "8px",
              padding: "6px 8px",
              background: "var(--magic-bg, #fff)",
              color: "var(--magic-danger, #c4262e)",
              border: "1px solid var(--magic-border, #d2d2d7)",
              borderRadius: "6px",
            }}
          >
            Map tiles unavailable: {error}
          </div>
        ) : null}
      </div>
      {attribution ? (
        <small class="magic-map-attribution" style={{ color: "var(--magic-muted, #6e6e73)" }}>
          {attribution}
        </small>
      ) : null}
    </section>
  );
}
