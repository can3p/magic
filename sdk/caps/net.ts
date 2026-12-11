// `net` for apps (task D): requests through the core to granted hosts only.
import type { CapMethods } from "../../core/contracts.ts";

type Fetch = CapMethods["net"]["fetch"];
export type NetInit = Omit<Fetch["args"], "url">;
export type NetResponse = Fetch["result"];

const todo = (): never => {
  throw new Error("net is not implemented yet");
};

export const net = {
  /** A request through the core. Rejects with a CapError when the host isn't granted. */
  fetch: (_url: string, _init?: NetInit): Promise<NetResponse> => todo(),
  /** GET and parse JSON. */
  json: <T = unknown>(_url: string): Promise<T> => todo(),
  /** GET and parse HTML with DOMParser: the page's scripts never run. */
  html: (_url: string): Promise<Document> => todo(),
  /** GET an image; resolves to a blob: URL for <img src>. */
  image: (_url: string): Promise<string> => todo(),
  /** Open a URL on a granted host in the default browser. */
  open: (_url: string): Promise<void> => todo(),
};
