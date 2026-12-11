import { describe, expect, test } from "bun:test";
import { answerConfirm, deleteWithConfirm, onAppDeleted, requestDelete, type ShowDialog } from "./delete.ts";

type Call = [string, unknown];
const recorder = () => {
  const calls: Call[] = [];
  return { calls, request: async (m: string, p: unknown) => void calls.push([m, p]) };
};
const click =
  (response: number): ShowDialog =>
  async () => ({ response });
const ev = {
  event: "confirm" as const,
  id: 7,
  title: "Delete clock?",
  message: "Goes to the Trash.",
  action: "Delete",
};

describe("answerConfirm", () => {
  test("shows the title, message and action button plus Cancel; the action button answers ok:true", async () => {
    const r = recorder();
    let shown: Parameters<ShowDialog>[0] | undefined;
    const ok = await answerConfirm(
      ev,
      async (o) => {
        shown = o;
        return { response: 0 };
      },
      r.request as never,
    );
    expect(ok).toBe(true);
    expect(shown?.buttons).toEqual(["Delete", "Cancel"]);
    expect(shown?.title).toBe("Delete clock?");
    expect(shown?.detail).toBe("Goes to the Trash.");
    expect(r.calls).toEqual([["confirm.answer", { id: 7, ok: true }]]);
  });

  test("Cancel, and a dialog that fails, answer ok:false", async () => {
    for (const show of [
      click(1),
      (async () => {
        throw new Error("no ui");
      }) as ShowDialog,
    ]) {
      const r = recorder();
      expect(await answerConfirm(ev, show, r.request as never)).toBe(false);
      expect(r.calls).toEqual([["confirm.answer", { id: 7, ok: false }]]);
    }
  });
});

describe("deleteWithConfirm (Delete in the launcher and menu bar)", () => {
  const clock = { name: "clock", title: "World Clock" };
  test("confirm names the app and the Trash; Delete calls app.delete", async () => {
    const r = recorder();
    let shown: Parameters<ShowDialog>[0] | undefined;
    const done = await deleteWithConfirm(
      clock,
      async (o) => {
        shown = o;
        return { response: 0 };
      },
      r.request as never,
    );
    expect(done).toBe(true);
    expect(shown?.title).toContain("World Clock");
    expect(`${shown?.detail}`).toContain("Trash");
    expect(r.calls).toEqual([["app.delete", { name: "clock" }]]);
  });

  test("Cancel deletes nothing", async () => {
    const r = recorder();
    expect(await deleteWithConfirm(clock, click(1), r.request as never)).toBe(false);
    expect(r.calls).toEqual([]);
  });
});

describe("onAppDeleted", () => {
  test("removes the stub and hotkey, closes the window, clears the partition; one failing step does not stop the rest", async () => {
    const seen: string[] = [];
    const logs: string[] = [];
    await onAppDeleted(
      { event: "app.deleted", name: "clock", id: "id1" },
      {
        removeStub: (id) => {
          seen.push(`stub:${id}`);
          throw new Error("disk");
        },
        removeHotkey: (n) => void seen.push(`hotkey:${n}`),
        closeWindow: (n) => void seen.push(`window:${n}`),
        clearPartition: async (id) => {
          seen.push(`partition:${id}`);
          return false;
        },
        log: (m) => void logs.push(m),
      },
    );
    expect(seen).toEqual(["stub:id1", "hotkey:clock", "window:clock", "partition:id1"]);
    expect(logs.some((l) => l.includes("disk"))).toBe(true);
    expect(logs.some((l) => l.includes("not cleared"))).toBe(true);
  });
});

describe("requestDelete (launcher POST /delete and the menu's Delete… both call it)", () => {
  const list = () => [{ name: "clock", title: "World Clock" }];
  test("shows the confirm first; app.delete is sent only after the Delete button", async () => {
    const r = recorder();
    const order: string[] = [];
    const done = await requestDelete(
      "clock",
      list,
      async () => {
        order.push(`dialog(calls so far: ${r.calls.length})`);
        return { response: 0 };
      },
      r.request as never,
      () => {},
    );
    expect(done).toBe(true);
    expect(order).toEqual(["dialog(calls so far: 0)"]);
    expect(r.calls).toEqual([["app.delete", { name: "clock" }]]);
  });

  test("Cancel, a failing dialog and an unknown app never send app.delete", async () => {
    const errors: string[] = [];
    for (const [name, show] of [
      ["clock", click(1)],
      [
        "clock",
        (async () => {
          throw new Error("no ui");
        }) as ShowDialog,
      ],
      ["ghost", click(0)],
    ] as const) {
      const r = recorder();
      expect(await requestDelete(name, list, show, r.request as never, (m) => void errors.push(m))).toBe(
        false,
      );
      expect(r.calls).toEqual([]);
    }
    expect(errors).toHaveLength(1);
  });
});
