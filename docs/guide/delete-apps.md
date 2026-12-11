# Delete an app

## What it does

You can delete an app you no longer want, from the launcher, from the menu bar, or by asking your agent.
Magic always asks you first, naming the app. Deleting closes its window, removes its launcher from
Spotlight and its hotkey, and moves the app's folder and your data for it to the Trash. Nothing is erased: you can
put it back.

## Try it

1. In the launcher window, choose "Delete…" on an app's row. (In the menu bar: "Delete <Title>…".) *You see:* a
   dialog "Delete "<Title>"?" saying the app and its data will be moved to the Trash.
2. Choose Cancel. *You see:* nothing changes.
3. Do it again and choose Delete. *You see:* the window closes, the app leaves the launcher and menu bar, and
   `<Title>.app` leaves `~/Applications/Magic Apps/`.
4. Open the Trash. *You see:* a folder named `<name> (Magic app, deleted <date>)` holding `app/` (the code and
   its history) and `data/` (your data).
5. To get it back by hand: copy the contents of that folder's `app/` into `~/Magic/apps/<name>` and restart
   Magic. *You see:* the app in the list again, with its code and history. Your data does not come back by
   itself; it stays in `data/` in the Trash folder.
6. Ask your agent to delete another app ("delete the pomodoro app"). *You see:* a similar dialog saying an agent asked to
   delete the app; the agent's call waits for your answer. If you answer no, or don't answer within a minute, the result says
   `deleted: false`.
7. Make a new app with the name you deleted. *You see:* an empty app: none of the old data appears.

## Limits

- Restoring is by hand: there is no "Undo delete". Moving the folder back restores the code and history; your
  data stays in the Trash folder's `data/`.
- Magic clears the window's stored state (`store()` values) only where the platform lets it; where it can't,
  it says so in the log, and a new app with the same name still starts empty because storage is keyed by an id
  that is never reused.
- An app folder you delete by hand while Magic is not running is dropped at the next start, and its data
  goes to the Trash then.
- Your agent only deletes when you ask, and only after you confirm in Magic.
