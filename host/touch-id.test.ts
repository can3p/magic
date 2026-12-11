import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPER_EXIT } from "./grant-sheet.ts";
import { helperPath, parseVerdict, runTouchId } from "./touch-id.ts";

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

test("the verdict line decides as soon as it is printed, even if the helper does not exit", async () => {
  const slow = script("slow", "echo 'magic-auth: 1'; exec sleep 30");
  const t = Date.now();
  expect(await runTouchId(slow, "r", { killAfterMs: 5000 })).toBe(HELPER_EXIT.failed);
  expect(Date.now() - t).toBeLessThan(2000);
  expect(await runTouchId(script("slow-ok", "echo 'magic-auth: 0'; exec sleep 30"), "r")).toBe(
    HELPER_EXIT.ok,
  );
});

test("parseVerdict reads only a whole verdict line", () => {
  expect(parseVerdict("noise\nmagic-auth: 2\n")).toBe(2);
  for (const out of ["", "magic-auth: x\n", "say magic-auth: 0\n"]) expect(parseVerdict(out)).toBeUndefined();
});

test("build input: the Swift helper exits only through finish, which prints the verdict the host parses", () => {
  const src = readFileSync(join(import.meta.dir, "auth", "main.swift"), "utf8").replace(/\/\/.*$/gm, "");
  expect(src.match(/_exit\(/g)).toHaveLength(1);
  expect(src).not.toMatch(/[^_]exit\(/);
  const line = src.match(/say\(1, "(magic-auth: )\\\(code\)\\n"\)/);
  expect(line).not.toBeNull();
  for (const code of [0, 1, 2]) expect(parseVerdict(`${line?.[1]}${code}\n`)).toBe(code);
  expect(src).toContain("finish(success ? 0 : 1)");
  expect(src).toContain("finish(2)");
});
