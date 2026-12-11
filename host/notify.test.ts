import { describe, expect, test } from "bun:test";
import { formatNotification, type NativeNotification, Notifier, type NotifyEvent } from "./notify.ts";

const apps = [
  { name: "weather", title: "Weather" },
  { name: "clock", title: "Clock" },
];
const ev = (name = "weather", title = "Rain soon", body = "Bring an umbrella"): NotifyEvent => ({
  event: "notify",
  name,
  title,
  body,
});
const setup = (show: (n: NativeNotification) => unknown = () => "ok", list = apps) => {
  const shown: NativeNotification[] = [];
  const opened: string[] = [];
  const n = new Notifier({
    show: (x) => {
      shown.push(x);
      return show(x);
    },
    open: (name) => void opened.push(name),
    apps: () => list,
  });
  return { n, shown, opened };
};

describe("formatNotification", () => {
  test("titles with the app's title and the notification's title; the body as given", () => {
    expect(formatNotification(ev(), apps)).toEqual({
      title: "Weather: Rain soon",
      body: "Bring an umbrella",
    });
  });
  test("an app missing from the list falls back to its name", () => {
    expect(formatNotification(ev("ghost"), apps).title).toBe("ghost: Rain soon");
  });
});

describe("Notifier", () => {
  test("a notify event makes one native notification call and records what it returned", () => {
    const { n, shown } = setup(() => ({ id: 9 }));
    n.notify(ev());
    expect(shown).toEqual([{ title: "Weather: Rain soon", body: "Bring an umbrella" }]);
    expect(n.shown).toBe(1);
    expect(n.last?.returned).toEqual({ id: 9 });
  });

  test("a throwing notification call is recorded, not raised", () => {
    const { n } = setup(() => {
      throw new Error("no permission");
    });
    expect(() => n.notify(ev())).not.toThrow();
    expect(n.last?.error).toContain("no permission");
  });

  test("clicking a notification opens its app, by id", () => {
    const { n, opened } = setup();
    const a = n.notify(ev("weather"));
    n.notify(ev("clock"));
    expect(n.click(a)).toBe("weather");
    expect(opened).toEqual(["weather"]);
  });

  test("a click without an id opens the newest notification's app", () => {
    const { n, opened } = setup();
    n.notify(ev("weather"));
    n.notify(ev("clock"));
    n.click();
    expect(opened).toEqual(["clock"]);
  });

  test("a click for an unknown notification, or for a deleted app, opens nothing", () => {
    const list = [...apps];
    const { n, opened } = setup(() => 0, list);
    const id = n.notify(ev("weather"));
    expect(n.click(999)).toBeUndefined();
    list.splice(0, 1);
    expect(n.click(id)).toBeUndefined();
    expect(opened).toEqual([]);
  });
});
