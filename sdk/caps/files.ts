// `files` for apps (task E2): granted paths only. Linked sources (`as` in app.json) appear in query().
import type { Bytes, FileEntry, FileEvent, FileStat } from "../../core/contracts.ts";

export type { FileEntry, FileEvent, FileStat };

const todo = (): never => {
  throw new Error("files is not implemented yet");
};

export const files = {
  read: (_path: string, _opts?: { as?: "text" | "bytes" }): Promise<string | Bytes> => todo(),
  stat: (_path: string): Promise<FileStat> => todo(),
  list: (_path: string): Promise<FileEntry[]> => todo(),
  /** Calls `fn` on each change; returns a function that stops watching. */
  watch: (_path: string, _fn: (e: FileEvent) => void): (() => void) => todo(),
  write: (_path: string, _content: string | Bytes): Promise<void> => todo(),
};
