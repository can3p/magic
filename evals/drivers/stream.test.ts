import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseStream } from "./stream.ts";

// A real `claude -p --output-format stream-json --verbose` run against Magic, trimmed to the lines we read.
const SAMPLE = readFileSync(join(import.meta.dir, "sample-stream.jsonl"), "utf8");

describe("parseStream", () => {
  test("reads tool calls by name with their saved flag, the session id, tokens, cost and turns", () => {
    const s = parseStream(SAMPLE);
    expect(s.incomplete).toBe(false);
    expect(s.error).toBeUndefined();
    expect(s.sessionId).toBe("b6635ff6-cd0d-4f82-abc6-02a936e05b17");
    expect(s.toolCalls).toHaveLength(1);
    expect(s.toolCalls[0]).toMatchObject({ name: "app_create", ok: true, saved: true, errors: 0 });
    expect(s.toolCalls[0]?.snapshot).toContain('heading "Hello"');
    expect(s.tokens).toEqual({ input: 4, output: 83, cacheRead: 10301, cacheCreation: 1546 });
    expect(s.costUsd).toBeCloseTo(0.000454, 6);
    expect(s.numTurns).toBe(2);
    expect(s.text).toBe("Done.");
  });

  test("a stream cut before its result is incomplete, and a tool call with no reply counts as failed", () => {
    const cut = SAMPLE.split("\n").slice(0, 1).join("\n");
    const s = parseStream(cut);
    expect(s.incomplete).toBe(true);
    expect(s.toolCalls).toHaveLength(1);
    expect(s.toolCalls[0]?.ok).toBe(false);
  });

  test("an error result sets error; a rendered (non-JSON) change reply is read too", () => {
    const lines = [
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "a", name: "mcp__magic__app_write", input: {} }] },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "a",
              content: [
                { type: "text", text: "not saved: the app keeps its previous version\n- [render] boom" },
              ],
            },
          ],
        },
      },
      { type: "result", subtype: "error_max_turns", is_error: true, num_turns: 3, usage: {} },
    ];
    const s = parseStream(lines.map((l) => JSON.stringify(l)).join("\n"));
    expect(s.error).toBeDefined();
    expect(s.toolCalls[0]).toMatchObject({ name: "app_write", saved: false, errors: 1 });
  });
});
