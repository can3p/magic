// Host-side hardening that does not depend on the app runtime (which is not a trust boundary).

/** WebRTC gives a page a two-way channel (TURN) that the CSP does not govern. */
export const WEBRTC_APIS = [
  "RTCPeerConnection",
  "webkitRTCPeerConnection",
  "RTCDataChannel",
  "RTCSessionDescription",
  "RTCIceCandidate",
] as const;

/**
 * A script for the host to inject at document start into every frame of an app window, before page code.
 * It expects a `window` variable; each API becomes a frozen `undefined` property.
 */
export function webrtcStripScript(): string {
  return `(function(){var names=${JSON.stringify(WEBRTC_APIS)};for(var i=0;i<names.length;i++){try{delete window[names[i]];}catch(e){}try{Object.defineProperty(window,names[i],{value:undefined,writable:false,configurable:false,enumerable:false});}catch(e){}}})();`;
}

/** The same script as a self-contained program for the real webview (window is the global there). */
export const WEBRTC_PRELOAD = webrtcStripScript();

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
