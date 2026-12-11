# examples

Reference apps, one folder each, laid out as an app is on disk: `app.json` plus `main.tsx` and what it imports.
`calculator` keeps its state in the component, `todo` and `pomodoro` in `store()`. `trip` is the M2 trip planner:
trips in a `collection`, a bundled dataset `places` (`data/places/`), a `wishlist` collection `of` it, a `query()`
joining the two, and `checks.ts`. `weather` is the first app that reaches out: its `app.json` asks for `net` to the
fixture weather API (`127.0.0.1:8402`) and `notifications`; run `bun fixtures/serve.ts` first. `tsc` checks them against the SDK (`tsconfig.json` maps `"magic"` to
`sdk/index.tsx`). `examples.test.ts` checks each app's `app.json`, that its files transpile, that it imports only the
allowed modules, for `trip` its collections, dataset and checks, and for `weather` its capabilities.
