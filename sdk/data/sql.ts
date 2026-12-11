// Loads sql.js (SQLite as wasm) once. In the page the wasm is fetched from the lib dir, next to the
// module that holds this code (sdk/build.ts copies it there); tests pass the bytes with sqlOptions.

import type { SqlJsStatic } from "sql.js";

type InitOptions = { wasmBinary?: ArrayBuffer | Uint8Array; locateFile?: (file: string) => string };

let options: InitOptions | undefined;
let loading: Promise<SqlJsStatic> | undefined;

/** For tests and hosts without the lib dir: how to find the wasm. Call before the first load. */
export function sqlOptions(o: InitOptions | undefined): void {
  options = o;
  loading = undefined;
}

export function loadSql(): Promise<SqlJsStatic> {
  loading ??= import("sql.js").then((m) => {
    const init = (m as unknown as { default: (o?: object) => Promise<SqlJsStatic> }).default;
    return init(options ?? { locateFile: (file: string) => new URL(file, import.meta.url).href });
  });
  return loading;
}
