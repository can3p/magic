// `files` for apps: plain calls over `__magic.caps`; the core does every check (core/drivers/files/).
// Linked sources (`as` in app.json) are loaded by sdk/data/linked.ts, which uses the same transport.
import type {
  Bytes,
  CapTransport,
  FileEntry,
  FileEvent,
  FileStat,
  Json,
  RuntimeGlobal,
} from "../../core/contracts.ts";

export type { FileEntry, FileEvent, FileStat };

function caps(): CapTransport {
  const rt = (globalThis as { __magic?: RuntimeGlobal }).__magic;
  if (!rt?.caps) throw new Error("files: capabilities are not available here (no Magic runtime)");
  return rt.caps;
}

export const files = {
  /** Text by default; `{ as: "bytes" }` gives `{ base64 }`. Rejects with a CapError when not granted. */
  read: async (path: string, opts?: { as?: "text" | "bytes" }): Promise<string | Bytes> =>
    (await caps().call("files", "read", { path, ...(opts?.as ? { as: opts.as } : {}) })) as string | Bytes,
  stat: async (path: string): Promise<FileStat> => (await caps().call("files", "stat", { path })) as FileStat,
  list: async (path: string): Promise<FileEntry[]> =>
    (await caps().call("files", "list", { path })) as FileEntry[],
  /** Calls `fn` on each change; returns a function that stops watching. */
  watch(path: string, fn: (e: FileEvent) => void): () => void {
    const sub = caps().subscribe("files", "watch", { path }, (d) => fn(d as FileEvent));
    sub.ready.catch((e) => console.warn(`files.watch ${path}: ${e instanceof Error ? e.message : e}`));
    return () => sub.close();
  },
  write: async (path: string, content: string | Bytes): Promise<void> => {
    await caps().call("files", "write", { path, content: content as Json });
  },
};
