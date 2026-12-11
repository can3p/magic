// `net` for apps: requests through the core to granted hosts only. Plain calls over `__magic.caps`; the
// core does every check (core/drivers/net/).
import type { CapMethods, CapTransport, Json, RuntimeGlobal } from "../../core/contracts.ts";

type Fetch = CapMethods["net"]["fetch"];
export type NetInit = Omit<Fetch["args"], "url">;
export type NetResponse = Fetch["result"];

function caps(): CapTransport {
  const rt = (globalThis as { __magic?: RuntimeGlobal }).__magic;
  if (!rt?.caps) throw new Error("net: capabilities are not available here (no Magic runtime)");
  return rt.caps;
}

const call = async (url: string, init?: NetInit): Promise<NetResponse> =>
  (await caps().call("net", "fetch", { ...init, url } as Json)) as NetResponse;

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const net = {
  /** A request through the core. Rejects with a CapError when the host isn't granted. */
  fetch: (url: string, init?: NetInit): Promise<NetResponse> => call(url, init),
  /** GET and parse JSON. */
  json: async <T = unknown>(url: string): Promise<T> => (await call(url, { as: "json" })).body as T,
  /** GET and parse HTML with DOMParser: the page's scripts never run. */
  html: async (url: string): Promise<Document> => {
    const res = await call(url, { as: "text" });
    return new DOMParser().parseFromString(String(res.body), "text/html");
  },
  /** GET an image; resolves to a blob: URL for <img src>. */
  image: async (url: string): Promise<string> => {
    const res = await call(url, { as: "bytes" });
    const bytes = fromBase64((res.body as { base64: string }).base64);
    const type = res.headers["content-type"] ?? "application/octet-stream";
    return URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  },
  /** Open a URL on a granted host in the default browser. */
  open: async (url: string): Promise<void> => {
    await caps().call("net", "open", { url });
  },
};
