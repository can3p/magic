/** @jsxImportSource preact */
import { Button, Card, collection, DateInput, List, Stack, store, Text, TextArea, TextInput } from "magic";

export const trips = collection<{ name: string; start: string; end: string; notes: string }>("trips");

// The draft of the trip being typed lives in store(), so a change to the app keeps it.
const draft = store("trip.draft", { name: "", start: "", end: "", notes: "" });

export function Trips() {
  const d = draft.value;
  const set = (patch: Partial<typeof d>) => {
    draft.value = { ...d, ...patch };
  };
  const add = async () => {
    if (d.name.trim() === "") return;
    await trips.add(d);
    draft.value = { name: "", start: "", end: "", notes: "" };
  };
  return (
    <Stack>
      <Card title="New trip">
        <Stack>
          <TextInput label="Trip name" value={d.name} onChange={(name) => set({ name })} />
          <DateInput label="Start" value={d.start} onChange={(start) => set({ start })} />
          <DateInput label="End" value={d.end} onChange={(end) => set({ end })} />
          <TextArea label="Notes" value={d.notes} onChange={(notes) => set({ notes })} />
          <Button variant="primary" onClick={add}>
            Add trip
          </Button>
        </Stack>
      </Card>
      <List
        label="Trips"
        items={trips.all.value}
        empty="No trips yet"
        render={(t) => (
          <Stack>
            <Text>{`${t.name}: ${t.start || "?"} to ${t.end || "?"}`}</Text>
            {t.notes ? <Text muted>{t.notes}</Text> : null}
            <Button variant="danger" onClick={() => trips.remove(t.id)}>
              {`Remove ${t.name}`}
            </Button>
          </Stack>
        )}
      />
    </Stack>
  );
}
