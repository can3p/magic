// Host-side hardening that does not depend on the app runtime (which is not a trust boundary).
import { HARDEN_SCRIPT } from "../core/contracts.ts";

/** WebRTC gives a page a two-way channel (TURN) that the CSP does not govern. */
export const WEBRTC_APIS = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "RTCSessionDescription",
  "RTCIceCandidate",
] as const;

/**
 * The host's preload for app windows: the core's {@link HARDEN_SCRIPT}, which also runs first in every
 * page an app port serves. Electrobun injects a preload into the main frame only; the script itself
 * covers frames the page creates (core/contracts.ts).
 */
export const WEBRTC_PRELOAD = HARDEN_SCRIPT;

/**
 * The environment the host gives the core. A release build drops MAGIC_*, BUN_* and NODE_OPTIONS so nothing
 * outside the signed bundle can point the core at another data dir (a pre-filled grants.db) or preload code
 * into it; CI builds keep the environment (host-mac.yml drives them through it). `own` is set last.
 */
export function coreEnv(
  env: Record<string, string | undefined>,
  ciBuild: boolean,
  own: Record<string, string> = {},
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!ciBuild && (k.startsWith("MAGIC_") || k.startsWith("BUN_") || k === "NODE_OPTIONS")) continue;
    out[k] = v;
  }
  return { ...out, ...own };
}
