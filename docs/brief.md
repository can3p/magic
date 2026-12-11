# Magic — project brief

## The idea

Ask an agent for a tool and get a working desktop app in seconds: "I need a trip planner", "give me a
dashboard for my service", "give me buttons to shape the sound of my keyboard". The app is yours from then
on. You can launch it like any other app, with or without the agent. Whenever you want, the agent can
attach to it **while it runs** and change it in place without losing its state. That's the Lisp machine and
Smalltalk experience, with an agent at the REPL.

It's Claude Artifacts made local, live, and able to reach your hardware and your company's tools, under
permissions you control.

## Product requirements

1. **Apps outlive the conversation.** Every app you make shows up in the Magic launcher and menu bar, and
   can be pinned to Spotlight, the Dock or a global hotkey. It runs with no agent connected and keeps its
   data between launches. Deleting one asks you first, always (an agent's request too), and moves its
   folder and data to the Trash together, so a mistake can be undone.
2. **No browser.** Apps are native windows: floating, frameless, always on top, menu bar only, or
   headless.
3. **No toolchain for apps.** An app is a folder of plain files. TS/TSX is transpiled per request
   by Bun in milliseconds. No bundler, no `node_modules`, no build step.
4. **Live editing.** The agent changes a running app and it updates in place. Data and UI state survive the
   change, and a broken change never replaces a working version.
5. **Dead easy to install.** Download a `.dmg` (or `brew install --cask magic`), open it, done.
6. **Auto-updating from day one.** Signed updates from GitHub Releases, applied in the background.
7. **Dead easy to connect an agent.** One click in Magic connects Claude Desktop. One command connects
   Claude Code. Any MCP client works.
8. **An agent-optimized development loop.** One tool call per iteration: write, validate, hot swap, and
   get the result back (errors plus a compact text snapshot) in the same response. A small, stable tool set
   and a short SDK reference keep the tokens per app low.
9. **You control access.** Apps get capabilities (network hosts, API keys, files, MCP tools, devices,
   files, LLM) only through grants that you approve in UI Magic owns. The agent can request grants but
   never approve them.
10. **Apps are portable.** Any app packs into one `.magicapp` file you can AirDrop, mail or copy to a USB
    stick, with no account and no marketplace. Moving to your other Mac takes your data along; sending to
    a friend doesn't.
11. **Share and install apps through marketplaces.** A public marketplace, plus private ones (a company's
    internal catalog). Installing shows the app's capabilities before anything runs. Installed apps update
    from their marketplace, and you or your agent can still change them locally (see "Distribution").
12. **macOS first.** Then Windows or Linux, depending on demand (see `docs/open-questions.md`).

## What people will build

Anything from a calculator to a dashboard over company data. The use cases fall into 14 families:
self-contained tools, website wrappers, apps over external APIs, exploring data an agent produced,
company tools via MCP, hardware and media, local and dev tools, AI-powered apps, ambient automation,
personal data and OS integration, apps composing with each other, apps that agents use as tools, data products shared with others, and apps shared live between people.
`docs/scenarios.md` lists them with the capabilities each needs and one reference scenario per family.
**The plan is built from capabilities, not from scenarios:** every scenario has to be reachable by
combining the generic capabilities below.

## Architecture

```
            ┌────────────────────── Magic.app (trusted) ──────────────────────┐
            │ host:  windows, menu bar, launcher, updater, permission sheets  │
            │ core (Bun): app registry · file store + git per app · reload bus│
            │   capability broker · grants + audit · MCP client pool + OAuth  │
            │   drivers: MIDI · audio engine · net · files · LLM · keychain   │
            │   MCP server for agents  ◄── stdio bridge (`magic mcp`) / HTTP  │
            └──────▲──────────────────────────────▲───────────────────────────┘
                   │ typed RPC (granted caps only) │ MCP
            ┌──────┴───────────────┐       ┌──────┴──────┐
            │ app windows          │       │ agent       │
            │ sandboxed webview,   │       │ (Claude     │
            │ own origin per app   │       │  Desktop /  │
            │ runtime + SDK        │       │  Code / …)  │
            └──────────────────────┘       └─────────────┘
```

- **Host.** Electrobun, a Bun-native desktop shell on the system webview (WKWebView on macOS), owning
  windows, the menu bar, the updater and permission UI.
- **Core.** A Bun process holding everything privileged. It's TypeScript run directly, with no build.
- **App runtime.** Injected into every app window. It provides hot module swap, a state store that lives
  outside components (persisted, so it survives swaps and relaunches), error capture, snapshots, and the
  RPC bridge to the core.
- **SDK.** A vetted UI kit, charts, forms and controls, served by the core at `/lib/` on every app's origin. Its reference is short
  enough for an agent to read in full (`magic://sdk`).
- **An app on disk** (under `~/Magic/apps/<name>/`, one git repo each):

  ```
  app.json      name, description, window options, requested capabilities
  main.tsx      mounts the UI; views/*.tsx are hot-swappable
  commands.ts   typed commands: palette, agent tools, buttons
  schema.ts     data shape + migrations
  checks.ts     smoke checks run after every change
  data/         bundled datasets (optional), each with a manifest
  ```

### Data: bundled and personal

An app can carry data as well as code. The Open Monumentendag browser, for example, ships 6,000
scraped monuments, and each friend who installs it keeps their own favorites and route. So an app has
up to three layers, all owned by the core, outside the code:

| Layer | What | Who writes | Travels with the app? |
|---|---|---|---|
| **Bundled datasets** (`data/<name>/`) | SQLite (preferred), Parquet, CSV or JSON, plus `dataset.json`: schema, row count, **stable id column**, source, license/attribution, version, and how it was made | the agent or author, at build time | yes, versioned with the app |
| **User data** | favorites, notes, plans, settings, anything the app stores | the app, at runtime | no; stays on the device. Can be exported or shared as an **overlay** ("my picks") on request |
| **Linked sources** | a live file (scenario 4), an API, an MCP server | outside, read through capabilities | no; each install gets its own grants |

- **One query surface.** In the page, SQLite (wasm) holds the bundled datasets and a mirror of the user's
  collections, so an app can join "monuments" with "my favorites" in one read-only query. User data is
  written only through collections (documents with stable ids and a change feed), because the core must own
  every write to keep windows in step, keep the hidden trial copy from saving and, later, sync. Large
  analytics may run in DuckDB-wasm over the same files (Q12).
- **User data survives dataset updates.** User rows refer to dataset rows by the stable id, so next
  year's data replaces the bundle without losing anyone's favorites. Ids that disappear are kept and
  marked, never silently dropped.
- **Data with a recipe.** When the agent made the dataset (a scrape, a computation), its script and
  sources are kept in `data/<name>/recipe/`, so "refresh the data for 2027" works later. The **agent**
  runs the recipe (with your approval for the hosts), not the app at runtime, unless the app is granted
  `net` and `background` for it.
- **Size.** Bundles are stored content-addressed. Package updates download only changed datasets, and
  large media (photos) is either bundled as thumbnails or fetched at runtime through a `net` grant.

### The agent loop

The MCP tool set is deliberately small (around 10 tools) with compact descriptions:

| Tool | Does |
|---|---|
| `app_list`, `app_create(name, template)` | discover, scaffold |
| `app_read(paths)` | read source |
| `app_write(files \| patches)` | atomic multi-file write → transpile check → hot swap → run `checks.ts` → commit; **returns** errors + text snapshot |
| `app_snapshot(screenshot?)` | accessibility-tree text by default; image only when asked |
| `app_eval(js)`, `app_state(get/set)`, `app_logs` | inspect the live app |
| `app_revert(rev)`, `app_history` | undo is free |
| `grant_request(caps)` | asks *you*; never self-approves |

If a write fails validation, the error goes back to the agent and the running app keeps its last good
version.

### Capability model

An app can do nothing outside its sandbox except through **capabilities**. Each one is a core **driver**
with the same shape: a manifest key, grant sheet text, an RPC API, an SDK wrapper, an audit entry, a
fixture, a guide and an eval prompt. A new kind of use case means a new driver, built from the recipe,
not special-case code.

| Group | Capabilities |
|---|---|
| Reach out | `net` (host allowlist; requests go through the core, so there's no CORS), `web.embed` (a remote site in an isolated webview with injected CSS/JS), `mcp` (server, tool, argument constraints), `llm` |
| Credentials | `secrets` (a key in the Keychain, injected into requests for its host only), `oauth` (generic OAuth 2.1, for MCP servers and plain APIs) |
| Local data | `files` (user- or agent-proposed paths; read, write, watch; link or import), `calendar` / `contacts` / `reminders`, `clipboard` |
| Devices | `midi`, `audio` (native engine; graph JSON + Faust), `serial`, `hid`, `camera`, `mic` |
| System | `notifications`, `hotkey`, `background` (schedules, headless), file-type and URL handlers, `exec` (approved argv templates only, never a shell) |
| Between apps | `apps.<name>.commands` (call another app), `agent.tools` (expose this app's commands to agents) |
| Between people (M9) | `collab.docs` (shared documents), `collab.rooms` (presence and real-time messages) |

**Data flow.** Capabilities are also labelled as **sources** (`mcp`, `files`, `calendar`, `clipboard`,
`secrets`-authenticated APIs) and **sinks** (`net`, `llm`, `web.embed`, `exec`, `clipboard`). Granting a
private source and an external sink to the same app needs an explicit grant for that *pair* ("send data
from Acme logs to api.openai.com?"), or org policy. This generalizes the egress rule for company data
to every combination.

### Portable apps: `.magicapp` bundles

The package format comes first and everything else builds on it. Marketplaces are just indexes of
bundles, and collaboration invites carry one.

- **A bundle** is one file: the app's code, its bundled datasets, `app.json` (stable app id, name,
  version, requested capabilities, minimum Magic version) and a signature by its author's key (Q18).
  Optional extras are the user data and the app's git history.
- **Export** from the launcher, the menu bar or the agent ("pack the monuments app"), with one choice:
  - **For me, on another Mac:** includes user data and history. Grants and secrets **never** travel;
    the new Mac asks again, and API keys are entered again or come through iCloud Keychain.
  - **For someone else:** code and datasets only. You can attach an overlay of your user data on purpose
    ("my picks").
- **Send** it any way you like: AirDrop and the share sheet, mail, chat, a USB stick. No account, no
  server, works offline.
- **Install** by double-clicking (Magic owns the file type). An install sheet shows the author (a key
  fingerprint and the name you gave it), what the app can do, and the dataset sizes. It's the same
  grant UI as for agent-made apps.
- **Updates without a marketplace.** Opening a newer bundle of the same app id, signed by the same key,
  offers an update. Code and datasets are replaced and user data is kept (stable-id overlays). A
  different key is treated as a different app (or a fork) and never overwrites the existing one.
- **Install from git.** Each app is already a git repo, so `magic install <git URL>` (or "install my app
  from github.com/me/omd") works with your own git credentials, and updates by pulling. This is the
  cheapest path for people who already have a remote.
- **Sharing with people who don't have Magic.** An app that needs only the runtime, its bundled
  datasets and public `net` hosts (map tiles, for example) can be **exported as a static web bundle**:
  HTML + JS + SQLite via WASM, with user data in the browser's storage. Host it on GitHub Pages or
  send it as a zip. That works on a friend's phone during the open monuments weekend. Capabilities that
  need the core degrade or are hidden in the export (Q16).

### Marketplaces

- **A marketplace** is an index file (`marketplace.json`) in a git repo or at any HTTPS URL, listing
  `.magicapp` bundles and where to fetch them. That makes it cheap to host: a GitHub repo is enough. The public
  marketplace is `can3p/magic-apps`. Private ones are a company repo or an internal URL.
- **Adding marketplaces:** in Magic, through the agent ("add the Acme marketplace"), or by org policy
  (an MDM profile), which can also *restrict* installs to approved marketplaces.
- **Installing** shows a capability sheet before first run, the same grant UI as for agent-made apps.
  A private marketplace that org policy trusts can pre-approve grants for its signed apps (for example
  the blessed company dashboard).
- **Local changes become a fork.** Asking the agent to change an installed app creates a local fork
  that tracks upstream. Upstream updates are merged by the agent, or you keep yours. Publishing your own
  app is `magic publish` or "publish this to Acme", which opens a PR against the marketplace repo.

### Collaboration (later: M9; possible from the start)

Not built until M9, but nothing earlier may block it. The use cases are a notes app shared with
friends, a multiplayer game, a family shopping list, a trip planned together, and the same app on all
your Macs.

- **Two primitives, as one driver** (`collab`):
  - **Shared documents.** User-data collections marked as shared are synced as CRDTs
    (Automerge or Yjs), so edits merge offline and without conflicts. This covers notes, lists and
    planners.
  - **Rooms.** Presence plus low-latency messages and a small shared state, for games and live
    cursors. One player's Magic is the authority (host-authoritative), so no game server is needed.
- **Transport is pluggable** (Q19): an end-to-end-encrypted relay (open source and self-hostable; it sees
  only ciphertext), LAN discovery for people in the same room, and a cloud folder for syncing your own
  devices.
- **Invites carry the app.** An invite (a link or a file) holds the room or document id, its key, and
  the `.magicapp` bundle or where to get it. A friend without the app installs it from the invite;
  a friend without Magic can join from the static web export when the app allows it.
- **People are keys** (Q18). Friends are known by key with a name you give them, so there are no
  accounts.
- **Grants.** Sharing is a source and a sink at once: "Notes wants to share 'Trip notes' with Anna and
  Bob." What comes in from friends is untrusted content, the same as web pages or logs.
- **Versions diverge.** Friends may run different versions of an app, or you may change yours with the
  agent mid-game. Shared schemas carry a version; the agent may only make backward-compatible changes to
  a shared schema, or bump the version and the invite asks others to update.

**Seams kept from the start, so M9 is an addition, not a rewrite:**

1. User data is written through SDK collections with stable ids and a recorded change feed, never
   arbitrary SQL writes.
2. Every install has an identity key from M4 (Q18), and every app has a stable id and signer.
3. Bundles are self-contained, so an invite can carry one.
4. The capability model already has a source-and-sink grant for `collab`.
5. The runtime's state store separates local UI state (never shared) from user data (shareable).

### Security model

- **Generated code never runs in Bun.** UI runs in a sandboxed webview: its own origin (a loopback port of its
  own) and data store, a strict CSP, no navigation, no remote origins. Embedded sites (`web.embed`) get a separate
  webview with their own origin and cookie jar, and reach the app only through a narrow message channel. Headless logic runs in a QuickJS-in-WASM sandbox.
  DSP uses Faust or graph JSON, which has no I/O by construction.
- **Capabilities are declared in `app.json`, approved by you, and enforced by the core.** Grants are
  per (app, server/driver, tool, argument constraints, foreground/background). Write and destructive MCP
  tools need confirmation on every call.
- **Information flow** follows the source and sink pairs above. Content an app or agent reads (logs,
  web pages, files) is untrusted, so agent sessions that read it can't write or request grants without
  confirmation.
- **Secrets stay in the core** (Keychain). OAuth goes through the system browser's SSO. Apps never see a
  key or token: the core injects it into requests for the host it belongs to.
- **Permission UI is Magic's own** (a native sheet or core-owned window chrome), so apps can't spoof it.
  Touch ID guards sensitive grants. A central window lists apps × grants, with an audit log and revoke.
- **Org policy.** Approved servers and egress rules can be set through a macOS configuration profile
  (MDM).

## Engineering principles

- **The repo is the memory.** Plans, decisions and status live in files, so any new session, or a
  coordinator running several sessions, picks up where the last one stopped. See
  `docs/implementation-plan.md`.
- **Docs describe the present** and change in the same diff as the code. The website is generated from
  `docs/`.
- **Every feature has a guide** (`docs/guide/`) with "Try it" steps that a person or an agent can follow
  to see it working. Guides are the acceptance tests the owner runs.
- **Token economy.** Quiet scripts (one line on success), skills loaded on demand, tiered models, short
  subagent reports, and no re-reading.
- **Measure the agent experience.** An eval harness (`evals/`) runs fixed prompts against the MCP server
  and records success, tool calls, tokens and time to a working app. A change to the SDK or tools must not
  make these worse. If a cheap model can build the reference apps, the SDK is good.

## Non-goals for now

- Collaboration and sync before M9. The seams above keep it possible.
- Third-party drivers. Marketplaces distribute apps only. Drivers (MIDI, audio, connectors) are trusted
  code shipped inside Magic.
- Platforms other than macOS before M10.
