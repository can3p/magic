// Builds the static site from the repo's Markdown: README.md is the landing page, docs/features.md the
// feature list, and every docs/guide/<feature>.md a guide page. Links between published pages point at
// their HTML; links to any other file in the repo point at it on GitHub.
//   bun website/build.ts [--out site]
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, posix, relative } from "node:path";

export type Page = { src: string; out: string };
export type SiteConfig = { repo: string; branch: string };

const ROOT = join(import.meta.dir, "..");
const TEMPLATE = join(import.meta.dir, "templates/page.html");

/** The pages to publish, as repo-relative source paths and site-relative output paths. */
export function pages(root: string): Page[] {
  const list: Page[] = [
    { src: "README.md", out: "index.html" },
    { src: "docs/features.md", out: "features.html" },
  ];
  const guideDir = join(root, "docs/guide");
  if (existsSync(guideDir)) {
    for (const name of readdirSync(guideDir).sort()) {
      if (!name.endsWith(".md") || name.startsWith("_")) continue;
      list.push({ src: `docs/guide/${name}`, out: `guide/${name.replace(/\.md$/, ".html")}` });
    }
  }
  return list;
}

/** Rewrites the relative hrefs and srcs of one page's HTML; absolute URLs and anchors are left alone. */
export function rewriteLinks(html: string, page: Page, all: Page[], cfg: SiteConfig): string {
  const bySrc = new Map(all.map((p) => [p.src, p.out]));
  return html.replace(/(href|src)="([^"]*)"/g, (whole, attr: string, url: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("#") || url === "") return whole;
    const [path = "", hash] = url.split("#");
    const target = posix.normalize(
      path.startsWith("/") ? path.slice(1) : posix.join(posix.dirname(page.src), path),
    );
    const out = bySrc.get(target);
    const suffix = hash === undefined ? "" : `#${hash}`;
    if (out) return `${attr}="${posix.relative(posix.dirname(page.out), out) || out}${suffix}"`;
    const kind = attr === "src" ? "raw" : "blob";
    return `${attr}="https://github.com/${cfg.repo}/${kind}/${cfg.branch}/${target}${suffix}"`;
  });
}

export function titleOf(md: string): string {
  return md.match(/^# +(.+?)\s*$/m)?.[1] ?? "Magic";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? "");
}

export function build(root: string, outDir: string, cfg: SiteConfig): Page[] {
  const template = readFileSync(TEMPLATE, "utf8");
  const list = pages(root);
  rmSync(outDir, { recursive: true, force: true });
  for (const page of list) {
    const md = readFileSync(join(root, page.src), "utf8");
    const base = posix.relative(posix.dirname(page.out), ".") || ".";
    const html = render(template, {
      title: escapeHtml(titleOf(md)),
      root: base,
      repo: cfg.repo,
      content: rewriteLinks(Bun.markdown.html(md), page, list, cfg),
    });
    const dest = join(outDir, page.out);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, html);
  }
  cpSync(join(import.meta.dir, "assets"), join(outDir, "assets"), { recursive: true });
  writeFileSync(join(outDir, ".nojekyll"), "");
  return list;
}

if (import.meta.main) {
  const i = process.argv.indexOf("--out");
  const out = normalize(i > 0 ? (process.argv[i + 1] ?? "site") : join(ROOT, "site"));
  const cfg = { repo: process.env.GITHUB_REPOSITORY ?? "can3p/magic", branch: "main" };
  const built = build(ROOT, out, cfg);
  console.log(`site: ${built.length} pages → ${relative(process.cwd(), out) || "."}`);
}
