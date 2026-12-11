# core

The Magic core process (`bun core/main.ts`): app registry, per-app ports, file store, MCP bridge. It never
runs generated code; it only transpiles it. Contracts are in `contracts.ts`; the design is in
`docs/architecture.md`.

| File | Holds |
|---|---|
| `main.ts` | Entry: host protocol on stdin/stdout, starts the ops and the bridge |
| `ops.ts` | `createOps`: the eleven tools (`CoreOps`), registry, ports, the try, commit and swap flow, user-data routing, pins, deletion |
| `store.ts` | Per-app git repo (isomorphic-git): stage, commit and restore of a change, revert, history |
| `serve.ts` | One `Bun.serve` per app: index, files (`?v=` versioned), `/lib/`, runtime WebSocket |
| `hub.ts` | Runtime connections, log ring buffer, snapshots, requests (`try`, `eval`) |
| `transpile.ts`, `registry.ts` | TS/TSX/JSX to JS, with `?v=` on relative imports; `registry.json` (version 2) |
| `userdata.ts` | Per-app `user.db`: collection writes and the change feed (task C) |
| `datasets.ts` | `dataset.json` and id validation (task C) |
| `mcp/` | The MCP bridge (task D) |
