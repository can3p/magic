// Parsing `claude -p --output-format stream-json --verbose`: one JSON object per line. We read tool
// calls (by name, paired with their results), the session id, and the final result's usage, cost and time.
import { toolCall } from "../calls.ts";
import type { Tokens, ToolCall } from "../types.ts";

export type StreamSummary = {
  sessionId?: string;
  toolCalls: ToolCall[];
  tokens: Tokens;
  costUsd: number;
  numTurns: number;
  /** The CLI's own duration_ms, 0 when it printed no result. */
  durationMs: number;
  text: string;
  /** The result line said the run failed. */
  error?: string;
  /** The stream ended without a result line. */
  incomplete: boolean;
};

type Block = {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  is_error?: boolean;
  content?: string | { type: string; text?: string }[];
};
type Line = {
  type?: string;
  subtype?: string;
  session_id?: string;
  message?: { content?: Block[] | string };
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  duration_ms?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
};

const textOf = (c: Block["content"]): string =>
  typeof c === "string" ? c : (c ?? []).map((b) => b.text ?? "").join("\n");

export function parseStream(out: string): StreamSummary {
  const s: StreamSummary = {
    toolCalls: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    costUsd: 0,
    numTurns: 0,
    durationMs: 0,
    text: "",
    incomplete: true,
  };
  const uses = new Map<string, { name: string; input: unknown; at: number }>();
  const order: string[] = [];
  const results = new Map<string, ToolCall>();
  for (const raw of out.split("\n")) {
    if (!raw.trim()) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (line.session_id) s.sessionId = line.session_id;
    const content = line.message?.content;
    if (line.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === "tool_use" && b.id && b.name) {
          uses.set(b.id, { name: b.name, input: b.input, at: order.length });
          order.push(b.id);
        }
      }
    } else if (line.type === "user" && Array.isArray(content)) {
      for (const b of content) {
        if (b.type !== "tool_result" || !b.tool_use_id) continue;
        const use = uses.get(b.tool_use_id);
        if (use)
          results.set(b.tool_use_id, toolCall(use.name, use.input, b.is_error === true, textOf(b.content)));
      }
    } else if (line.type === "result") {
      s.incomplete = false;
      s.costUsd = line.total_cost_usd ?? 0;
      s.numTurns = line.num_turns ?? 0;
      s.durationMs = line.duration_ms ?? 0;
      s.text = (line.result ?? "").slice(0, 2000);
      const u = line.usage;
      s.tokens = {
        input: u?.input_tokens ?? 0,
        output: u?.output_tokens ?? 0,
        cacheRead: u?.cache_read_input_tokens ?? 0,
        cacheCreation: u?.cache_creation_input_tokens ?? 0,
      };
      if (line.is_error || (line.subtype && line.subtype !== "success")) {
        s.error = (line.result ?? line.subtype ?? "the run failed").slice(0, 300);
      }
    }
  }
  for (const id of order) {
    const use = uses.get(id);
    if (!use) continue;
    // A tool call with no result (the run ended first) is recorded as failed.
    s.toolCalls.push(results.get(id) ?? { ...toolCall(use.name, use.input, true, ""), ok: false });
  }
  return s;
}
