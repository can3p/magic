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
  test("there are the five reference apps", () => {
    expect(apps.sort()).toEqual(["calculator", "pomodoro", "todo", "trip", "weather"]);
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
    for (const name of ["todo", "pomodoro", "trip"]) {
      const source = readFileSync(join(ROOT, name, "main.tsx"), "utf8");
      expect(source).toContain("store(");
    }
  });

  test("trip: user data in collections, a bundled dataset with stable ids, and checks", () => {
    const dir = join(ROOT, "trip");
    const read = (f: string) => readFileSync(join(dir, f), "utf8");
    const sources = files(dir)
      .filter((f) => SOURCE.test(f))
      .map(read)
      .join("\n");
    expect(sources).toContain(
      'collection<{ name: string; start: string; end: string; notes: string }>("trips")',
    );
    expect(sources).toMatch(/collection<[^>]*>\("wishlist", \{ of: "places" \}\)/);
    expect(sources).toMatch(/^dataset\("places"\);$/m);
    expect(sources).toContain("FROM places p LEFT JOIN wishlist w");

    const meta = JSON.parse(read("data/places/dataset.json")) as {
      name: string;
      file: string;
      id: string;
      rows: number;
      license: string;
      columns: { name: string }[];
    };
    expect(meta.name).toBe("places");
    expect(meta.license).toBe("CC0-1.0");
    const [header, ...rows] = read(`data/places/${meta.file}`).trim().split("\n");
    const cols = (header ?? "").split(",");
    expect(cols).toEqual(meta.columns.map((c) => c.name));
    expect(rows.length).toBe(meta.rows);
    const ids = rows.map((r) => r.split(",")[cols.indexOf(meta.id)]);
    expect(new Set(ids).size).toBe(ids.length);

    const checks = read("checks.ts");
    expect(checks).toContain("export default checks(");
    expect((checks.match(/^ {2}"[^"]+": async/gm) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  test("weather: asks for the fixture API host and notifications, and uses net and notify", () => {
    const dir = join(ROOT, "weather");
    const app = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as AppJson;
    expect(app.capabilities).toEqual({ net: ["127.0.0.1:8402"], notifications: true });
    const source = readFileSync(join(dir, "main.tsx"), "utf8");
    expect(source).toContain("net.json<Forecast>(");
    expect(source).toContain("notify({");
    expect(source).toContain("http://127.0.0.1:8402");
    expect(source).toContain('granted("net")');
  });
});
