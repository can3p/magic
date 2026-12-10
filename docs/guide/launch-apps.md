# Launch your apps

## What it does

Every app you have built is yours to open any time, without the agent. The launcher window and the menu bar
list your apps; opening one gives it its own window.

## Try it

1. Click the Magic item in the menu bar. *You see:* the version ("Magic 0.2.1"), the update
   item, "Open launcher", your apps (● open, ○ not open), "Connect an agent…" and Quit Magic. The same
   launcher, connect and quit items are in the Magic menu next to the Apple menu.
2. Choose an app. *You see:* its window opens where you left it.
3. Open the launcher window for a list with open and quit buttons for each app. Quit an app from there to
   close its window.
4. Move or resize an app's window, quit it and open it again. *You see:* the same size and position.
5. Use an app that keeps state with `store()` (the pomodoro timer or todo list do). Quit Magic and start it
   again. *You see:* your data is still there.
6. To add an app you already have, copy its folder (with `app.json`) into `~/Magic/apps` and restart Magic.
   *You see:* it in the list.

## Limits

- A copied app appears only at the next start of Magic.
- Only state kept with `store()` survives; plain component state does not.
- An app's window opens at its default size if the saved position is no longer on a connected screen.
- Apps have no permissions yet beyond their own storage.
