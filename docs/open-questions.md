# Open questions

Decisions the owner hasn't made yet. **Do not resolve one in code.** When answered, the answer goes where it
applies (`docs/brief.md`, `docs/architecture.md` or a milestone file) and the question is deleted here.
Each has a recommendation, so the owner can reply "as recommended".

- **Q1. Desktop shell.** Electrobun (Bun-native, system webview, built-in delta updater, small bundles,
  but young) or a small Swift host plus Sparkle (mature, native permission UI and Keychain, but a second
  language). *Recommended:* Electrobun, decided by spike task S0 of M1 against these criteria: custom
  `app://` scheme with a per-app data store, updater from GitHub Releases, tray/menu bar, signing and
  notarization, calling native APIs (Keychain, Touch ID) via FFI or a helper. Fall back to Swift + Sparkle
  if two criteria fail.
- **Q2. Second platform.** Windows (WebView2 = Chromium, Credential Manager, Windows Hello, Intune:
  strong for enterprise) or Linux (WebKitGTK, libsecret: strong for developers). *Recommended:* decide
  after M5, by who asks.
- **Q3. Apple Developer ID.** Signing and notarization are needed for a no-friction install and
  auto-update. Is there an account, and whose name goes on it? Until then, M1 ships ad-hoc-signed builds
  with a documented right-click → Open.
- **Q4. App UI stack in the SDK.** Preact + signals with TSX (agents write it most fluently, and Bun
  transpiles per request), Lit, or vanilla web components. *Recommended:* Preact + signals + TSX.
- **Q5. Where apps live.** `~/Magic/apps` (visible, easy to back up and inspect) or
  `~/Library/Application Support/Magic`. *Recommended:* `~/Magic/apps`.
- **Q6. Agent connection.** A stdio bridge (`magic mcp`, packaged as an `.mcpb` for one-click Claude
  Desktop install) and/or local HTTP MCP. *Recommended:* stdio first (works everywhere), HTTP in M2 for
  clients that prefer it.
- **Q7. License and openness.** Open source core? License? Matters for the public marketplace and for
  contributors.
- **Q8. Website domain.** GitHub Pages default (`can3p.github.io/magic`) or a custom domain.
- **Q9. Update channels.** Only `stable` (published releases) for now: macOS Actions minutes on the free
  plan don't cover a build per merge. Add `canary` (every merge to main) when minutes allow?
- **Q10. Marketplace trust.** Who can publish to the public marketplace (PR review by the owner? any signed
  publisher?), and should apps from it be able to request every capability or only a safe subset?
  Decide before M8.
- **Q11. `exec` at all?** Command templates (exact argv you approve) unlock local and dev tools, but
  they're the riskiest capability. *Recommended:* yes, in M7, templates only, each one approved with
  Touch ID, never from marketplace apps without a per-install grant.
- **Q12. Data engine for exploration.** SQLite (built into Bun, already used for app storage) or
  DuckDB-wasm in the app sandbox (Parquet/CSV analytics with no native code). *Recommended:* both. SQLite
  for app state, DuckDB-wasm in the SDK for scenario 4.
- **Q13. Website wrappers and site terms.** Skin mode with your own login is personal use. Should
  marketplace apps be allowed to wrap third-party sites, and with what review? Decide before M8.
- **Q14. LLM for apps.** Whose key or plan pays for `llm` calls (yours via the Claude API, a local model,
  either per app), and the default budget? *Recommended:* the owner's API key in the Keychain, a monthly
  budget per app, and local models via `net` to localhost.
- **Q15. Redistributing scraped data.** Bundling scraped data is fine on your own machine; sharing it
  with friends or a marketplace depends on the source's terms. Should `dataset.json` require a license
  field before an app can be shared, and should the public marketplace refuse datasets without a
  redistribution-compatible license? *Recommended:* the field is required to share, and the
  marketplace checks it.
- **Q16. Static web export.** Worth building (friends without Magic, phones), and when? It reuses the
  runtime and SDK as they are, but every capability needs a browser fallback or a "not available"
  state. *Recommended:* yes, in M4, limited to apps whose capabilities are only bundled data and public
  `net` hosts.
- **Q17. The API apps use to write user data.** Raw SQL is the most flexible, but arbitrary SQL writes
  are very hard to sync later. SDK **collections** (documents with stable ids, and a change feed the
  core records) can be synced to another Mac or shared with friends without rewriting the app.
  *Recommended:* user data is written through SDK collections; SQL is read-only (over bundled datasets
  and views of the collections). Needed before M2, because every app built after that depends on it.
- **Q18. Identity.** Bundles need a signer, and collaboration needs people. Options: a key per install,
  or a personal key (in iCloud Keychain, so your Macs share it) with a key per device under it.
  *Recommended:* a personal key with device keys, created on first launch with no account; friends are
  known by key, with a name you give them. Needed before M4.
- **Q19. Collaboration transport.** A hosted relay (who runs and pays for it), self-hosting only,
  peer-to-peer (WebRTC, still needs a signalling server), or a shared cloud folder (iCloud
  Drive/Dropbox, no infrastructure but slow). *Recommended:* one open-source, end-to-end-encrypted relay
  you can self-host, with a default instance; LAN discovery for games in the same room; a cloud folder
  for syncing your own devices. Decide before M9.
