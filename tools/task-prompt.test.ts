import { describe, expect, test } from "bun:test";
import { buildPrompt, parseMilestone } from "./task-prompt.ts";

const MD = `## M9 — Example
Status: running · Depends on: — · Branch: \`m9-example\`

Goal: prove the parser. It spans
two lines.

### Shared design

- Use the widget protocol.

### Tasks

| Id | Task | Tier | Owns | After | State |
|---|---|---|---|---|---|
| A | Build the widget | cheap | \`core/widget.ts\` | — | todo |
| B | Wire it | strong | see A | A | todo |
| C | Look at it | owner | — | B | todo |

### A — Widget

Make it round.

### Open questions

None.
`;

describe("parseMilestone", () => {
  test("reads the title, the whole goal paragraph and every task row", () => {
    const m = parseMilestone(MD);
    expect(m.title).toBe("M9 — Example");
    expect(m.goal).toBe("Goal: prove the parser. It spans\ntwo lines.");
    expect([...m.tasks.keys()]).toEqual(["A", "B", "C"]);
    expect(m.tasks.get("A")?.owns).toBe("`core/widget.ts`");
  });
});

describe("buildPrompt", () => {
  const m = parseMilestone(MD);

  test("starts with the model for the tier and carries design, row and section", () => {
    const p = buildPrompt(m, "A");
    expect(p.split("\n")[0]).toBe("model: haiku");
    expect(p).toContain("You own: `core/widget.ts`.");
    expect(p).toContain("- Use the widget protocol.");
    expect(p).toContain("| A | Build the widget | cheap | `core/widget.ts` | — |");
    expect(p).toContain("### A — Widget\n\nMake it round.");
    expect(p).not.toContain("None.");
  });

  test("asks the coordinator to fill owned files it can't read from the row", () => {
    const p = buildPrompt(m, "B");
    expect(p.split("\n")[0]).toBe("model: opus");
    expect(p).toContain("You own: <FILL: the files this task owns>.");
    expect(p).not.toContain("### A");
  });

  test("refuses owner checkpoints and unknown ids", () => {
    expect(() => buildPrompt(m, "C")).toThrow("not dispatchable");
    expect(() => buildPrompt(m, "Z")).toThrow("no task Z");
  });
});
