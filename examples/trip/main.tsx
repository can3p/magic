/** @jsxImportSource preact */
import { Page, render, Stack, store, Tabs, Text } from "magic";
import { Places } from "./places.tsx";
import { Trips } from "./trips.tsx";

const tab = store("trip.tab", "trips");

function App() {
  return (
    <Page title="Trip planner">
      <Tabs
        tabs={[
          { id: "trips", label: "Trips" },
          { id: "places", label: "Places" },
        ]}
        value={tab.value}
        onChange={(id) => {
          tab.value = id;
        }}
      >
        <Stack>{tab.value === "trips" ? <Trips /> : <Places />}</Stack>
      </Tabs>
      <Text muted>Everything you add stays on this Mac.</Text>
    </Page>
  );
}

render(App);
