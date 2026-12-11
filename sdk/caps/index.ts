// Capabilities in the SDK (task K): the wrappers, and the app's grant states as a signal.
import { type Signal, signal } from "@preact/signals";
import type { CapTransport, DriverKey, GrantStatus, RuntimeGlobal } from "../../core/contracts.ts";

export { files } from "./files.ts";
export { net } from "./net.ts";
export { notify } from "./notifications.ts";

/** The status signal, and the transport it was read from (a different transport starts a new one). */
let tracked: { transport: CapTransport; status: Signal<GrantStatus[]> } | undefined;

function statusSignal(): Signal<GrantStatus[]> {
  const transport = (globalThis as { __magic?: RuntimeGlobal }).__magic?.caps;
  if (!transport) throw new Error("capabilities are not available here (no Magic runtime)");
  if (tracked?.transport !== transport) {
    const status = signal(transport.status());
    // Each `cap.changed` (a decision, a revoke, a request dropped) sets the signal, so readers re-render.
    transport.onStatus((grants) => {
      status.value = grants;
    });
    tracked = { transport, status };
  }
  return tracked.status;
}

/** The app's requested items and their states; re-renders readers when the user decides. */
export const capabilities = (): GrantStatus[] => statusSignal().value;

/** Is `driver` (and `item`, if given) allowed? Re-renders readers when the user decides. */
export const granted = (driver: DriverKey, item?: string): boolean =>
  statusSignal().value.some(
    (g) => g.driver === driver && (item === undefined || g.item === item) && g.state === "allowed",
  );
