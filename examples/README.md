# examples

Reference apps, one folder each, laid out as an app is on disk: `app.json` plus `main.tsx`. `calculator`
keeps its state in the component, `todo` and `pomodoro` in `store()`. `tsc` checks them against the SDK
(`tsconfig.json` maps `"magic"` to `sdk/index.tsx`). `examples.test.ts` checks each app's `app.json`, that its files transpile, and
that it imports only the allowed modules.
