# Open your apps from Spotlight, the Dock or a hotkey

## What it does

Each app you build can be opened like any other Mac app. Magic puts a small launcher for it in
`~/Applications/Magic Apps/`, so Spotlight finds it by title and you can drag it to the Dock. You can also give an
app a global hotkey. Opening a launcher or its Dock icon starts Magic if it isn't running and opens the app's window; the hotkey
works while Magic is running.

## Try it

1. Open the Magic launcher window and find an app's row. Make sure "Show in Spotlight" is ticked (it is by
   default). *You see:* a folder `~/Applications/Magic Apps/` holding `<Title>.app`.
2. Press Cmd+Space and type the app's title. *You see:* it in the results; Return opens its window.
3. Drag `<Title>.app` from `~/Applications/Magic Apps/` to the Dock. *You see:* an icon; clicking it opens the
   app, also when Magic was not running.
4. In the app's row type a hotkey such as `Cmd+Alt+P` and choose "Set hotkey…". Press it from any other app. *You see:* the app's window
   opens or comes to the front.
5. Type something that isn't a shortcut (`P`, or `Cmd+Alt+P+Q`). *You see:* a message below the list saying
   why, and no hotkey is set. Set a combination another app already holds. *You see:* it is kept but not
   active, with the reason under the row; Magic tries it again when the app list changes.
6. Untick "Show in Spotlight". *You see:* the app disappears from `~/Applications/Magic Apps/` and from
   Spotlight. Clear the hotkey field and choose "Set hotkey…" to remove the hotkey.

## Limits

- Hotkeys and the Spotlight setting belong to this Mac; they are not part of the app's files and are not
  shared with the app.
- A hotkey needs at least one modifier. If the system or another app holds it, Magic says so under the row and
  keeps it inactive until it is free; clear it to remove it.
- Spotlight may take a moment to index a new launcher, and the Dock keeps its icon when you untick Spotlight
  (it then does nothing). Remove it from the Dock by hand.
- The launchers use Magic's icon, or a generic one if Magic's build has none.
- Spotlight also finds your apps' source folders in `~/Magic/apps` by name. Choose the one marked
  Application. To hide the folders, add `~/Magic` under System Settings, Spotlight, Search Privacy.
- Renaming an app's title renames its launcher; a Dock icon you dragged earlier may point at the old name.
