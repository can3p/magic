// TS/TSX/JSX → JS with Bun.Transpiler (JSX through preact's automatic runtime). Transpile only: app code is
// never imported or evaluated here.
import { TRANSPILED, VERSION_PARAM } from "./contracts.ts";

export type TranspileError = { message: string; line?: number; column?: number };

const LOADERS = { ".ts": "ts", ".tsx": "tsx", ".jsx": "jsx" } as const;
const tsconfig = { compilerOptions: { jsx: "react-jsx", jsxImportSource: "preact" } };
const transpilers = new Map<string, Bun.Transpiler>();

export const isTranspiled = (path: string): boolean => TRANSPILED.some((e) => path.endsWith(e));

function transpilerFor(path: string): Bun.Transpiler {
  const ext = path.slice(path.lastIndexOf(".")) as keyof typeof LOADERS;
  let t = transpilers.get(ext);
  if (!t) {
    t = new Bun.Transpiler({ loader: LOADERS[ext], tsconfig, autoImportJSX: true } as ConstructorParameters<
      typeof Bun.Transpiler
    >[0]);
    transpilers.set(ext, t);
  }
  return t;
}

// Relative specifiers in the transpiled output: `from "./x"`, bare `import "./x"` and `import("./x")` with a
// literal. Bun prints string literals with double quotes.
const RELATIVE_IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)"(\.{1,2}\/[^"\\\n]*)"/g;

/** Make every relative import in `js` carry `?v=<v>`, so a new `v` loads the app's modules afresh. */
export function versionImports(js: string, v: string): string {
  const param = `${VERSION_PARAM}=${encodeURIComponent(v)}`;
  return js.replace(RELATIVE_IMPORT, (_all, head: string, spec: string) => {
    const hash = spec.indexOf("#");
    const base = hash < 0 ? spec : spec.slice(0, hash);
    const tail = hash < 0 ? "" : spec.slice(hash);
    return `${head}"${base}${base.includes("?") ? "&" : "?"}${param}${tail}"`;
  });
}

/**
 * Returns the JS, or the first syntax error with its position (both 1-based). With `v`, relative imports
 * carry `?v=<v>` ({@link versionImports}).
 */
export function transpile(
  path: string,
  source: string,
  v?: string,
): { js: string } | { error: TranspileError } {
  try {
    const js = transpilerFor(path).transformSync(source);
    return { js: v ? versionImports(js, v) : js };
  } catch (e) {
    const err = e as {
      message?: string;
      line?: number;
      column?: number;
      position?: { line: number; column: number };
    };
    const pos = err.position;
    return {
      error: {
        message: String(err.message ?? e),
        ...(pos ? { line: pos.line, column: pos.column } : {}),
      },
    };
  }
}
