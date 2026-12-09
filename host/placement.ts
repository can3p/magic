import type { AppSummary, Frame } from "../core/contracts.ts";

export type Screen = { x: number; y: number; width: number; height: number };

/** Pixels a window must overlap a screen by, each way, to count as reachable. */
const MIN_VISIBLE = 80;
const CASCADE_STEP = 28;

const fits = (f: Frame, s: Screen): boolean => {
  const w = Math.min(f.x + f.width, s.x + s.width) - Math.max(f.x, s.x);
  const h = Math.min(f.y + f.height, s.y + s.height) - Math.max(f.y, s.y);
  return w >= Math.min(MIN_VISIBLE, f.width) && h >= Math.min(MIN_VISIBLE, f.height);
};

/**
 * Where an app's window opens: its saved frame if it is visible on some screen, else the size from
 * app.json (clamped to the first screen), centered and moved down-right by `cascade` steps so windows
 * opened one after another don't stack exactly.
 */
export function placeWindow(
  app: Pick<AppSummary, "frame" | "window">,
  screens: Screen[],
  cascade = 0,
): Frame {
  if (app.frame && screens.some((s) => fits(app.frame as Frame, s))) return { ...app.frame };
  const s = screens[0] ?? { x: 0, y: 0, width: 1440, height: 900 };
  const width = Math.min(app.window.width, s.width);
  const height = Math.min(app.window.height, s.height);
  const offset = (cascade % 8) * CASCADE_STEP;
  return {
    x: Math.max(s.x, Math.min(s.x + Math.round((s.width - width) / 2) + offset, s.x + s.width - width)),
    y: Math.max(s.y, Math.min(s.y + Math.round((s.height - height) / 2) + offset, s.y + s.height - height)),
    width,
    height,
  };
}
