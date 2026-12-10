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

/** How much larger the window's outer frame (what getFrame and move events report) is than the frame it was created with. */
export type Chrome = { dw: number; dh: number };
export const NO_CHROME: Chrome = { dw: 0, dh: 0 };

/** The frame to create a window with so that its outer frame comes out as `requested`. */
export function createFrame(requested: Frame, chrome: Chrome): Frame {
  return {
    x: requested.x,
    y: requested.y,
    width: requested.width - chrome.dw,
    height: requested.height - chrome.dh,
  };
}

/**
 * The chrome estimate after a window created with `createFrame(requested, chrome)` reported `actual`:
 * the old estimate plus whatever is still missing. Applying it once is exact; feeding it an `actual`
 * that already matches `requested` changes nothing, so the correction is never applied twice.
 */
export function updateChrome(requested: Frame, actual: Frame, chrome: Chrome): Chrome {
  return {
    dw: chrome.dw + (actual.width - requested.width),
    dh: chrome.dh + (actual.height - requested.height),
  };
}
