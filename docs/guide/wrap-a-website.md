# Wrap a website

## What it does

Ask for an app that shows or reshapes a website you read, and your agent builds one that fetches the pages through
Magic (no cookie banners, no CORS limits), picks out what you care about and shows it your way: a clean list of
headlines, a sortable table, a reading view. The app can reach only the hosts you allow. It keeps no cookies
and signs in to nothing, and its page scripts never run: a fetched page is only parsed.

## Try it

1. Start the fixture news site with `bun fixtures/serve.ts` (it prints `http://127.0.0.1:8401`), or use a real
   public page.
2. Ask your agent: "Make an app that lists the posts on http://127.0.0.1:8401 with their points, highest
   first." *You see:* a grant sheet saying "Reach 127.0.0.1:8401".
3. Allow it. *You see:* the app opens with 20 posts and their points.
4. Click a title. *You see:* the post's detail page, loaded through Magic, in the app.
5. Ask for "a Next button for the following pages". *You see:* the same app with the next 20 posts. The host is
   already allowed, so there is no new sheet.
6. Open Permissions… and Revoke the host. *You see:* the app stops loading and says the host is not allowed.
7. Look at the audit tail. *You see:* one line per page fetched, with the URL and no query string.

## Limits

- Pages that need JavaScript to show their content come back without it; the app sees the HTML as served.
- Redirects are followed up to 5 times and every host on the way must be allowed.
- A response is at most 10 MB and a request takes at most 30 s; six requests run at once.
- No cookies are kept or sent, so pages behind a sign-in are out of reach.
- `https` for remote hosts; `http` only for this Mac and `.local` names. Magic's own apps and sockets are never
  reachable, even if a name you allowed points at them.
- Pictures on the page come through the same grant: the app turns them into local images. A host you did not
  allow is blank.
