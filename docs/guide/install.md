# Install Magic

## What it does

Magic installs like any Mac app: you download a disk image, drag Magic to Applications and open it. It lives in
the menu bar and keeps your apps on disk in a folder you own.

## Try it

1. Open the [latest release](https://github.com/can3p/magic/releases/latest) and download `Magic.dmg`.
   *You see:* the file in your Downloads folder.
2. Open `Magic.dmg` and drag Magic onto the Applications shortcut. *You see:* Magic in Applications.
3. In Applications, right-click Magic and choose Open, then confirm Open in the dialog. Builds are ad-hoc
   signed until there is an Apple Developer ID, so a double-click is refused the first time. You only need
   this once. *You see:* a "Magic" item in the menu bar and the "Welcome to Magic" window, which offers to
   connect an agent (see [Connect an agent](connect-agent.md)).
4. Look at where things live. Your apps are in `~/Magic/apps`, one folder each. Magic's own data (the app
   registry, window positions, the agent connection's socket and token, logs) is in
   `~/Library/Application Support/Magic`.

Installing with Homebrew (`brew install --cask magic`) is coming: the tap is not published yet.

## Limits

- macOS only.
- The build is not signed with a Developer ID, hence the right-click Open on first launch.
- Magic does not install anything else for you: to build apps you need an agent such as Claude Desktop or
  Claude Code.
