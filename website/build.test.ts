import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build, type Page, pages, rewriteLinks, titleOf } from "./build.ts";

const cfg = { repo: "o/r", branch: "main" };
const all: Page[] = [
  { src: "README.md", out: "index.html" },
  { src: "docs/features.md", out: "features.html" },
  { src: "docs/guide/a.md", out: "guide/a.html" },
];

describe("rewriteLinks", () => {
  test("links between published pages point at their HTML, relative to the page", () => {
    const readme = all[0] as Page;
    const guide = all[2] as Page;
    expect(rewriteLinks('<a href="docs/guide/a.md#try-it">', readme, all, cfg)).toBe(
      '<a href="guide/a.html#try-it">',
    );
    expect(rewriteLinks('<a href="../features.md">', guide, all, cfg)).toBe('<a href="../features.html">');
    expect(rewriteLinks('<a href="../../README.md">', guide, all, cfg)).toBe('<a href="../index.html">');
  });

  test("other repo files point at GitHub; images at their raw file", () => {
    const readme = all[0] as Page;
    expect(rewriteLinks('<a href="docs/brief.md">', readme, all, cfg)).toBe(
      '<a href="https://github.com/o/r/blob/main/docs/brief.md">',
    );
    expect(rewriteLinks('<img src="docs/x.png">', readme, all, cfg)).toBe(
      '<img src="https://github.com/o/r/raw/main/docs/x.png">',
    );
  });

  test("absolute URLs and anchors are untouched", () => {
    const html = '<a href="https://x.y/a.md"><a href="#top"><a href="mailto:a@b">';
    expect(rewriteLinks(html, all[0] as Page, all, cfg)).toBe(html);
  });
});

describe("titleOf", () => {
  test("is the first h1, or Magic", () => {
    expect(titleOf("intro\n# Trip planner \n## x")).toBe("Trip planner");
    expect(titleOf("no heading")).toBe("Magic");
  });
});

describe("build", () => {
  test("publishes the landing page, features and guides but not the template", () => {
    const root = mkdtempSync(join(tmpdir(), "site-src-"));
    const files: Record<string, string> = {
      "README.md": "# Magic <3\n\nSee [the guide](docs/guide/timer.md).",
      "docs/features.md": "# Features\n\n| Timer | [guide](guide/timer.md) |",
      "docs/guide/timer.md": "# Timer\n\n## Try it\n\n1. Go.",
      "docs/guide/_template.md": "# Template",
    };
    for (const [p, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), body);
    }
    expect(pages(root).map((p) => p.out)).toEqual(["index.html", "features.html", "guide/timer.html"]);

    const out = join(root, "site");
    build(root, out, cfg);
    const index = readFileSync(join(out, "index.html"), "utf8");
    expect(index).toContain("<title>Magic &lt;3 · Magic</title>");
    expect(index).toContain('href="https://github.com/o/r/releases/latest"');
    expect(index).toContain('href="guide/timer.html"');
    const guide = readFileSync(join(out, "guide/timer.html"), "utf8");
    expect(guide).toContain('href="../assets/style.css"');
    expect(guide).toContain("<ol>");
    expect(readFileSync(join(out, "assets/style.css"), "utf8")).toContain("--accent");
  });
});
