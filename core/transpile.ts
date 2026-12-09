// TS/TSX/JSX → JS with Bun.Transpiler (JSX through preact's automatic runtime). Transpile only: app code is
// never imported or evaluated here.
import { TRANSPILED } from "./contracts.ts";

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

/** Returns the JS, or the first syntax error with its position (both 1-based). */
export function transpile(path: string, source: string): { js: string } | { error: TranspileError } {
  try {
    return { js: transpilerFor(path).transformSync(source) };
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
