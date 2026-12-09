// Docs checks, run by check-q. Fails, with one `✗` line per problem, when:
// - a guide in docs/guide/ is not listed in docs/features.md, or features.md lists a missing guide;
// - a guide lacks one of the required sections, or its `Try it` has no numbered steps;
// - a relative Markdown link in the repo's docs points at a file that doesn't exist.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

export const REQUIRED_SECTIONS = ["What it does", "Try it", "Limits"];
const GUIDE_DIR = "docs/guide";
const FEATURES = "docs/features.md";
const SKIP_DIRS = new Set(["node_modules", ".git", ".q", "site", "dist", "worktrees"]);

/** Every Markdown file under `dir`, as paths relative to `root`. */
export function markdownFiles(root: string, dir = "."): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = join(dir, name);
    if (statSync(join(root, rel)).isDirectory()) out.push(...markdownFiles(root, rel));
    else if (name.endsWith(".md")) out.push(normalize(rel));
  }
  return out.sort();
}

/** Link targets in Markdown, skipping code spans, fenced blocks, URLs with a scheme and pure anchors. */
export function relativeLinks(md: string): string[] {
  const text = md.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const out: string[] = [];
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1] ?? "";
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    out.push(target.split("#")[0] ?? "");
  }
  return out;
}

export function checkLinks(root: string, files: string[]): string[] {
  const errors: string[] = [];
  for (const file of files) {
    for (const target of relativeLinks(readFileSync(join(root, file), "utf8"))) {
      const resolved = target.startsWith("/") ? target.slice(1) : join(dirname(file), target);
      if (!existsSync(join(root, resolved))) errors.push(`✗ ${file}: broken link ${target}`);
    }
  }
  return errors;
}

/** `## ` headings of a Markdown file. */
export function sections(md: string): string[] {
  return [...md.matchAll(/^## +(.+?)\s*$/gm)].map((m) => m[1] ?? "");
}

export function checkGuide(file: string, md: string): string[] {
  const errors: string[] = [];
  const have = sections(md);
  for (const s of REQUIRED_SECTIONS) {
    if (!have.includes(s)) errors.push(`✗ ${file}: missing section "## ${s}"`);
  }
  const tryIt = md.split(/^## +Try it\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  if (have.includes("Try it") && !/^\s*1\. /m.test(tryIt)) {
    errors.push(`✗ ${file}: "Try it" has no numbered steps`);
  }
  return errors;
}

/** Guides that docs/features.md links to, relative to the repo root. */
export function listedGuides(featuresMd: string): string[] {
  return relativeLinks(featuresMd)
    .map((t) => normalize(join("docs", t)))
    .filter((p) => p.startsWith(`${GUIDE_DIR}/`));
}

export function checkFeatures(root: string): string[] {
  const errors: string[] = [];
  const guides = existsSync(join(root, GUIDE_DIR))
    ? readdirSync(join(root, GUIDE_DIR))
        .filter((n) => n.endsWith(".md") && !n.startsWith("_"))
        .map((n) => join(GUIDE_DIR, n))
    : [];
  if (!existsSync(join(root, FEATURES))) return [`✗ ${FEATURES} is missing`];
  const listed = new Set(listedGuides(readFileSync(join(root, FEATURES), "utf8")));
  for (const g of guides) {
    if (!listed.has(g)) errors.push(`✗ ${g}: not listed in ${FEATURES}`);
    errors.push(...checkGuide(g, readFileSync(join(root, g), "utf8")));
  }
  return errors;
}

export function checkAll(root: string): { errors: string[]; files: number } {
  const files = markdownFiles(root);
  return { errors: [...checkFeatures(root), ...checkLinks(root, files)], files: files.length };
}

if (import.meta.main) {
  const root = relative(process.cwd(), join(import.meta.dir, "..")) || ".";
  const { errors, files } = checkAll(root);
  for (const e of errors) console.log(e);
  if (errors.length) process.exit(1);
  console.log(`docs: ok ${files} files`);
}
