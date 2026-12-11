# What your app remembers

## What it does

An app keeps three different kinds of information, and each one behaves differently when the agent changes
the app, when you quit and reopen it, and when data files are updated.

| Kind | What it is | Survives changes and relaunches |
|---|---|---|
| UI state | Where you are: the selected tab, a filter, a half-typed draft (`store()`) | yes |
| Your data | What you made and would mind losing: trips, tasks, marks (`collection()`) | yes |
| Bundled data | Read-only tables that come with the app, such as a list of cities (`data/<name>/`) | yes, and updates keep your marks |

Apps read both your data and bundled data with one read-only SQL query, so a trip planner can list cities
joined with the ones you wishlisted. Everything stays on this Mac; Magic does not send it anywhere.

## Try it

1. Build or open the trip planner (see [Change an app while it runs](live-editing.md)). Add a trip and tick two
   cities in the Places tab. *You see:* both in the window.
2. Ask the agent for any change to the app. *You see:* the trip and ticks are still there.
3. Quit the app from the launcher and open it again; then quit Magic and start it again. *You see:* the same
   trips, ticks and selected tab.
4. Look at the files. The app's code is in `~/Magic/apps/trip` (a git folder). Your data is not there: it is in
   `~/Library/Application Support/Magic/apps/<id>/user.db`, where `<id>` is the app's id in
   `registry.json`. *You see:* a `user.db` file that changes when you add a trip.
5. Ask the agent to update the places list (add a city). *You see:* the new city appears and your ticks
   remain. If the agent removes a city you had ticked, the mark is kept and the app can show it as no longer
   in the list; it is never deleted for you.
6. Ask the agent to "change the Trips tab to show newest first". *You see:* the same trips in a new order.
   Changing the code never touches the data; reverting never does either.

## Where it lives

- UI state lives in the app's own storage inside its window. It never leaves the window's storage on this
  Mac and is never shared.
- Your data lives in `user.db`, outside the app's folder, so the folder's git history holds only code and
  bundled data.
- Bundled data lives in the app's folder under `data/<name>/` as a `dataset.json` and one file (CSV, JSON or
  SQLite). Each row has a stable id, so your marks keep pointing at the right row when the data is updated.
- An app deleted and created again under the same name starts empty: see [Delete an app](delete-apps.md).

## Limits

- Nothing leaves this Mac yet: there is no backup, no sync and no sharing. Copying the folder copies the code
  and bundled data, not your data.
- Datasets only arrive through your agent writing them into the app's folder; importing a local file as a
  dataset comes with local file access.
- Apps cannot write SQL: they read with SQL and write documents through `collection()`.
- A write shows in the app a moment after it is made, not at the same instant.
