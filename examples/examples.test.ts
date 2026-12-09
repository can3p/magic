import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AppJson, DEFAULT_ENTRY, isAppName, isAppPath } from "../core/contracts.ts";

const ROOT = import.meta.dir;
const ALLOWED_IMPORTS = ["magic", "preact", "preact/hooks", "@preact/signals"];
const SOURCE = /\.(ts|tsx|jsx)$/;

const apps = readdirSync(ROOT).filter((d) => statSync(join(ROOT, d)).isDirectory());

/** Every file of an app, relative to the app directory. */
function files(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const r = rel === "" ? name : `${rel}/${name}`;
    return statSync(join(dir, r)).isDirectory() ? files(dir, r) : [r];
  });
}

describe("examples", () => {
  test("there are the three reference apps", () => {
    expect(apps.sort()).toEqual(["calculator", "pomodoro", "todo"]);
  });

  for (const name of apps) {
    const dir = join(ROOT, name);

    test(`${name}: app.json is valid and named after its directory`, () => {
      const app = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as AppJson;
      expect(app.name).toBe(name);
      expect(isAppName(app.name)).toBe(true);
      expect(typeof app.title).toBe("string");
      expect(app.title.length).toBeGreaterThan(0);
      if (app.description !== undefined) expect(typeof app.description).toBe("string");
      const entry = app.entry ?? DEFAULT_ENTRY;
      expect(existsSync(join(dir, entry))).toBe(true);
      if (app.window) {
        for (const v of Object.values(app.window)) expect(typeof v).toBe("number");
      }
    });

    test(`${name}: every file is a legal app path, transpiles, and imports only allowed modules`, () => {
      for (const file of files(dir)) {
        expect(isAppPath(file)).toBe(true);
        if (!SOURCE.test(file)) continue;
        const source = readFileSync(join(dir, file), "utf8");
        const loader = file.endsWith("tsx") ? "tsx" : file.endsWith("jsx") ? "jsx" : "ts";
        const transpiler = new Bun.Transpiler({ loader });
        expect(() => transpiler.transformSync(source)).not.toThrow();
        // Explicit imports only: the JSX runtime is implicit and the core supplies it (preact/jsx-runtime).
        const bare = transpiler
          .scanImports(source)
          .filter((i) => i.kind === "import-statement" || i.kind === "dynamic-import")
          .map((i) => i.path)
          .filter((p) => !p.startsWith("."));
        expect(bare.filter((p) => !ALLOWED_IMPORTS.includes(p))).toEqual([]);
      }
    });
  }

  test("the todo and pomodoro apps keep their state with store()", () => {
    for (const name of ["todo", "pomodoro"]) {
      const source = readFileSync(join(ROOT, name, "main.tsx"), "utf8");
      expect(source).toContain("store(");
    }
  });
});
