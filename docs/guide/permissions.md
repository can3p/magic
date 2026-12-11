# Permissions

## What it does

An app can only reach outside its own window if its `app.json` asks and you allow it. The ask is a list of
items: a website host, a file or folder, notifications. Magic shows each item in a grant sheet and you allow or
deny it. Every use afterwards goes through Magic, which checks it against your decisions and writes it to an
audit log. Decisions stay on this Mac and never travel with an app: copy an app and its new owner is asked
again.

| Item | What the sheet says | Needs Touch ID |
|---|---|---|
| A host (`net`) | Reach `api.example.com` | no |
| A file or folder (`files`) | Read and watch `~/work/results.parquet` | yes |
| Notifications | Show notifications | no |

What an app may use is what it asks for and you allowed. If the agent removes an item from `app.json`, the app
stops using it at once; asking for it again does not need a new answer.

## Try it

1. Ask your agent for an app that needs the network, for example the weather app in
   [Apps over APIs](apps-over-apis.md). *You see:* the app opens and a sheet titled "Weather wants to…" appears over it,
   one row per item with Allow and Deny.
2. Allow the host, then Done. *You see:* the sheet closes and the app loads its data. A row you do not click stays
   undecided and the app shows that it is waiting.
3. Ask the agent to make the same app read a file in your home folder. *You see:* a new sheet with only the new
   item; items you already decided are not asked again.
4. Allow the file row. *You see:* Touch ID, or your login password if there is no Touch ID. Cancel it and the
   row stays undecided (not denied), so the agent can ask again.
5. Choose Permissions… from the menu bar or the launcher. *You see:* every app with its items, each Allowed, Denied or
   Not decided yet (Allowed items that Touch ID confirmed say so), and Allow, Revoke and Forget buttons.
6. Revoke the host. *You see:* the weather app stops loading at once and shows what is missing. Allow it
   again (a sensitive item asks for Touch ID again) and it works.
7. Open the audit tail under the app in the same window. *You see:* one line per use: when, the method, what
   it touched (the URL without its query, a path, a notification title) and whether it succeeded, was denied, failed
   or was suppressed.
8. Ask the agent to check the app's logs. *You see:* a warning such as `net: example.com is not granted` for every
   call that was refused.

## Notifications

An app that asks for `notifications` can show a native notification with a title (up to 100 characters) and a body
(500), at most five a minute. Clicking one opens the app. Try it: allow notifications for the weather app, press
"Notify me about frost" and look for the notification at the top right of the screen; click it. *You see:* the
weather window comes forward. Deny or revoke the item and the button is disabled.

## Limits

- Only you approve: there is no tool for an agent to allow an item. An agent can ask with `grant_request` and
  wait up to two minutes for you; no answer leaves items undecided.
- A denied item is not asked for again by a request; change it in Permissions….
- Closing the sheet without Done decides nothing. A missing or failing Touch ID helper never denies for good.
- The audit log is kept for 90 days and is for you; agents cannot read it.
- Not yet covered: secrets, sign-in to services, background running and rules set by an organization.
