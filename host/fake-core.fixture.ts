// A stand-in core for core-client.test.ts: speaks the host↔core line protocol and misbehaves on demand.
import { appendFileSync } from "node:fs";

const out = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (process.env.FAKE_STARTS) appendFileSync(process.env.FAKE_STARTS, "start\n");
out({ event: "ready", version: "fake", socket: "/tmp/fake.sock" });

let buf = "";
process.stdin.on("data", (d) => {
  buf += d.toString();
  const lines = buf.split("\n");
  buf = lines.pop() ?? "";
  for (const line of lines) handle(JSON.parse(line));
});

function handle(req: { id: number; method: string; params: { name?: string } }) {
  const name = req.params.name;
  if (req.method === "shutdown") {
    if (process.env.FAKE_IGNORE_SHUTDOWN) return;
    out({ id: req.id, result: null });
    process.exit(0);
  }
  if (name === "crash") process.exit(1);
  if (name === "silent") return;
  if (name === "fail") return out({ id: req.id, error: { message: "nope" } });
  if (name === "split") {
    const s = `${JSON.stringify({ id: req.id, result: null })}\n`;
    process.stdout.write(s.slice(0, 5));
    setTimeout(() => process.stdout.write(s.slice(5)), 20);
    return;
  }
  if (name === "joined") {
    // an event and the response in one write, and a second event right behind
    process.stdout.write(
      `${JSON.stringify({ event: "window.close", name: "x" })}\n${JSON.stringify({ id: req.id, result: null })}\n${JSON.stringify({ event: "window.close", name: "y" })}\n`,
    );
    return;
  }
  if (req.method === "apps.list") return out({ id: req.id, result: [] });
  out({ id: req.id, result: null });
}
