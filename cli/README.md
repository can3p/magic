# cli

The `magic` command line: `bun cli/magic.ts <command>`.

- `magic mcp`: stdio MCP bridge for agents. Connects to the core's socket (`core.sock` in the data dir),
  sends the token from `core.token`, then pipes MCP JSON-RPC both ways unchanged; stdout carries MCP
  frames only. If the socket is down it runs `MAGIC_LAUNCH` (default `open -b dev.magic.app`, via
  `/bin/sh -c`) once and retries every 250 ms for 20 s, then prints one line to stderr and exits 1.
- Unknown command: usage on stderr, exit 2.

Environment: `MAGIC_DATA_DIR`, `MAGIC_LAUNCH` as in `core/contracts.ts`; `MAGIC_LAUNCH_TIMEOUT_MS`
shortens the 20 s launch wait (tests only).
