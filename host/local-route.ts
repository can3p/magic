// The guard of the host's own loopback pages (launcher, grant sheet, Permissions, onboarding). Each server
// has a random token that only the host's windows know; a request must carry it as the first path segment
// and, when the browser says where it comes from, come from the page's own origin. An app page (another
// port) can neither guess the token nor pass as same-origin, so it can't answer a sheet or change a grant.

/** The path after `/<token>` (`/` at least), or undefined if the request isn't the host page's own. */
export function routePath(req: Request, token: string): string | undefined {
  const url = new URL(req.url);
  const prefix = `/${token}`;
  if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return undefined;
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== url.origin) return undefined;
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return undefined;
  return url.pathname.slice(prefix.length) || "/";
}

/** A `fetch` handler for Bun.serve: 404 unless {@link routePath} accepts the request. */
export const guarded =
  (token: string, handle: (req: Request, path: string, url: URL) => Response | Promise<Response>) =>
  (req: Request): Response | Promise<Response> => {
    const path = routePath(req, token);
    if (path === undefined) return new Response("not found", { status: 404 });
    return handle(req, path, new URL(req.url));
  };
