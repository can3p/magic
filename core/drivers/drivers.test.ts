// Holds every driver to the recipe (core/drivers/README.md): a complete Driver under its key, the
// methods the contracts name, an SDK wrapper and a section in the SDK reference.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAP_METHOD_NAMES, DRIVER_KEYS } from "../contracts.ts";
import { DRIVERS } from "./index.ts";

const root = join(import.meta.dir, "..", "..");
const reference = readFileSync(join(root, "sdk", "REFERENCE.md"), "utf8");

describe.each([...DRIVER_KEYS])("driver %s", (key) => {
  const d = DRIVERS[key];

  test("is registered under its key", () => {
    expect(d.key).toBe(key);
    expect(typeof d.items).toBe("function");
  });

  test("has exactly the methods the contracts name, each complete", () => {
    expect(Object.keys(d.methods).sort()).toEqual([...CAP_METHOD_NAMES[key]].map(String).sort());
    for (const m of Object.values(d.methods)) {
      expect(["read", "write"]).toContain(m.kind);
      for (const f of [m.parse, m.cover, m.run, m.summary]) expect(typeof f).toBe("function");
    }
  });

  test("has an SDK wrapper and a reference section", () => {
    expect(existsSync(join(root, "sdk", "caps", `${key}.ts`))).toBe(true);
    expect(reference).toContain(`### \`${key}\``);
  });
});
