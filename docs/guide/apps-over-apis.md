# Apps over APIs

## What it does

An app can call web APIs that need no key: weather, exchange rates, public data. It lists the API's host in
`app.json`, you allow the host in a grant sheet, and the app fetches JSON through Magic. The same goes for an
app that sends a notification when something changes. APIs that need a key or a sign-in are not covered yet.

## Try it

1. Start the fixtures with `bun fixtures/serve.ts`. *You see:* the weather API on `http://127.0.0.1:8402`.
2. Ask your agent: "Make an app showing the weather for Amsterdam, Lisbon and Oslo from
   http://127.0.0.1:8402/forecast?city=..., with a daily table for the city I pick." (Or copy
   `examples/weather/` as the app.) *You see:* a sheet with two rows, "Reach 127.0.0.1:8402" and "Show
   notifications".
3. Allow both. *You see:* three city cards and a five-day table. Pick another city. *You see:* its table.
4. Press "Notify me about frost". *You see:* a notification; clicking it brings the app forward.
5. Open Permissions… and Revoke the host. *You see:* the Refresh button no longer loads anything and the app
   says the host is not allowed.
6. Look at the audit tail. *You see:* each request as `GET http://127.0.0.1:8402/forecast` with no query, and the
   notification with its title.

## Limits

- Requests go only to hosts you allowed; one host at a time, no wildcards.
- No API keys or sign-in yet: an API behind either is out of reach.
- A call that fails shows its error in the app; ask your agent to read the app's logs when it does.
- `fetch` from the page itself is blocked on purpose: everything goes through the grants.
