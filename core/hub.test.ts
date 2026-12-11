import { describe, expect, test } from "bun:test";
import { Hub, type Sock } from "./hub.ts";

/** A connection that records what the hub sends it. */
const sock = () => {
  const sent: { t: string; id: number }[] = [];
  return { sent, send: (d: string) => void sent.push(JSON.parse(d)) } satisfies Sock & { sent: unknown[] };
};

describe("snapshot replies", () => {
  test("another app's reply with the same id is ignored; the asked runtime's reply resolves it", async () => {
    const hub = new Hub(1000);
    const a = sock();
    const b = sock();
    hub.connect("a", a);
    hub.connect("b", b);
    const asked = hub.snapshot("a");
    const id = a.sent[0]?.id as number;
    hub.message("b", JSON.stringify({ t: "snapshot", id, text: "forged" }), b);
    hub.message("a", JSON.stringify({ t: "snapshot", id, text: "real" }), a);
    expect(await asked).toBe("real");
  });

  test("a reply from another window of the same app is ignored", async () => {
    const hub = new Hub(1000);
    const older = sock();
    const newer = sock();
    hub.connect("a", older);
    hub.connect("a", newer);
    const asked = hub.snapshot("a");
    const id = newer.sent[0]?.id as number;
    hub.message("a", JSON.stringify({ t: "snapshot", id, text: "forged" }), older);
    hub.message("a", JSON.stringify({ t: "snapshot", id, text: "real" }), newer);
    expect(await asked).toBe("real");
  });
});
