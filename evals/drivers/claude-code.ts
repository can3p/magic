// The claude-code driver: `claude -p … --output-format stream-json --verbose` with an MCP config that names
// only Magic (`magic mcp` against the eval's own core). Only Magic's tools and MCP resources are allowed,
// so the agent must build through Magic. Later turns resume the same session.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DriverFactory, TurnRecord } from "../types.ts";
import { parseStream } from "./stream.ts";

export const TURN_TIMEOUT_MS = 10 * 60 * 1000;

export function mcpConfig(repoRoot: string, env: Record<string, string>): object {
  const keep = Object.fromEntries(
    Object.entries(env).filter(([k]) => k.startsWith("MAGIC_") || k === "PATH" || k === "HOME"),
  );
  return {
    mcpServers: { magic: { command: "bun", args: [join(repoRoot, "cli/magic.ts"), "mcp"], env: keep } },
  };
}

/** The `claude` arguments for one turn. */
export function claudeArgs(prompt: string, model: string, configPath: string, sessionId?: string): string[] {
  return [
    "-p",
    prompt,
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--mcp-config",
    configPath,
    "--strict-mcp-config",
    "--tools",
    "",
    "--allowedTools",
    "mcp__magic",
    "ListMcpResourcesTool",
    "ReadMcpResourceTool",
    "--permission-mode",
    "dontAsk",
    ...(sessionId ? ["--resume", sessionId] : []),
  ];
}

export const claudeCodeDriver: DriverFactory = (env) => {
  const configPath = join(env.workDir, "mcp.json");
  writeFileSync(configPath, JSON.stringify(mcpConfig(env.repoRoot, env.env)));
  let sessionId: string | undefined;
  return {
    name: "claude-code",
    async turn(prompt, index): Promise<TurnRecord> {
      const t0 = Date.now();
      const proc = Bun.spawn(["claude", ...claudeArgs(prompt, env.model, configPath, sessionId)], {
        cwd: env.workDir,
        env: env.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const timer = setTimeout(() => proc.kill(), TURN_TIMEOUT_MS);
      const [out, err] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const code = await proc.exited;
      clearTimeout(timer);
      writeFileSync(join(env.workDir, `stream-${index}.jsonl`), out);
      const s = parseStream(out);
      sessionId = s.sessionId ?? sessionId;
      const error =
        s.error ??
        (s.incomplete ? `claude exited ${code} with no result: ${err.slice(-300).trim()}` : undefined);
      return {
        prompt,
        toolCalls: s.toolCalls,
        tokens: s.tokens,
        costUsd: s.costUsd,
        numTurns: s.numTurns,
        ms: Date.now() - t0,
        text: s.text,
        ...(error && { error }),
      };
    },
    async close() {},
  };
};
