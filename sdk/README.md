# sdk

The SDK generated apps import as `"magic"`: `index.tsx` (`render`, the components in `ui.tsx`, `store` in
`store.ts`, the built-in stylesheet in `style.ts`). `build.ts` writes the lib dir the apps load:
`bun sdk/build.ts [outDir]` (default `sdk/dist`, git-ignored). `entries/` holds one re-export per import
(magic, preact, preact/hooks, @preact/signals) so they share one Preact. `REFERENCE.md` is what the agent
reads (`magic://sdk`); keep it under 10500 characters. Tests: `sdk.test.ts`.
