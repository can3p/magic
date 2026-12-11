# Connect an agent

## What it does

Magic's agent connection is an MCP server. The "Connect an agent" window sets it up for Claude Desktop in one
click and gives you the one-line command for Claude Code. Any other MCP client can run the same command the Claude
Code button copies (everything after `--`) as a stdio server. There is no `magic` command on your PATH: the
command is the app's own `bun`, the bundled `magic.js` and `mcp`.

## Try it

1. Open Magic. On first launch the "Welcome to Magic" window shows; it counts as seen once shown, so it does not
   come back by itself. Reopen it any time by choosing "Connect an agent…" from the
   "Connect an agent…" from the menu bar item or the Magic menu next to the Apple menu. *You see:* the "Welcome to Magic" window with two
   buttons, Connect Claude Desktop and Connect Claude Code.
2. For Claude Desktop, click Connect Claude Desktop. Magic opens a `.mcpb` bundle in Claude Desktop.
   *You see:* Claude Desktop asking you to install Magic; approve it there, then start a new chat. Magic only
   looks for `/Applications/Claude.app`; if it is not there, a download link for Claude Desktop appears after
   you click the button.
3. For Claude Code (the `claude` command must be installed), click Connect Claude Code. *You see:* the grey
   box, which reads "The command appears here when you click." until then, fills with a
   `claude mcp add -s user magic -- …` line, copied to your clipboard. Paste it into a terminal and run it.
   It uses user scope, so Magic works in every folder.
4. Check it worked: ask the agent "list my Magic apps". *You see:* the agent calls `app_list` and answers,
   with an empty list on a fresh install.

If Magic is not running when the agent starts, the `mcp` command starts it for you and waits up to 20 seconds.

## Limits

- Only Claude Desktop and Claude Code have a button or a copied line; other MCP clients need you to
  configure the command by hand.
- Claude Desktop shows its own approval step; Magic cannot skip it.
