// The host's own hardening of app windows (WebRTC removal) and of the core's spawn environment.
import { describe, expect, test } from "bun:test";
import { coreEnv, WEBRTC_APIS, webrtcStripScript } from "./hardening.ts";

type FakeWindow = Record<string, unknown> & { frames: FakeWindow[] };
function fakeWindow(): FakeWindow {
  const w = { frames: [] } as unknown as FakeWindow;
  for (const n of WEBRTC_APIS) w[n] = class {};
  w.fetch = () => 1;
  return w;
}
const run = (w: object) => new Function("window", `${webrtcStripScript()}`)(w);

describe("webrtcStripScript", () => {
  test("removes every WebRTC API from the window, and they cannot be put back", () => {
    expect(WEBRTC_APIS).toContain("RTCPeerConnection");
    expect(WEBRTC_APIS).toContain("webkitRTCPeerConnection");
    const w = fakeWindow();
    run(w);
    for (const n of WEBRTC_APIS) expect(typeof w[n]).toBe("undefined");
    expect(() => {
      w.RTCPeerConnection = class {};
    }).toThrow();
    expect(typeof w.RTCPeerConnection).toBe("undefined");
    expect(typeof w.fetch).toBe("function");
  });
  test("runs in an iframe's window too (the script is injected per frame)", () => {
    const frame = fakeWindow();
    run(frame);
    for (const n of WEBRTC_APIS) expect(typeof frame[n]).toBe("undefined");
  });
  test("survives a window where an API is already missing", () => {
    const w = fakeWindow();
    delete w.RTCDataChannel;
    expect(() => run(w)).not.toThrow();
    expect(typeof w.RTCPeerConnection).toBe("undefined");
  });
});

describe("coreEnv", () => {
  const env = {
    HOME: "/h",
    PATH: "/bin",
    TMPDIR: "/t",
    LANG: "C",
    MAGIC_DATA_DIR: "/evil",
    MAGIC_APPS_DIR: "/evil",
    BUN_OPTIONS: "--preload /evil.js",
    BUN_CONFIG_X: "1",
    NODE_OPTIONS: "--require /evil.js",
    MAGIC_HOST_REPORT: "1",
  };
  test("a release build drops MAGIC_*, BUN_* and NODE_OPTIONS and keeps the rest", () => {
    const e = coreEnv(env, false, { MAGIC_LIB_DIR: "/lib" });
    expect(e).toEqual({ HOME: "/h", PATH: "/bin", TMPDIR: "/t", LANG: "C", MAGIC_LIB_DIR: "/lib" });
  });
  test("a CI build keeps the environment", () => {
    const e = coreEnv(env, true, { MAGIC_LIB_DIR: "/lib" });
    expect(e.MAGIC_DATA_DIR).toBe("/evil");
    expect(e.BUN_OPTIONS).toBe("--preload /evil.js");
    expect(e.MAGIC_LIB_DIR).toBe("/lib");
  });
  test("the host's own values win over the inherited ones", () => {
    expect(coreEnv({ MAGIC_LIB_DIR: "/x" }, true, { MAGIC_LIB_DIR: "/lib" }).MAGIC_LIB_DIR).toBe("/lib");
  });
});

describe("host-mac.yml", () => {
  test("probes WebRTC in an app page and an iframe and records both in the report checks", async () => {
    const yml = await Bun.file(`${import.meta.dir}/../.github/workflows/host-mac.yml`).text();
    expect(yml).toContain("typeof RTCPeerConnection");
    expect(yml).toContain("f.contentWindow.RTCPeerConnection");
    expect(yml).toContain("webrtcRemovedInPage: $webrtcPage");
    expect(yml).toContain("webrtcRemovedInIframe: $webrtcFrame");
  });
});
