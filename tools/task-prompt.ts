// Builds subagent prompts from a milestone file, so the coordinator pastes rather than writes them.
//   bun tools/task-prompt.ts m1 A B     one prompt per task, separated by =====
// Each prompt's first line is `model: <opus|sonnet|haiku>`, from the task's tier. The prompt carries the
// milestone's goal and shared design, the task's table row and its `### <id>` section, if any.
// `<FILL: …>` marks what the coordinator must complete before dispatching.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const MODELS: Record<string, string> = { strong: "opus", mid: "sonnet", cheap: "haiku" };

export type Task = { id: string; task: string; tier: string; owns: string; after: string; state: string };

export type Milestone = {
  title: string;
  goal: string;
  sections: Map<string, string>;
  tasks: Map<string, Task>;
};

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

export function parseMilestone(md: string): Milestone {
  const title = md.match(/^## +(.+)$/m)?.[1]?.trim() ?? "";
  const parts = md.split(/^### +/m);
  const head = parts[0] ?? "";
  const goal =
    head
      .split(/\n\s*\n/)
      .find((p) => p.startsWith("Goal:"))
      ?.trim() ?? "";
  const sections = new Map<string, string>();
  for (const part of parts.slice(1)) {
    const nl = part.indexOf("\n");
    sections.set(part.slice(0, nl).trim(), part.slice(nl + 1).trim());
  }
  const tasks = new Map<string, Task>();
  for (const line of (sections.get("Tasks") ?? "").split("\n")) {
    if (!line.startsWith("|")) continue;
    const [id = "", task = "", tier = "", owns = "", after = "", state = ""] = cells(line);
    if (id === "Id" || /^-+$/.test(id)) continue;
    tasks.set(id, { id, task, tier, owns, after, state });
  }
  return { title, goal, sections, tasks };
}

/** The `### <id> — …` section of a task, if the milestone has one. */
export function taskSection(m: Milestone, id: string): string | undefined {
  for (const [heading, body] of m.sections) {
    if (heading === id || heading.startsWith(`${id} `)) return `### ${heading}\n\n${body}`;
  }
  return undefined;
}

function ownedFiles(owns: string): string {
  if (!owns || owns === "—" || /\bsee\b/i.test(owns)) return "<FILL: the files this task owns>";
  return owns;
}

export function buildPrompt(m: Milestone, id: string): string {
  const t = m.tasks.get(id);
  if (!t) throw new Error(`no task ${id} in ${m.title}`);
  const model = MODELS[t.tier];
  if (!model) throw new Error(`task ${id} has tier "${t.tier}": not dispatchable`);
  const section = taskSection(m, id);
  const design = m.sections.get("Shared design");
  return [
    `model: ${model}`,
    "",
    `You are a subagent on Magic, milestone ${m.title}. Do task ${id} and nothing else.`,
    "",
    "Rules:",
    "- Read only this prompt, AGENTS.md (already loaded) and the files you own or test. Don't read docs/plan/.",
    `- You own: ${ownedFiles(t.owns)}. Edit nothing else; if you need a change elsewhere, say so under needs:.`,
    "- Run no git commands and delete no tracked files.",
    "- Iterate with `bun run test-q <path>` and `bun run lint-q <path>`; finish with `bun run check-q` green.",
    "  On a failure follow the test-failure skill. Two failed fixes: stop and report BLOCKED.",
    "- Write the tests that prove your task: each must fail if the behavior it names breaks.",
    "- A doc your change makes untrue is updated in the same task, if you own it; else list it under needs:.",
    "- An API you used but could not run here (a platform SDK, a native call): name it under unsure:.",
    "",
    "Reply in at most 12 lines, no code and no logs:",
    `DONE ${id} | BLOCKED ${id}: <reason>`,
    "files: <changed files>",
    "tests: <what the new tests prove, and the check-q line>",
    "bugs: <problems you saw outside your task, one line each, or none>",
    "needs: <what you need from the coordinator, or none>",
    "unsure: <APIs you used without running them, or none>",
    "",
    "## Milestone goal",
    "",
    m.goal || "<FILL: goal>",
    ...(design ? ["", "## Shared design", "", design] : []),
    "",
    "## Your task",
    "",
    "| Id | Task | Tier | Owns | After |",
    "|---|---|---|---|---|",
    `| ${t.id} | ${t.task} | ${t.tier} | ${t.owns} | ${t.after} |`,
    ...(section ? ["", section] : []),
    "",
    "Done when: <FILL: the observable result, and the check that proves it>",
  ].join("\n");
}

if (import.meta.main) {
  const [milestone, ...ids] = process.argv.slice(2);
  if (!milestone || ids.length === 0) {
    console.error("usage: bun tools/task-prompt.ts <milestone> <task id>...");
    process.exit(2);
  }
  const path = join(import.meta.dir, "..", "docs/plan", `${milestone.toLowerCase()}.md`);
  const m = parseMilestone(readFileSync(path, "utf8"));
  try {
    console.log(ids.map((id) => buildPrompt(m, id)).join("\n=====\n"));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
