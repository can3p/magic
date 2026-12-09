import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkAll, checkGuide, relativeLinks } from "./docs-check.ts";

const GOOD_GUIDE =
  "# X\n\n## What it does\n\nIt.\n\n## Try it\n\n1. Do. *You see:* it.\n\n## Limits\n\nNone.\n";

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "docs-check-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

describe("relativeLinks", () => {
  test("skips URLs, anchors and code, and drops the fragment", () => {
    const md =
      '[a](b.md#x) [u](https://x.y) [h](#top) `[c](code.md)`\n```\n[d](fenced.md)\n```\n[e](../e.md "t")';
    expect(relativeLinks(md)).toEqual(["b.md", "../e.md"]);
  });
});

describe("checkGuide", () => {
  test("a complete guide passes", () => {
    expect(checkGuide("g.md", GOOD_GUIDE)).toEqual([]);
  });

  test("reports each missing section", () => {
    expect(checkGuide("g.md", "## Try it\n\n1. x\n")).toEqual([
      '✗ g.md: missing section "## What it does"',
      '✗ g.md: missing section "## Limits"',
    ]);
  });

  test("Try it needs numbered steps in its own section", () => {
    const md = "## What it does\n\n## Try it\n\nJust look.\n\n## Limits\n\n1. not a step\n";
    expect(checkGuide("g.md", md)).toEqual(['✗ g.md: "Try it" has no numbered steps']);
  });
});

describe("checkAll", () => {
  test("a listed, complete guide with good links passes", () => {
    const root = repo({
      "docs/features.md": "| f | [guide](guide/f.md) |",
      "docs/guide/f.md": GOOD_GUIDE,
      "README.md": "[f](docs/guide/f.md)",
    });
    expect(checkAll(root).errors).toEqual([]);
  });

  test("reports an unlisted guide, a broken link and skips the template", () => {
    const root = repo({
      "docs/features.md": "nothing",
      "docs/guide/f.md": GOOD_GUIDE,
      "docs/guide/_template.md": "## Try it\n",
      "README.md": "[gone](docs/gone.md)",
    });
    expect(checkAll(root).errors).toEqual([
      "✗ docs/guide/f.md: not listed in docs/features.md",
      "✗ README.md: broken link docs/gone.md",
    ]);
  });

  test("a listed guide that doesn't exist is a broken link", () => {
    const root = repo({ "docs/features.md": "[g](guide/missing.md)" });
    expect(checkAll(root).errors).toEqual(["✗ docs/features.md: broken link guide/missing.md"]);
  });
});
