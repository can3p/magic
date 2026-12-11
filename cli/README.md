# cli

The `magic` command line: `bun cli/magic.ts <command>`. `bridge.ts` connects to the core; `open.ts` is the `open` client.

- `magic mcp`: stdio MCP bridge for agents. Connects to the core's socket (`core.sock` in the data dir),
  sends the token from `core.token`, then pipes MCP JSON-RPC both ways unchanged; stdout carries MCP
  frames only. If the socket is down it runs `MAGIC_LAUNCH` (default `open -b dev.magic.app`, via
  `/bin/sh -c`) once and retries every 250 ms for 20 s, then prints one line to stderr and exits 1.
- `magic open <name>`: connects like `mcp` (starting Magic if needed), does the MCP handshake, calls the
  `app_open` tool, prints `opened <name>` and exits 0. If the tool fails, the app loads with errors or no
  window shows it, it prints the error to stderr and exits 1. Spotlight stubs (`host/stubs.ts`) run it.
- Unknown command: usage on stderr, exit 2.

Environment: `MAGIC_DATA_DIR`, `MAGIC_LAUNCH` as in `core/contracts.ts`; `MAGIC_LAUNCH_TIMEOUT_MS`
shortens the 20 s launch wait (tests only).
