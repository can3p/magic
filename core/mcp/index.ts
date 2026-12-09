// Stub fixed by task A so the core can wire the bridge; task D replaces the body.
import type { StartBridge } from "../contracts.ts";

export const startBridge: StartBridge = async () => {
  throw new Error("MCP bridge not implemented yet (M1 task D)");
};
