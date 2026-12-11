// Turning a Magic tool call into the record's ToolCall, from the reply's text (what an agent sees).
import type { ToolCall } from "./types.ts";

const CHANGES = new Set(["app_create", "app_write", "app_revert"]);

/** Strings in the input are cut so records stay small; the rest is kept as is. */
export function trim(v: unknown): unknown {
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (Array.isArray(v)) return v.map(trim);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x)]));
  return v;
}

/** What a change reply says: Magic's text, or (as Claude Code's stream carries it) the structured JSON. */
function readChange(text: string): { saved: boolean; errors: number; snapshot?: string } {
  if (text.startsWith("{")) {
    try {
      const r = JSON.parse(text) as { saved?: boolean; errors?: unknown[]; snapshot?: string };
      return { saved: r.saved === true, errors: r.errors?.length ?? 0, snapshot: r.snapshot };
    } catch {}
  }
  const i = text.indexOf("\nsnapshot:\n");
  return {
    saved: text.startsWith("saved"),
    errors: text.split("\n").filter((l) => l.startsWith("- [")).length,
    snapshot: i >= 0 ? text.slice(i + 11) : undefined,
  };
}

/** `name` may carry the MCP prefix (`mcp__magic__app_write`). */
export function toolCall(name: string, input: unknown, isError: boolean, text: string): ToolCall {
  const short = name.replace(/^mcp__magic__/, "");
  const call: ToolCall = { name: short, input: trim(input), ok: !isError, reply: text.slice(0, 300) };
  if (!isError && CHANGES.has(short)) {
    const c = readChange(text);
    call.saved = c.saved;
    call.errors = c.errors;
    if (c.snapshot !== undefined) call.snapshot = c.snapshot.slice(0, 1500);
  }
  return call;
}
