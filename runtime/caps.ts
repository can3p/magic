// The capability transport on `__magic.caps` (task I): `cap.call` over the app's WebSocket, streams,
// the `cap.changed` status, and a shadow's calls sent through its parent page flagged `shadow`.
import { CapError, type CapTransport, type GrantStatus } from "../core/contracts.ts";

/** A transport that refuses every call: until the runtime wires the real one (task I). */
export function unavailableCaps(): CapTransport {
  const no = () => Promise.reject(new CapError("failed", "capabilities are not available here"));
  return {
    call: no,
    subscribe: () => ({ ready: no(), close() {} }),
    status: (): GrantStatus[] => [],
    onStatus: () => () => {},
  };
}
