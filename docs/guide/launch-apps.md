# Launch your apps

## What it does

Every app you have built is yours to open any time, without the agent. The launcher window and the menu bar
list your apps; opening one gives it its own window.

## Try it

1. Click the Magic item in the menu bar. *You see:* the version line ("Magic 0.2.1") first, then the update
   status if there is one, and at most one update item (none while Magic is checking or downloading; "Restart to Update to
   0.2.2…" with an explanation line when an update is ready), "Open launcher", your apps ("● Title (open)" or
   "○ Title"), "Delete Title…" for each app, "Connect an agent…" and "Quit Magic". The Magic menu next to the Apple menu holds About Magic,
   Check for Updates…, Connect an agent…, Open Launcher and Quit Magic.
2. Choose an app. *You see:* its window opens where you left it.
3. Open the launcher window for a list with open and quit buttons for each app. Quit an app from there to
   close its window; Quit works only while the app is open.
4. Move or resize an app's window, quit it and open it again. *You see:* the same size and position.
5. Use an app that keeps state with `store()` (ask your agent to keep an app's data with `store()` if it should survive). Quit Magic and start it
   again. *You see:* your data is still there.
6. Open the launcher and pick an app's row. *You see:* "Show in Spotlight", a hotkey field and "Delete…" next to
   Open and Quit. See [Open your apps from Spotlight, the Dock or a hotkey](pin-apps.md) and
   [Delete an app](delete-apps.md); the menu bar also has "Delete <Title>…" for each app.
7. To add an app you already have, copy its folder (with `app.json`) into `~/Magic/apps` and restart Magic.
   *You see:* it in the list. Magic adopts the folder only if its name is a valid app name and equals the
   `name` in `app.json`, which also needs a string `title`; otherwise it skips the folder. An adopted folder
   without a git history gets one, with one first commit.

## Limits

- A copied app appears only at the next start of Magic.
- Only state kept with `store()` or a collection survives; plain component state does not (see
  [What your app remembers](app-data.md)).
- If the saved window position no longer fits a connected screen, the window opens centered at its default
  size, clamped to the screen.
- Apps have no permissions yet beyond their own storage.
- Spotlight, Dock and hotkey launching are in [their own guide](pin-apps.md).
