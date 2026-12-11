import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const onboarding = readFileSync(`${import.meta.dir}/onboarding/index.html`, "utf8");
const launcher = readFileSync(`${import.meta.dir}/app/src/launcher/index.html`, "utf8");

test("the onboarding page is titled Welcome to Magic and hints where the command appears", () => {
  expect(onboarding).toContain("<title>Welcome to Magic</title>");
  expect(onboarding).toMatch(/<code id="cmd"[^>]*>The command appears here when you click\.<\/code>/);
  expect(onboarding).not.toMatch(/<code id="cmd"[^>]*hidden/);
});

test("the launcher footer shows the version and the update button from the model", () => {
  expect(launcher).toContain('id="version"');
  expect(launcher).toContain('id="update"');
  expect(launcher).toContain('"/update"');
  expect(launcher).toContain('"/update/" + action');
});

test("the grant sheet page reads its model, offers Allow / Deny per row and posts the choices on Done", () => {
  const sheet = readFileSync(`${import.meta.dir}/app/src/sheet/index.html`, "utf8");
  expect(sheet).toContain('base + "/model"');
  expect(sheet).toContain('["allow", "deny"]');
  expect(sheet).toContain('id="done"');
  expect(sheet).toContain('base + "/done"');
  expect(sheet).toContain("JSON.stringify({ choices })");
});
