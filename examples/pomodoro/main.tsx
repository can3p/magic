/** @jsxImportSource preact */
import {
  Button,
  Heading,
  Page,
  Row,
  render,
  Stack,
  store,
  Text,
  TextInput,
  useEffect,
  useState,
} from "magic";

const FOCUS_SECONDS = 25 * 60;
const BREAK_SECONDS = 5 * 60;

const remaining = store("pomodoro.remaining", FOCUS_SECONDS);
const onBreak = store("pomodoro.onBreak", false);
const task = store("pomodoro.task", "");

const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function App() {
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      if (remaining.value > 0) {
        remaining.value -= 1;
        return;
      }
      // The timer ran out: switch between focus and break, and stop.
      onBreak.value = !onBreak.value;
      remaining.value = onBreak.value ? BREAK_SECONDS : FOCUS_SECONDS;
      setRunning(false);
    }, 1000);
    return () => clearInterval(id);
  }, [running]);

  const reset = () => {
    setRunning(false);
    remaining.value = onBreak.value ? BREAK_SECONDS : FOCUS_SECONDS;
  };

  return (
    <Page title="Pomodoro">
      <TextInput
        label="Working on"
        value={task.value}
        onChange={(v: string) => (task.value = v)}
        placeholder="Write the report"
      />
      <Stack gap={4}>
        <Heading level={2}>{onBreak.value ? "Break" : "Focus"}</Heading>
        <Text>
          <span aria-live="polite" style={{ fontSize: "48px", fontVariantNumeric: "tabular-nums" }}>
            {clock(remaining.value)}
          </span>
        </Text>
        {task.value !== "" && <Text muted>{task.value}</Text>}
      </Stack>
      <Row>
        <Button variant="primary" onClick={() => setRunning(!running)}>
          {running ? "Pause" : "Start"}
        </Button>
        <Button onClick={reset}>Reset</Button>
      </Row>
    </Page>
  );
}

render(App);
