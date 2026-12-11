# fixtures/tiles

A fixture tile server for the SDK `Map`. `startTiles({ port })` (port 0 picks a free one) returns
`{ url, stop() }` and serves `GET /{z}/{x}/{y}.png`: a deterministic 256x256 PNG per tile, a coloured square
with a grid, generated from the coordinates alone. Out-of-range tiles are a 404. `bun fixtures/tiles/index.ts`
runs it on port 8403 (`FIXTURE_TILES_PORT` overrides) and prints the URL.

An app that shows it lists `127.0.0.1:<port>` under `net` in `app.json`.
