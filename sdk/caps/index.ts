// Capabilities in the SDK (task K): the wrappers, and the app's grant states as a signal.
import type { DriverKey, GrantStatus } from "../../core/contracts.ts";

export { files } from "./files.ts";
export { net } from "./net.ts";
export { notify } from "./notifications.ts";

const todo = (): never => {
  throw new Error("capabilities are not implemented yet");
};

/** The app's requested items and their states; re-renders readers when the user decides. */
export const capabilities = (): GrantStatus[] => todo();
/** Is `driver` (and `item`, if given) allowed? */
export const granted = (_driver: DriverKey, _item?: string): boolean => todo();
