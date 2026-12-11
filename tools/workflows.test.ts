// Every GitHub workflow must parse: GitHub reports a file it can't parse only as a failed run, after the
// push or release that should have started it (it happened twice: an unquoted ": " inside a step's name or run line).
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", ".github", "workflows");

for (const file of readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))) {
  test(`${file} parses, with on and jobs`, () => {
    const wf = Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;
    expect(wf.on ?? wf.true).toBeDefined();
    expect(Object.keys((wf.jobs ?? {}) as object).length).toBeGreaterThan(0);
  });
}
