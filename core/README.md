# core

The Magic core process (`bun core/main.ts`): app registry, per-app ports, file store, MCP bridge. It never
runs generated code; it only transpiles it. Contracts are in `contracts.ts`; the design is in
`docs/architecture.md`.

| File | Holds |
|---|---|
| `main.ts` | Entry: host protocol on stdin/stdout, starts the ops and the bridge |
| `ops.ts` | `createOps`: the eight tools (`CoreOps`), registry, ports, window and reload flow |
| `store.ts` | Per-app git repo (isomorphic-git), all-or-nothing writes, revert |
| `serve.ts` | One `Bun.serve` per app: index, files, `/lib/`, runtime WebSocket |
| `hub.ts` | Runtime connections, log ring buffer, snapshots |
| `transpile.ts`, `registry.ts` | TS/TSX/JSX to JS; `registry.json` |
| `mcp/` | The MCP bridge (task D) |
