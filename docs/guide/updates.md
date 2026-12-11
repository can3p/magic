# Updates

## What it does

Magic updates itself from GitHub Releases. It checks when it starts and every 6 hours, and you can check
yourself. The version you run is written in three places: the first line of the menu bar menu ("Magic 0.2.1"),
the footer of the launcher window, and About Magic in the Magic menu next to the Apple menu.

## Try it

1. Click the Magic item in the menu bar (a notch can hide it) or open the Magic menu next to the Apple menu.
   *You see:* the first line "Magic 0.2.1", your version.
2. Choose "Check for Updates…". The launcher window has a "Check for updates" button in its footer. While a
   check or download runs, the item is disabled in the Magic menu next to the Apple menu and absent from the
   menu bar menu, and the footer button is hidden. *You see:* the status "Checking for updates…", then a
   notification with the result: "Magic 0.2.1 is up to date", "Downloading Magic 0.2.2…", or, if the check
   failed, "Update check failed. Try again from the Magic menu."

3. When the download is done, a notification says "Magic 0.2.2 is ready: choose Restart to Update in the
   Magic menu". *You see:* the menu now shows "Restart to Update to 0.2.2…". Choose it (the launcher footer button then reads "Restart to Update to 0.2.2").
4. *You see:* a dialog saying "Magic will quit and reopen as 0.2.2. Your apps and their data stay; open app
   windows close." Choose "Restart now" to update, or "Later" to keep working.

## What each status means

- "Checking for updates…": Magic is asking GitHub Releases. Nothing to click.
- "Up to date · checked 14:02": you run the latest version; the time is when the check finished.
- "Downloading Magic 0.2.2…": a new version is being fetched. Nothing to click.
- "Magic 0.2.2 is ready": downloaded and waiting for you to restart.
- "Update check failed · Try again": the check or download did not finish (usually no network). Choose
  "Check for Updates…" again.

Automatic checks are silent unless an update is ready; only a check you start tells you it found nothing.

## Limits

- Only published releases are offered: there is no canary or nightly channel (open question Q9).
- Restarting closes your app windows; reopen them from the launcher. Your apps and their data are kept.
- Checking and downloading needs a network connection.
