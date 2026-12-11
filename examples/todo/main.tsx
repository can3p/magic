/** @jsxImportSource preact */
import { Button, Checkbox, List, Page, Row, render, Stack, store, TextInput, useState } from "magic";

type Todo = { id: number; text: string; done: boolean };

const todos = store("todo.items", [] as Todo[]);
const nextId = store("todo.nextId", 1);

function App() {
  const [draft, setDraft] = useState("");
  const items = todos.value;
  const open = items.filter((t: Todo) => !t.done).length;

  const add = () => {
    const text = draft.trim();
    if (text === "") return;
    todos.value = [...todos.value, { id: nextId.value, text, done: false }];
    nextId.value += 1;
    setDraft("");
  };

  const update = (id: number, patch: Partial<Todo>) => {
    todos.value = todos.value.map((t: Todo) => (t.id === id ? { ...t, ...patch } : t));
  };

  const remove = (id: number) => {
    todos.value = todos.value.filter((t: Todo) => t.id !== id);
  };

  return (
    <Page title="To-do">
      <Row>
        <TextInput label="New task" value={draft} onChange={setDraft} placeholder="Buy milk" />
        <Button variant="primary" onClick={add} disabled={draft.trim() === ""}>
          Add
        </Button>
      </Row>
      <p aria-live="polite">{open === 0 ? "Nothing open" : `${open} open`}</p>
      <List
        label="Tasks"
        items={items}
        empty="No tasks yet. Add one above."
        render={(t: Todo) => (
          <Row>
            <Checkbox label={t.text} checked={t.done} onChange={(done: boolean) => update(t.id, { done })} />
            <Button variant="danger" onClick={() => remove(t.id)}>
              Delete
            </Button>
          </Row>
        )}
      />
      <Stack>
        {items.length > 0 && (
          <Button onClick={() => (todos.value = items.filter((t: Todo) => !t.done))}>Clear done</Button>
        )}
      </Stack>
    </Page>
  );
}

render(App);
