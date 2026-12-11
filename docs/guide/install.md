# Install Magic

## What it does

Magic installs like any Mac app: you download a disk image, drag Magic to Applications and open it. It lives in
the menu bar and keeps your apps on disk in a folder you own.

## Try it

1. Open the [latest release](https://github.com/can3p/magic/releases/latest) and download `Magic.dmg`.
   *You see:* the file in your Downloads folder.
2. Open `Magic.dmg` and drag Magic onto the Applications shortcut, then eject Magic.dmg. *You see:* Magic in
   Applications. Always open Magic from Applications, never from the disk image: the connect buttons hard-code
   the running app's paths, and the next step assumes `/Applications`.
3. Open Terminal and run `xattr -dr com.apple.quarantine /Applications/Magic.app`, then open Magic from
   Applications. Builds are ad-hoc signed until there is an Apple Developer ID, so macOS calls a downloaded
   copy "damaged" and offers only to move it to the Bin; right-click → Open doesn't get past that on current
   macOS. You only need this once per download. *You see:* a "Magic" item in the menu bar and the "Welcome to
   Magic" window, which offers to connect an agent (see [Connect an agent](connect-agent.md)).
4. Look at where things live. Your apps are in `~/Magic/apps`, one folder each. Magic's own data (the app
   registry, window positions, the agent connection's socket and token, and `host.log`, the host's log) is in
   `~/Library/Application Support/Magic`.

With Homebrew (once the tap is published): `brew install --cask can3p/magic/magic`, then run the same `xattr`
command: a brew-installed copy is equally ad-hoc signed and quarantined.

## Try a pull request's build

Every pull request to main that changes Magic's code (host, core, runtime, SDK, CLI or dependencies) builds its
own Magic on a Mac runner, so you can try a change before it is released.
The test build replaces the installed Magic, with the same apps and data, and it never updates itself.

1. Open the pull request on GitHub and choose Checks, then PR build, then Summary. Under Artifacts, download
   `Magic-<version>.dmg` (you need GitHub access to the repository; it is kept 7 days). *You see:* a zip, and inside it the disk
   image named after the version, for example `Magic-0.0.0-pr12.5.dmg`.
2. Unzip it and open the disk image, then drag Magic onto the Applications shortcut. *You see:* Magic in
   Applications, replaced. Your apps in `~/Magic/apps` and Magic's data in `~/Library/Application Support/Magic`
   stay as they were.
3. Run the same `xattr -dr com.apple.quarantine /Applications/Magic.app` command in Terminal, then open Magic
   from Applications. *You see:* "Magic 0.0.0-pr12.5" as the first line of the menu bar menu.
4. The test build does not update itself, and no release replaces it. To go back, install the latest release
   from step 1 of [Try it](#try-it): it replaces the test build the same way.

## Limits

- macOS only, and the cask needs macOS 13 Ventura or later.
- The build is not signed with a Developer ID, hence the Terminal step on first install (open question Q3).
- Magic does not install anything else for you: to build apps you need an agent such as Claude Desktop or
  Claude Code.
