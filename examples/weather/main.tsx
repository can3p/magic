/** @jsxImportSource preact */
import {
  Button,
  Card,
  capabilities,
  granted,
  net,
  notify,
  Page,
  Row,
  render,
  Select,
  Stack,
  signal,
  store,
  Table,
  Text,
  useEffect,
} from "magic";

// The fixture weather API (`bun fixtures/serve.ts`). Point API at a real keyless API to use real data: change
// the host under `net` in app.json to match.
const API = "http://127.0.0.1:8402";
const CITIES = ["Amsterdam", "Lisbon", "Oslo"];

type Forecast = {
  city: string;
  country: string;
  current: { tempC: number; condition: string };
  days: { date: string; minC: number; maxC: number; condition: string }[];
};

const picked = store("weather.city", CITIES[0] as string);
const forecasts = signal<Forecast[]>([]);
const problem = signal("");
const loading = signal(false);

async function load(): Promise<void> {
  loading.value = true;
  problem.value = "";
  try {
    forecasts.value = await Promise.all(
      CITIES.map((c) => net.json<Forecast>(`${API}/forecast?city=${encodeURIComponent(c)}`)),
    );
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

async function tellFreezing(): Promise<void> {
  const cold = forecasts.value.filter((f) => f.current.tempC <= 0).map((f) => f.city);
  const body = cold.length > 0 ? `${cold.join(", ")} at or below freezing now` : "No city is freezing now";
  await notify({ title: "Weather check", body });
}

function App() {
  const ok = granted("net");
  useEffect(() => {
    if (ok && forecasts.value.length === 0 && !loading.value) void load();
  }, [ok]);

  if (!ok) {
    const pending = capabilities().filter((c) => c.driver === "net");
    return (
      <Page title="Weather">
        <Text>
          Waiting for you to allow {pending.map((c) => c.item).join(", ") || "network access"} in Magic.
        </Text>
      </Page>
    );
  }

  const shown = forecasts.value.find((f) => f.city === picked.value);
  return (
    <Page title="Weather">
      <Stack>
        {problem.value && <Text>{problem.value}</Text>}
        <Row>
          {forecasts.value.map((f) => (
            <Card title={f.city}>
              <Text>{`${f.current.tempC} C, ${f.current.condition}`}</Text>
            </Card>
          ))}
        </Row>
        <Select
          label="City"
          value={picked.value}
          options={CITIES}
          onChange={(v: string) => (picked.value = v)}
        />
        {shown && (
          <Table
            columns={[
              { key: "date", label: "Date" },
              { key: "minC", label: "Min" },
              { key: "maxC", label: "Max" },
              { key: "condition", label: "Conditions" },
            ]}
            rows={shown.days}
          />
        )}
        <Row>
          <Button onClick={() => void load()} disabled={loading.value}>
            Refresh
          </Button>
          <Button
            variant="secondary"
            onClick={() => void tellFreezing()}
            disabled={!granted("notifications")}
          >
            Notify me about frost
          </Button>
        </Row>
        {!granted("notifications") && <Text muted>Notifications are not allowed.</Text>}
      </Stack>
    </Page>
  );
}

render(App);
