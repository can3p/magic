# Build your first app

## What it does

You describe a tool to your agent and a real window opens, usually in seconds. The agent writes the app's
files through Magic, sees any errors and a text snapshot of the window after each write to an open app, and fixes what is
wrong. You then ask for changes in plain words.

## Try it

1. Ask your agent: "make me a pomodoro timer". If it answers with a web page in the chat instead, say "in
   Magic". *You see:* the agent calls `app_create`, and a window with a
   timer opens.
2. Watch the agent. After every write to an open app it gets the page's errors and a text snapshot of the window, so it can
   correct itself without you describing what went wrong.
3. Ask for a change, such as "add a long break after four rounds". *You see:* the window changes in place and what you entered stays: the change is tried in a hidden copy
   first and swapped in only if it works (see [Change an app while it runs](live-editing.md)).
4. Don't like it? Say "revert to the previous version". *You see:* the agent calls `app_revert` and the window
   swaps back to the earlier version.
5. Find the files in `~/Magic/apps/pomodoro` (or whatever name it chose). The folder is a git repo and every
   create, successful write or revert is one commit (a rejected write makes none), so `git log` there shows the history (if you have git installed; Magic
   doesn't need it).

The eleven tools the agent has:

- `app_list`: list apps with their open state and current revision.
- `app_create`: create an app and open its window.
- `app_read`: list an app's files or read some of them.
- `app_write`: write, patch and delete files, all or nothing; tried in a hidden copy, then swapped in live. It reports errors, check results and a snapshot.
- `app_snapshot`: a text snapshot of an open app.
- `app_logs`: an app's console output and errors.
- `app_open`: open or focus an app's window.
- `app_history`: the app's kept changes, newest first.
- `app_revert`: restore an earlier revision as a new commit; your data is untouched.
- `app_eval`: run JavaScript in the open app's page.
- `app_delete`: delete an app after you confirm in Magic (see [Delete an app](delete-apps.md)).

## Limits

- No permissions yet: apps reach nothing privileged, only their own storage.
- A change is swapped in without a reload, keeping `store()` values and saved data; `useState` values start over.
  Your agent's code is not type checked.
- If no window shows the app, a write returns no snapshot until the app is opened.
