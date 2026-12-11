# Change an app while it runs

## What it does

When you ask your agent for a change, Magic first tries it in a hidden copy of the app: the copy has to load,
draw itself and pass the app's own checks (`checks.ts`). Only then does the change replace the running app, in
place, in the same window. What you typed, the tab you are on, your scroll position and everything you saved
stay. A change that breaks the app never reaches your window: the working version keeps running and your
agent is told what went wrong so it can try again.

Every kept change is one entry in the app's history, and any of them can be restored.

## Try it

This is the whole loop with a trip planner. You can follow it with an agent connected through MCP (see
[Connect an agent](connect-agent.md)).

1. Ask your agent: "make me a trip planner in Magic: a list of trips with a name, start, end and notes, and a
   Places tab with a wishlist of cities". *You see:* a window with a "Trip planner" page, a "New trip" form and
   two tabs, Trips and Places. (`examples/trip/` in the repo is such an app.)
2. Add a trip: type "Summer in Lisbon" in "Trip name", pick two dates and choose "Add trip". Open the Places
   tab and tick two cities. Start typing a second trip's name but don't add it. *You see:* the trip in the
   list, the ticks on the places, your half-typed name in the form.
3. Ask for a change, for example "show the number of nights next to each trip". *You see:* the window
   changes in place without closing or flickering. Your trip, your ticks, the Places tab you were on and your
   half-typed name are all still there. In the agent's result, `saved: true` and the checks that ran.
4. Ask for nine more changes, one at a time: a colour for past trips, a sort order, a search box, a notes
   field that grows, a "Remove" button per trip, and so on. *You see:* after each one the window changes
   and nothing you entered is gone.
5. Ask for something that cannot work, for example "make the trip list read from a file called
   trips.csv" or "use the lodash library". *You see:* the agent's result says `saved: false` with the error (a
   missing module, a render error, or the failing check by name), and your window is exactly as it was. The
   agent usually fixes it and writes again, and the second try goes through.
6. Ask "what did we change so far?". *You see:* the agent calls `app_history` and lists the kept changes,
   newest first, each with a short message. Failed tries are not in the history; `app_logs` lists them.
7. Ask "go back to before the sort order". *You see:* the agent calls `app_revert` with that revision, the window
   swaps to the older code as a new entry in the history, and your trips are all still there: a revert
   restores code, never your data.
8. Quit the app and open it again from the launcher. *You see:* the same trips and ticks.

## What survives a change

| Kept | Lost |
|---|---|
| `store()` values (tab, filters), your saved data, scroll position, focus, text you were typing into a field | Other `useState` values (a counter, an open panel) and variables in the app's code |

The agent knows this: it keeps anything that matters in `store()` or a collection. See
[What your app remembers](app-data.md).

## When a change is kept out

Before anything is shown, the change is refused if a path is not allowed, a patch's old text doesn't match
exactly once, a file does not parse, a dataset is malformed, or the hidden copy fails to load, render
or pass a check, or does not answer in 10 seconds. The agent gets the errors, the check results and a snapshot of
the hidden copy. Nothing is committed and nothing in your window changes.

## Limits

- Your agent's code is not type checked: a type mistake that still runs is accepted. Only loading, rendering and
  `checks.ts` decide.
- A change is tried only in a window that is open. With the app closed it is saved after the basic checks and
  the result says `verified: false`; a broken change can then get in, and the next window shows the error.
  Open the app first when the change matters.
- Component state (`useState`) and module-level variables start over on every change, except what is in a
  form field. A field is put back by its label, so a change that renames or removes it loses what was typed.
  Passwords are never put back.
- Checks have a time limit: 1 second per step, 2 seconds per check, 5 seconds for all of them.
- A change to `app.json` reloads the window instead of swapping it, so the page restarts (stored data and
  `store()` still survive).
