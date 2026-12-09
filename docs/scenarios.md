# Scenarios

What people will ask Magic for, and which capabilities each request needs. This catalog drives the plan.
A milestone is done when every scenario whose capabilities it completes passes as an eval prompt (built
by an agent against fixtures, in CI) and as a guide (by the owner, on a real Mac). New ideas go here
first, as a row. If a scenario needs a capability that isn't listed, that's a gap in the capability model,
not a one-off feature.

## Families

| # | Family | Examples | What makes it work |
|---|---|---|---|
| 1 | **Self-contained tools** | calculator, pomodoro, unit converter, habit tracker, flashcards, a small game | Runtime and per-app storage only. No grants. |
| 2 | **Website wrappers** | an HN reader with my filters, a cleaner UI over a site with no API, price watch on a shop page, a distraction-free YouTube | **Data mode:** the core fetches pages (`net` to that host), and the app parses and renders its own UI. **Skin mode:** the real site in an embedded webview (`web.embed`) with agent-written CSS/JS injected; its own origin and cookie jar per app, so you can log in, and only a narrow message channel to the app. |
| 3 | **Apps over external APIs** | weather, GitHub issue kanban, Spotify queue, Notion board, Home Assistant panel, Ollama chat on localhost | `net` to the API hosts. **Secret injection:** you give a key once and it's stored in the Keychain, and the core adds it to outgoing requests, so the app never sees it. Generic OAuth 2.1 for APIs that need a login. |
| 4 | **Exploring data the agent made** | Claude Code scrapes or computes a dataset, then "make me an app to explore this"; benchmark results; a log analysis | `files` grant on the paths the agent names (read, watch), proposed by `app_create(..., data: [paths])`. Two choices: **link** (the app follows the file live) or **import** (a snapshot into the app's store). Analytics in the sandbox (SQLite or DuckDB-wasm over the granted file), so there's no native code. |
| 5 | **Company tools via MCP** | service dashboard, ticket triage, on-call handoff view, deploy board | `mcp` grants per server, tool and argument constraints. OAuth through the system browser's SSO. Data-flow rules (see the brief). |
| 6 | **Hardware and media** | MIDI sound design, Arduino sensor plotter over serial, game-controller mapper, webcam booth, voice memo with transcription | Device drivers: `midi`, native `audio` engine (graph JSON + Faust), `serial`, `hid`, `camera`, `mic`. |
| 7 | **Local and dev tools** | docker or k8s pod viewer, git repos status, a log-file tail, a "run tests" button, a disk usage map | `files` (watch), local MCP servers (many tools already have one), and `exec` with **command templates**: exact argv shapes you approve, such as `kubectl get pods -n {ns}`, never a shell. |
| 8 | **AI-powered apps** | summarize my clipboard, chat with a folder of docs, auto-tag photos, flashcards from notes | `llm` through the core (your key or plan, a budget per app, approved endpoints), plus whatever the data source needs. |
| 9 | **Ambient and automation** | clipboard history, menu bar stock ticker, "remind me when X", RSS digest every morning, a hotkey that converts the selected text | `background` (schedules, headless apps), `notifications`, `clipboard`, `hotkey`, a menu bar surface. |
| 10 | **Personal data and OS** | calendar heatmap, contacts CRM, reminders board, an expense tracker over bank CSV exports, a `.gpx` viewer that opens on double-click | OS drivers (`calendar`, `contacts`, `reminders` via EventKit), `files`, file-type and URL handlers. |
| 11 | **Composition** | the trip planner adds flights to the calendar app; "show this dataset in the chart app" | `apps.<name>.commands`: one app calls another's typed commands, granted like anything else; shared presentation types. |
| 12 | **Apps for agents** | "add Lisbon to my trip" from Claude; the agent uses your expense tracker to answer questions | An app's typed `commands.ts` appears as MCP tools through Magic (per-app opt-in). Apps become tools. |
| 13 | **Data products to share** | Open Monumentendag browser (scraped monuments on a map with filters), a city's restaurant inspections, a hiking routes catalog, a conference schedule | **Bundled datasets** with stable ids, plus personal user data (favorites, a route) layered on top; a map component in the SDK (tiles through `net`); export as a package or a static web bundle for friends without Magic. |
| 14 | **Shared and multiplayer** | notes shared with friends, a family shopping list, planning a trip together, a multiplayer game, the same app on all my Macs | `collab.docs` (CRDT-synced user-data collections) and `collab.rooms` (presence, messages, host-authoritative state); invites that carry the `.magicapp` bundle; people known by key. |

## How the families map to the plan

The capabilities group into milestone-sized sets. Each set is a **driver**: a core module with a manifest
key, grant sheet text, an RPC API, an SDK wrapper, an audit entry shape, a fixture, a guide and an eval
prompt. M3 builds the broker plus the first drivers and fixes this recipe, so later drivers are parallel
and mostly mid- or cheap-tier tasks.

| Capability set | Families unlocked | Milestone |
|---|---|---|
| runtime + storage (bundled datasets + user data) | 1, 13 (local) | M1–M2 |
| broker, grants, `net`, `files`, `notifications`, SDK map | 2 (data mode), 3 (keyless), 4, 13 (maps) | M3 |
| `.magicapp` bundles, signing, install identity, web export | 13 (sharing, moving between Macs) | M4 |
| secrets, OAuth, `mcp`, `llm`, data-flow rules, `web.embed` | 2 (skin and logged-in), 3, 5, 8 | M5 |
| devices: `midi`, `audio`, `serial`, `hid`, `camera`, `mic` | 6 | M6 |
| OS and ambient: `background`, `clipboard`, `hotkey`, `calendar`/`contacts`/`reminders`, file and URL handlers, `exec` templates, `apps.*` commands, apps as MCP tools | 7, 9, 10, 11, 12 | M7 |
| `collab` driver, relay, invites, my-devices sync | 14 | M9 |

## Fixtures (so every scenario runs in CI)

`fixtures/` holds local stand-ins: a static "website" with pagination and a login form, a REST API with
key and OAuth auth, a fake observability MCP server, sample datasets (CSV, JSON, SQLite, Parquet, and an OMD-like monuments dataset with coordinates and
categories), a local tile server, a local relay, a
virtual MIDI port (the IAC driver on macOS, a stub on Linux), a serial loopback, and fake EventKit data.
Evals run against fixtures, never real third-party services.

## Reference scenarios (one per family; each becomes an eval prompt and a guide)

1. "Make me a pomodoro timer." Later, from Spotlight, with no agent.
2. "Wrap \<fixture site\>: show only posts with more than 100 points, newest first."
3. "A weather app for my three cities." Then: "now a GitHub board for my repos" (API key asked once).
4. In Claude Code, after producing `results.parquet`: "make an app to explore this", which links the file
   and refreshes when the agent reruns the job.
5. "Give me a dashboard for my service" against the fake observability MCP server.
6. "I plugged in my keyboard, give me buttons to shape the sound."
7. "Show my running containers with a restart button" (an `exec` template granted for `docker restart {id}`).
8. "Summarize whatever I copy, in a menu bar popover."
9. "Every morning at 8, notify me of new items in these feeds."
10. "A heatmap of my calendar for the year."
11. "Send this trip's flights to my calendar app."
12. From Claude: "how much did I spend on food last month?", answered through the expense tracker's commands.
13. In Claude Code, after scraping the monuments: "make a browser for this with a map and filters". The
    dataset is bundled with its recipe. Star a few monuments. Next year: "refresh the data", and the
    stars survive.
14. Pack the monuments app "for me" and AirDrop it to my second Mac: it opens with my stars, asks again
    for its map-tile grant, and runs offline. Pack it "for someone else" and send it to a friend: they
    get the monuments, not my stars. Improve it on the first Mac, send the new bundle, and the friend's
    stars survive the update. Then "export it as a web page" and open it on a phone.
15. "Make a notes app I can share with Anna and Bob." Invite them; Anna edits offline on a train and
    her changes merge when she's back online.
16. "Make a four-player word game for tonight." The invite installs the game for friends; one player
    hosts; then mid-game: "add a timer", and the agent makes a backward-compatible change.
