// Builds the lib dir the apps load: `bun sdk/build.ts [outDir]` (default sdk/dist, git-ignored).
// The import entries share chunks, so preact is one instance for the SDK, the runtime-free apps and
// the signals integration. runtime.js is an IIFE; REFERENCE.md is copied from sdk/REFERENCE.md.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LIB_FILES } from "../core/contracts.ts";

const HERE = import.meta.dir;
export const DEFAULT_OUT = join(HERE, "dist");

/** One facade per import: sdk/entries/<file name without .js>.ts, so the output name is the LIB_FILES name. */
const importEntries = () =>
  Object.values(LIB_FILES.imports).map((file) => join(HERE, "entries", file.replace(/\.js$/, ".ts")));

export async function build(outDir: string = DEFAULT_OUT): Promise<void> {
  mkdirSync(outDir, { recursive: true });

  const imports = await Bun.build({
    entrypoints: importEntries(),
    outdir: outDir,
    target: "browser",
    format: "esm",
    splitting: true,
    naming: { entry: "[name].[ext]", chunk: "chunk-[hash].[ext]" },
  });
  if (!imports.success) throw new AggregateError(imports.logs, "sdk build failed (imports)");

  const runtime = await Bun.build({
    entrypoints: [join(HERE, "..", "runtime", "index.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!runtime.success) throw new AggregateError(runtime.logs, "sdk build failed (runtime)");
  const [runtimeOut] = runtime.outputs;
  if (!runtimeOut) throw new Error("sdk build: no runtime output");
  await Bun.write(join(outDir, LIB_FILES.runtime), await runtimeOut.text());

  copyFileSync(join(HERE, "REFERENCE.md"), join(outDir, LIB_FILES.reference));
}

if (import.meta.main) {
  const out = process.argv[2] ?? DEFAULT_OUT;
  await build(out);
  console.log(`sdk: built ${out}`);
}
