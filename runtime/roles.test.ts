import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { SNAPSHOT_MAX_CHARS } from "../core/contracts.ts";
import { makeContext } from "./checks.ts";
import { findByName, snapshot } from "./snapshot.ts";

const dom = (html: string) => {
  const win = new Window({ url: "http://127.0.0.1:1/" });
  win.document.body.innerHTML = html;
  return win;
};
const snap = (win: Window) => snapshot(win.document.body as unknown as Node);

// The markup sdk/ui.tsx renders for Tabs, Dialog and Table.
const TABS = `<div class="magic-tabs"><div role="tablist" class="magic-tablist">
  <button type="button" role="tab" id="t-0" aria-selected="false" aria-controls="p" class="magic-tab">Trips</button>
  <button type="button" role="tab" id="t-1" aria-selected="true" aria-controls="p" class="magic-tab">Budget</button></div>
  <div role="tabpanel" id="p" aria-labelledby="t-1" class="magic-tabpanel"><button>Add cost</button></div></div>`;
const DIALOG = `<div class="magic-dialog-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="d-title" tabindex="-1">
  <h2 id="d-title">New trip</h2><label for="n">Name</label><input id="n"><button>Save</button></section></div>`;
const TABLE = (rows: string) =>
  `<table class="magic-table"><thead><tr><th scope="col">City</th><th scope="col">Country</th><th scope="col">Days</th></tr></thead><tbody>${rows}</tbody></table>`;

describe("tabs, dialogs and tables in the snapshot", () => {
  test("tabs: tablist, tab with selected, tabpanel named by its tab", () => {
    expect(snap(dom(TABS))).toBe(
      [
        "tablist",
        '  tab "Trips"',
        '  tab "Budget" selected',
        'tabpanel "Budget"',
        '  button "Add cost"',
      ].join("\n"),
    );
  });

  test("dialog is named by its title and marked modal; aria-label also names it", () => {
    expect(snap(dom(DIALOG))).toBe(
      ['dialog "New trip" modal', '  heading "New trip" level=2', '  textbox "Name"', '  button "Save"'].join(
        "\n",
      ),
    );
    expect(snap(dom(`<div role="dialog" aria-label="Help"><p>x</p></div>`))).toBe(
      'dialog "Help"\n  text "x"',
    );
  });

  test("tables: one line per row, header row as columnheader, caption or aria-label names the table", () => {
    const rows = `<tr><td>Lisbon</td><td>Portugal</td><td>2</td></tr><tr><td>Porto</td><td></td><td>3</td></tr>`;
    expect(snap(dom(TABLE(rows)))).toBe(
      [
        "table",
        '  columnheader "City | Country | Days"',
        '  row "Lisbon | Portugal | 2"',
        '  row "Porto |  | 3"',
      ].join("\n"),
    );
    expect(snap(dom(`<table aria-label="Stops"><tr><td>A</td></tr></table>`))).toBe(
      'table "Stops"\n  row "A"',
    );
    expect(snap(dom(`<table><caption>Itinerary</caption><tr><td>A</td></tr></table>`))).toBe(
      'table "Itinerary"\n  row "A"',
    );
    expect(snap(dom(TABLE(`<tr><td class="magic-empty" colspan="3">Nothing here yet.</td></tr>`)))).toContain(
      '  row "Nothing here yet."',
    );
  });

  test("a row with controls lists its cells so the controls stay visible", () => {
    const html = `<table><tr><td>Lisbon</td><td><button>Delete</button></td></tr></table>`;
    expect(snap(dom(html))).toBe(
      ["table", "  row", '    cell "Lisbon"', "    cell", '      button "Delete"'].join("\n"),
    );
  });

  test("explicit table roles on divs read the same", () => {
    const html = `<div role="table"><div role="row"><div role="cell">a</div><div role="cell">b</div></div></div>`;
    expect(snap(dom(html))).toBe('table\n  row "a | b"');
  });

  test("a 20-row table stays well within SNAPSHOT_MAX_CHARS and uncut", () => {
    const rows = Array.from(
      { length: 20 },
      (_, i) => `<tr><td>City ${i}</td><td>Country ${i}</td><td>${i}</td></tr>`,
    ).join("");
    const text = snap(dom(TABLE(rows)));
    expect(text.split("\n")).toHaveLength(22);
    expect(text.length).toBeLessThan(SNAPSHOT_MAX_CHARS / 3);
    expect(text).toContain('row "City 19 | Country 19 | 19"');
    expect(text).not.toContain("(cut)");
  });
});

describe("checks still find things", () => {
  test("findByName finds tabs and the controls inside dialogs and panels", () => {
    const win = dom(TABS + DIALOG);
    const body = win.document.body as unknown as Node;
    expect(findByName(body, "Trips", ["button", "tab"])?.id).toBe("t-0");
    expect(findByName(body, "Trips", ["button"])).toBeNull();
    expect(findByName(body, "Save", ["button"])?.tagName).toBe("BUTTON");
    expect(findByName(body, "Name", ["textbox"])?.id).toBe("n");
  });

  test("t.click on a tab and t.see on a table row work", async () => {
    const win = dom(TABS + TABLE(`<tr><td>Lisbon</td><td>Portugal</td><td>2</td></tr>`));
    let clicked = 0;
    win.document.getElementById("t-0")?.addEventListener("click", () => clicked++);
    const t = makeContext({ win, doc: win.document } as unknown as Parameters<typeof makeContext>[0], {
      sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
      now: Date.now,
    });
    await t.click("Trips");
    expect(clicked).toBe(1);
    await t.see('row "Lisbon | Portugal | 2"');
    await expect(t.click("Missing tab")).rejects.toThrow("tab");
  });
});
