import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPER_EXIT } from "./grant-sheet.ts";
import { helperPath, runTouchId } from "./touch-id.ts";

const dir = mkdtempSync(join(tmpdir(), "magic-touchid-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const script = (name: string, body: string) => {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
};

test("the helper sits in the app's resources as auth/magic-auth", () => {
  expect(helperPath("/Applications/Magic.app/Contents/Resources/app")).toBe(
    "/Applications/Magic.app/Contents/Resources/app/auth/magic-auth",
  );
});

test("passes the reason and its own timeout, and resolves with the exit code", async () => {
  const out = join(dir, "args");
  const h = script("ok", `printf '%s|%s' "$1" "$2" > "${out}"; exit 0`);
  expect(await runTouchId(h, "allow Weather to read ~/x", { timeoutS: 7 })).toBe(HELPER_EXIT.ok);
  expect(readFileSync(out, "utf8")).toBe("allow Weather to read ~/x|7");
  expect(await runTouchId(script("cancel", "exit 1"), "r")).toBe(HELPER_EXIT.failed);
  expect(await runTouchId(script("none", "exit 2"), "r")).toBe(HELPER_EXIT.unavailable);
});

test("a missing helper is unavailable; one that hangs is killed and failed", async () => {
  expect(await runTouchId(join(dir, "absent"), "r")).toBe(HELPER_EXIT.unavailable);
  const hang = script("hang", "exec sleep 30");
  expect(await runTouchId(hang, "r", { killAfterMs: 100 })).toBe(HELPER_EXIT.failed);
});

test("the Swift helper asks LocalAuthentication for device-owner authentication and exits 0, 1 or 2", () => {
  const src = readFileSync(join(import.meta.dir, "auth", "main.swift"), "utf8");
  expect(src).toContain("import LocalAuthentication");
  expect(src).toMatch(/evaluatePolicy\(\.deviceOwnerAuthentication, localizedReason: reason\)/);
  expect(src).toContain("exit(success ? 0 : 1)");
  expect(src).toContain("exit(2)");
  expect(src).toContain("context.invalidate()");
});
