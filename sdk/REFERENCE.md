# Magic SDK reference

An app is a folder of TSX (Preact) that Magic serves, opens in a window and swaps live as it changes.

## App format

- `app.json`: `{ "name", "title", "description"?, "entry"?, "window"?, "capabilities"? }` (Capabilities, below)
  - `name`: lowercase letters, digits and dashes, at most 40, equal to the folder name.
  - `title`: the window and launcher title. `description`: one line for the launcher.
  - `entry`: default `main.tsx`, which calls `render`.
  - `window`: `{ "width", "height", "minWidth"?, "minHeight"? }` in points, default 480 x 640.
- `data/<name>/`: bundled datasets (below). `checks.ts`: checks run on every change (below).
- Every other file is source: `.ts`, `.tsx`, `.jsx`, or any file it imports.
- Paths are relative and `/`-separated. No `..`, no leading dot, not under `lib/` or `__magic/`.
- Imports allowed: `"magic"`, `"preact"`, `"preact/hooks"`, `"@preact/signals"`, and relative files
  (`./timer.tsx`; the extension may be left off). Nothing else.

## Three kinds of state

- `store(key, initial)`: local UI state (tab, filter, draft). Kept across swaps and relaunches. Never shared.
- `collection<T>(name)`: user data, anything the user would mind losing. Kept across swaps and relaunches.
- Datasets: read-only bundled data under `data/`. Changed only by writing the folder.

## What a change keeps

Every `app_write` is tried in a hidden copy first and kept only if it loads, renders and passes
`checks.ts`; then it replaces the running app in place. A failed change leaves the app as it was,
and the errors come back in the write's result.

Kept: `store` values, collections, scroll position, focus.
Lost: `useState` values and module-level variables or signals, except typed field values, which are
put back by label. Keep anything that matters in `store` or a
collection. Start timers and listeners in `useEffect` and return a cleanup, so a swap does not leave them running.

## Collections

```tsx
const trips = collection<{ name: string; start: string }>("trips", {
  version: 2,
  migrate: (doc, fromVersion) => ({ ...doc, start: doc.start ?? "" }),
});
trips.all.value; // (T & { id })[]: reading it in a component re-renders on change
trips.get(id); trips.add({ name, start }); // add returns the new id
await trips.put(id, doc); await trips.update(id, { name }); await trips.remove(id);
```

- Writes reach `all` a moment after the call.
- `version` and `migrate(doc, fromVersion)`: `migrate` runs on a stored document older than `version`.
- Names: lowercase letters, digits and underscores, starting with a letter. Datasets and collections share
  one name space. Each collection is a SQL table `<name>(id TEXT PRIMARY KEY, doc TEXT)`; read it with
  `json_extract(doc, '$.field')`.
- `of: "<dataset>"` loads that dataset (again on every declaration, so a swap picks up a new version) and returns `orphans`: ids of documents whose row is no longer in it. Declaring the collection again with other options (`version`, `migrate`, `of`) replaces them.
  Orphans are kept, never deleted.

## Datasets and SQL

- `dataset(name): Promise<void>` loads `data/<name>/` as table `name`. Call it at module level for each
  dataset you query; `query` does not load datasets by itself.
- `datasetReady(name): ReadonlySignal<boolean>`.
- `query<Row>(sql, params?)`: `ReadonlySignal<Row[]>` for one `SELECT` or `WITH`. Params are an array (`?`) or
  a record (`:name`). A write throws at the call. Rows are `[]` until SQLite and the datasets it names are
  loaded. A SQL error throws when `.value` is read.

```tsx
const names = query<{ name: string }>("SELECT name FROM cities WHERE country = ?", ["PT"]);
```

`data/<name>/dataset.json`:

```json
{ "name": "cities", "file": "cities.csv", "format": "csv", "id": "id", "version": 1, "rows": 120,
  "columns": [{ "name": "id", "type": "integer" }, { "name": "name", "type": "text" }],
  "source": "...", "license": "CC0", "recipe": "recipe/build.ts" }
```

- `name`: equals the folder name. `file`: relative to the folder. `format`: `csv` (header row, RFC 4180),
  `json` (array of flat objects) or `sqlite`.
- `table`: for `sqlite`, the table to read (default `name`).
- `id`: the stable id column. The core checks it is present and unique. Collections refer to rows by it.
- `version`: bump it when the data changes. `rows`, `columns`, `source`, `license`, `recipe`: optional.
- SQLite files under `data/` are written as base64 text.

## Checks (checks.ts)

```tsx
import { checks } from "magic";

export default checks({
  "adds a stop": async (t) => {
    await t.type("Stop", "Lisbon");
    await t.click("Add stop");
    await t.see("Lisbon");
  },
});
```

`t.see(text)`, `t.click(name)`, `t.type(label, text)`, `t.snapshot()`, `t.wait(ms)`. Names are the
accessible names in the snapshot. Each call waits 1 s for its target; a check has 2 s, all checks 5 s.

## Capabilities

An app reaches nothing outside its window except what `app.json` asks for and the user allows.

```json
"capabilities": {
  "net": ["api.example.com", "localhost:8080"],
  "files": [{ "path": "~/work/results.parquet", "access": "read", "watch": true, "as": "results" }],
  "notifications": true
}
```

- Asking is not getting: the user decides in Magic. After a write that adds a request, call
  `grant_request(name)`; the write's result lists pending or denied items.
- Calls to anything not allowed reject with `CapError` (`e.code`: `not-granted`, `invalid`, `refused`,
  `limit`, `failed`) and are logged to `app_logs`. Show what is missing; don't retry in a loop.
- `capabilities()` lists each requested item with its `state` (`allowed`, `denied`, `pending`);
  `granted(driver, item?)` is a boolean. Both re-render when the user decides.
- In checks' hidden copy, writes (file writes, notifications, `net.open`) do nothing.
- Plain `fetch`, remote `<img src>` and outside links are blocked: use `net`.

### `net`

`import { net } from "magic"`. Hosts as `host` or `host:port`; https for remote hosts, http only for
loopback and `.local`.

- `net.fetch(url, { method?, headers?, body?, as? })` → `{ status, url, headers, body }`; `as`: `"text"`
  (default), `"json"` or `"bytes"` (`{ base64 }`).
- `net.json(url)`, `net.html(url)` (a `Document`; its scripts never run), `net.image(url)` (a URL for
  `<img src>`), `net.open(url)` (the default browser, granted hosts only).
- 10 MB and 30 s a request, 6 at once. Redirects: each hop granted. No cookies.

### `files`

`import { files } from "magic"`. Paths are absolute or start with `~/`; a directory covers what is in it.
`access`: `"read"` (default) or `"write"`; `watch: true` to follow changes.

- `files.read(path, { as? })`, `files.stat(path)`, `files.list(dir)`, `files.watch(path, fn)` (returns a
  stop function), `files.write(path, content)` (write access only).
- A request with `as: "<table>"` links the file: it appears in `query()` as that table (CSV, JSON, SQLite
  or Parquet) and queries re-run when the file changes. Not granted, or not parseable: `query()` over it
  returns one row `{ error }` naming the source; it loads once granted.

### `notifications`

`import { notify } from "magic"`; `"notifications": true`. `notify({ title, body? })`: title up to 100
characters, body 500, at most 5 a minute. Clicking it opens the app.

## Components

Layout: `Page({ title })`: a main element with an h1. `Stack({ gap? })` and `Row({ gap? })`: children in a
column or a wrapping row, `gap` in points (default 8). `Spacer({ size? })`: free space, or a fixed `size`.
`Card({ title? })`: a grey box with an optional h2. `Heading({ level? })`: h1 to h4, default 2. `Text({ muted? })`.

Inputs (each labelled; each reports through `onChange`):
- `TextInput({ label, value, onChange?, placeholder?, disabled? })`: `onChange(string)`.
- `TextArea({ label, value, onChange?, placeholder?, disabled? })`: as TextInput, several lines.
- `NumberInput({ label, value: number, onChange?, min?, max?, step?, disabled? })`: empty gives NaN.
- `DateInput({ label, value: "YYYY-MM-DD", onChange?, disabled? })`: cleared gives "".
- `Checkbox({ label, checked, onChange?, disabled? })`: `onChange(boolean)`.
- `Select({ label, value, options, onChange?, disabled? })`: options are strings or `{ value, label }`.
- `Button({ variant?: "primary" | "secondary" | "danger", onClick?, disabled? })`.

Data display:
- `List({ items, render(item, index), empty?, label? })`: one `li` per item; `empty` when there are none.
- `Table({ columns: { key, label }[], rows, empty? })`: a real table with header cells; cells are text or numbers.
  `empty` fills one row when there are no rows.

Navigation and overlays:
- `Tabs({ tabs: { id, label }[], value, onChange? })`: a tablist; its children are the active panel.
  Controlled: `onChange(id)` on click.
- `Dialog({ open, title, onClose? })`: a modal dialog, rendered only while `open`. Focus moves into it;
  Escape calls `onClose`; close it by setting `open` false.

Map: `MapView({ tiles, center: [lat, lon], zoom, markers?, onMarker?, attribution?, width?, height? })`, 480 by
320 by default. `tiles` is a base URL (`/{z}/{x}/{y}.png` is added) or a template with `{z}`, `{x}`, `{y}`.
Tiles load through `net.image`: the tile host must be in `app.json` `net`, else "Map tiles unavailable".
Drag pans; wheel and +/- zoom. Each marker `{ id, lat, lon, label }` is a button named by its label; a click calls `onMarker(id)`.

## Hooks, signals and types

- `store(key, initial)`: a signal kept across swaps and relaunches. Keys are unique per app; use a prefix
  such as `"todo.items"`. Values must be JSON. The same key gives the same signal, so calling it in a component is safe.
- `signal`, `computed`, `effect`: from `@preact/signals`. `useState`, `useEffect`, `useRef`: from `preact/hooks`.
- `checks(defs)`: types the default export of `checks.ts`.
- Types: `ComponentChildren`, `ComponentType`, `Signal`, `ReadonlySignal`, `ButtonVariant`, `SelectOption`,
  `Checks`, `CheckContext`, `GrantStatus`, `GrantState`, `MapMarker`, `MapProps`.

## Errors

A render error shows a short message. Render errors and those in event handlers or timers go to `app_logs`.

## Example

```tsx
// main.tsx
import { render, Page, Button, Text, store } from "magic";

const count = store("counter.value", 0);

function App() {
  return (
    <Page title="Counter">
      <Text>Count: {count.value}</Text>
      <Button variant="primary" onClick={() => count.value++}>Add one</Button>
    </Page>
  );
}

render(App);
```
