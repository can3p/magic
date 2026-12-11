// The api driver: a minimal tool loop over the Messages API with fetch, no SDK. Tools mirror Magic's MCP
// tool list, plus read_resource for magic://sdk. Used only when ANTHROPIC_API_KEY is set. Not run in CI.
import { toolCall } from "../calls.ts";
import type { DriverFactory, ToolCall, TurnRecord } from "../types.ts";

const URL = "https://api.anthropic.com/v1/messages";
const MAX_STEPS = 40;
/** USD per million tokens (input, output) by model family; unknown models cost 0 in the record. */
const PRICES: [RegExp, number, number][] = [
  [/haiku/, 1, 5],
  [/sonnet/, 3, 15],
  [/opus/, 15, 75],
];

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
type Message = { role: "user" | "assistant"; content: string | Block[] };
type Reply = {
  content: Block[];
  stop_reason: string;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  error?: { message: string };
};

export const apiDriver: DriverFactory = (env) => {
  const key = process.env.ANTHROPIC_API_KEY;
  const messages: Message[] = [];
  let tools: { name: string; description: string; input_schema: object }[] | undefined;
  return {
    name: "api",
    async turn(prompt): Promise<TurnRecord> {
      const t0 = Date.now();
      const calls: ToolCall[] = [];
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
      let steps = 0;
      let text = "";
      let error: string | undefined;
      if (!key) error = "ANTHROPIC_API_KEY is not set";
      else {
        tools ??= [
          ...(await env.mcp.listTools()).map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema,
          })),
          {
            name: "read_resource",
            description: "Read an MCP resource, for example magic://sdk, the SDK reference.",
            input_schema: { type: "object", properties: { uri: { type: "string" } }, required: ["uri"] },
          },
        ];
        const instructions =
          "You build desktop apps with Magic: use app_create and app_write. Read magic://sdk with read_resource before writing code.";
        messages.push({ role: "user", content: prompt });
        try {
          for (; steps < MAX_STEPS; steps++) {
            const res = await fetch(URL, {
              method: "POST",
              headers: {
                "x-api-key": key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                model: env.model,
                max_tokens: 16000,
                system: instructions,
                tools,
                messages,
              }),
            });
            const reply = (await res.json()) as Reply;
            if (!res.ok) throw new Error(reply.error?.message ?? `HTTP ${res.status}`);
            tokens.input += reply.usage.input_tokens;
            tokens.output += reply.usage.output_tokens;
            tokens.cacheRead += reply.usage.cache_read_input_tokens ?? 0;
            tokens.cacheCreation += reply.usage.cache_creation_input_tokens ?? 0;
            messages.push({ role: "assistant", content: reply.content });
            text = reply.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
            const uses = reply.content.filter((b) => b.type === "tool_use");
            if (uses.length === 0) break;
            const results: Block[] = [];
            for (const u of uses) {
              if (u.type !== "tool_use") continue;
              if (u.name === "read_resource") {
                const uri = String((u.input as { uri?: unknown }).uri ?? "");
                try {
                  results.push({
                    type: "tool_result",
                    tool_use_id: u.id,
                    content: await env.mcp.readResource(uri),
                  });
                  calls.push({ name: "read_resource", input: uri, ok: true });
                } catch (e) {
                  results.push({
                    type: "tool_result",
                    tool_use_id: u.id,
                    content: String(e),
                    is_error: true,
                  });
                  calls.push({ name: "read_resource", input: uri, ok: false });
                }
                continue;
              }
              const r = await env.mcp.call(u.name, u.input as object);
              calls.push(toolCall(u.name, u.input, r.isError, r.text));
              results.push({ type: "tool_result", tool_use_id: u.id, content: r.text, is_error: r.isError });
            }
            messages.push({ role: "user", content: results });
          }
        } catch (e) {
          error = (e as Error).message;
        }
      }
      const price = PRICES.find(([re]) => re.test(env.model));
      const costUsd = price
        ? ((tokens.input + tokens.cacheCreation * 1.25 + tokens.cacheRead * 0.1) * price[1] +
            tokens.output * price[2]) /
          1e6
        : 0;
      return {
        prompt,
        toolCalls: calls,
        tokens,
        costUsd,
        numTurns: steps + 1,
        ms: Date.now() - t0,
        text: text.slice(0, 2000),
        ...(error && { error }),
      };
    },
    async close() {},
  };
};
