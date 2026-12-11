// Fixture News: plain server-rendered HTML with no scripts. Listing pages hold 20 posts each, with a
// "More" link to the next page; /item/<id> is the detail page. Everything is deterministic.

import { PAGE_COUNT, POSTS, type Post, pageOf } from "./posts.ts";

const HEAD = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Fixture News</title>
</head>
<body>
<header><h1><a href="/">Fixture News</a></h1></header>
<main>`;

const FOOT = `</main>
</body>
</html>
`;

function page(body: string, status = 200): Response {
  return new Response(`${HEAD}\n${body}\n${FOOT}`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function notFound(what: string): Response {
  return page(`<p class="error">Not found: ${what}</p>`, 404);
}

function postRow(post: Post): string {
  return [
    `<article class="post">`,
    `<a class="title" href="/item/${post.id}">${post.title}</a>`,
    `<span class="points">${post.points} points</span>`,
    `<time datetime="${post.date}">${post.date.slice(0, 10)}</time>`,
    `</article>`,
  ].join(" ");
}

function listing(n: number): Response {
  const posts = pageOf(n);
  const more = n < PAGE_COUNT ? `<a class="more" href="/page/${n + 1}">More</a>` : "";
  return page(`<section class="posts">\n${posts.map(postRow).join("\n")}\n</section>\n${more}`);
}

function item(id: number): Response {
  const post = POSTS.find((p) => p.id === id);
  if (!post) return notFound(`item ${id}`);
  return page(
    [
      `<article class="item">`,
      `<h1>${post.title}</h1>`,
      `<p class="meta"><span class="points">${post.points} points</span> <time datetime="${post.date}">${post.date.slice(0, 10)}</time></p>`,
      `<p>${post.body}</p>`,
      `</article>`,
      `<p><a href="/">Back to the front page</a></p>`,
    ].join("\n"),
  );
}

export function siteHandler(req: Request): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const { pathname } = new URL(req.url);
  if (pathname === "/") return listing(1);

  const pageMatch = /^\/page\/(\d+)$/.exec(pathname);
  if (pageMatch) {
    const n = Number(pageMatch[1]);
    return n >= 1 && n <= PAGE_COUNT ? listing(n) : notFound(`page ${n}`);
  }

  const itemMatch = /^\/item\/(\d+)$/.exec(pathname);
  if (itemMatch) return item(Number(itemMatch[1]));

  return notFound(pathname);
}
