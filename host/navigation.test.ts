import { expect, test } from "bun:test";
import { navigationAllowed, navigationRules, openableUrl } from "./navigation.ts";

const app = "http://127.0.0.1:41003/";

test("an app's page may navigate within its own origin and to blank frames", () => {
  for (const url of [
    "http://127.0.0.1:41003/",
    "http://127.0.0.1:41003/?v=abc",
    "http://127.0.0.1:41003/page#x",
    "blob:http://127.0.0.1:41003/5b7f5a4e-0000-4000-8000-000000000000",
    "about:blank",
    "about:srcdoc",
  ])
    expect(navigationAllowed(app, url)).toBe(true);
});

test("any other origin is refused: other sites, another app's port, other schemes, nothing", () => {
  for (const url of [
    "https://example.com/",
    "http://127.0.0.1:41004/",
    "http://localhost:41003/",
    "https://127.0.0.1:41003/",
    "http://127.0.0.1/",
    "file:///etc/passwd",
    "data:text/html,<h1>hi</h1>",
    "blob:https://example.com/x",
    "javascript:alert(1)",
    "not a url",
    "",
    undefined,
  ])
    expect(navigationAllowed(app, url)).toBe(false);
});

test("navigation rules block everything first, then allow the app's origin", () => {
  expect(navigationRules(app)).toEqual([
    "^*",
    "http://127.0.0.1:41003/*",
    "blob:http://127.0.0.1:41003/*",
    "about:blank",
    "about:srcdoc",
  ]);
});

test("open.url hands only http(s) URLs to the default browser", () => {
  expect(openableUrl("https://api.example.com/x?y=1")).toBe(true);
  expect(openableUrl("http://news.fixture.test:8401/")).toBe(true);
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "magic://x",
    "x-apple.systempreferences:",
    "nope",
  ])
    expect(openableUrl(url)).toBe(false);
});
