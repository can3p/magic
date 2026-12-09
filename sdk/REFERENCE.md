# Magic SDK reference

An app is a folder under the apps directory, written in TSX with Preact. Magic serves it, reloads it on
every write, and opens it in a window.

## App format

- `app.json`: `{ "name", "title", "description"?, "entry"?, "window"? }`
  - `name`: lowercase letters, digits and dashes, at most 40, equal to the folder name.
  - `title`: the window and launcher title.
  - `description`: one line for the launcher.
  - `entry`: default `main.tsx`. It calls `render`.
  - `window`: `{ "width", "height", "minWidth"?, "minHeight"? }` in points, default 480 x 640.
- Every other file is source: `.ts`, `.tsx`, `.jsx`, or any other file it imports.
- Paths are relative and `/`-separated. No `..`, no leading dot, not under `lib/` or `__magic/`.
- Imports allowed: `"magic"`, `"preact"`, `"preact/hooks"`, `"@preact/signals"`, and relative files
  (`./timer.tsx`; extensions may be left off). Nothing else.

## Exports of "magic"

- `render(App)`: mounts `App` into the page with the built-in style. Call once in `main.tsx`.
- `Page({ title })`: the page: a main element with the title as its h1.
- `Stack({ gap? })`: children in a column. `gap` in points, default 8.
- `Row({ gap? })`: children in a row, wrapping. `gap` default 8.
- `Spacer({ size? })`: free space in a Row or Stack; with `size`, a fixed space of that many points.
- `Heading({ level?: 1|2|3|4 })`: a heading, default level 2.
- `Text({ muted? })`: a paragraph; `muted` for secondary text.
- `Button({ variant?: "primary"|"secondary"|"danger", onClick?, disabled? })`: a button element.
- `TextInput({ label, value, onChange?, placeholder?, disabled? })`: labelled text field; `onChange(string)`.
- `NumberInput({ label, value: number, onChange?, min?, max?, step?, disabled? })`: `onChange(number)`; empty gives NaN.
- `Checkbox({ label, checked, onChange?, disabled? })`: labelled checkbox; `onChange(boolean)`.
- `Select({ label, value, options, onChange?, disabled? })`: options are strings or `{ value, label }`; `onChange(string)`.
- `List({ items, render(item, index), empty?, label? })`: one list item per entry; `empty` shown when there are none.
- `Card({ title? })`: a grey box around its children, with an optional h2 title.
- `store(key, initial)`: a signal kept across reloads and relaunches (see below).
- `signal`, `computed`, `effect`: from `@preact/signals`.
- `useState`, `useEffect`, `useRef`: from `preact/hooks`.
- Types: `ComponentChildren`, `ComponentType`, `Signal`, `ReadonlySignal`, `ButtonVariant`, `SelectOption`.

## Store

`store(key, initial)` returns a signal. Its value is saved in the app's own storage and loaded on the next
run; `initial` is used until something has been saved under `key`. Keys are unique per app: use a prefix
such as `"todo.items"`. Values must be JSON-serializable. Calling `store` again with the same key returns
the same signal, so it is safe at module level or in a component. Read it as `s.value`, write
`s.value = next`. Components re-render when it changes.

## Errors

A render error shows a short message and is sent to the logs that `app_logs` returns. Errors in event
handlers or timers are not caught by the page; check `app_logs` for them.

## Example

```tsx
// main.tsx
import { render, Page, Row, Button, Text, store, Stack } from "magic";

const count = store("counter.value", 0);

function App() {
  return (
    <Page title="Counter">
      <Stack>
        <Text>Count: {count.value}</Text>
        <Row>
          <Button variant="primary" onClick={() => count.value++}>Add one</Button>
          <Button variant="danger" onClick={() => (count.value = 0)}>Reset</Button>
        </Row>
      </Stack>
    </Page>
  );
}

render(App);
```
