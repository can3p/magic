// Shared shapes of the eval harness: what an eval is, what a driver does, what a record holds.
import type { Page } from "playwright";
import type { AppGrants, AuditEntry, GrantItem, StoredDoc, ToolInputs, ToolName } from "../core/contracts.ts";

export type Tokens = { input: number; output: number; cacheRead: number; cacheCreation: number };

/** One tool call an agent made, in order. `saved`, `errors` and `ok` are read from Magic's reply. */
export type ToolCall = {
  name: string;
  /** Tool input, each string cut to 300 chars. */
  input: unknown;
  /** The tool replied without an error. */
  ok: boolean;
  /** app_create, app_write and app_revert: was the change committed. */
  saved?: boolean;
  /** Number of errors the reply listed. */
  errors?: number;
  /** The reply's first 300 chars, to read a record without re-running. */
  reply?: string;
  /** A change's snapshot of the window after it, cut to 1500 chars. */
  snapshot?: string;
};

/** What one prompt cost the agent. */
export type TurnRecord = {
  prompt: string;
  toolCalls: ToolCall[];
  tokens: Tokens;
  costUsd: number;
  /** The agent's own count of model turns. */
  numTurns: number;
  ms: number;
  /** The agent's final text, cut to 2000 chars. */
  text: string;
  /** The driver failed this turn (timeout, bad exit, API error). */
  error?: string;
};

/** The MCP connection to the eval's own Magic. */
export type McpConn = {
  listTools(): Promise<{ name: string; description: string; inputSchema: object }[]>;
  call(tool: string, args: object): Promise<{ isError: boolean; text: string; structured: unknown }>;
  readResource(uri: string): Promise<string>;
};

export type DriverEnv = {
  /** Environment for `magic mcp`: points at the eval's own core. */
  env: Record<string, string>;
  repoRoot: string;
  /** A scratch directory for the agent's working directory and config. */
  workDir: string;
  model: string;
  mcp: McpConn;
  evalId: string;
  /** What the eval's `setup` made: fixture URLs and files, by name. */
  vars: Record<string, string>;
};

export type Driver = {
  readonly name: string;
  /** Runs one prompt; later prompts continue the same conversation. Never throws: failures set `error`. */
  turn(prompt: string, index: number): Promise<TurnRecord>;
  close(): Promise<void>;
};

export type DriverFactory = (env: DriverEnv) => Driver;

/** What an eval's check can reach. */
export type EvalCtx = {
  mcp: McpConn;
  /** Typed Magic tool call; throws on a tool error. */
  call<K extends ToolName>(tool: K, args: ToolInputs[K]): Promise<unknown>;
  turns: TurnRecord[];
  /** Apps whose window the host opened, in order. */
  opened: string[];
  /** The page of an app's window (waits for it). */
  page(name: string): Promise<Page>;
  /** Names of the apps that exist. */
  apps(): Promise<string[]>;
  /** The app's user data, read from its page through `__magic.data`; optionally one collection. */
  userData(app: string, collection?: string): Promise<StoredDoc[]>;
  /** Write one document into a collection through the page, as the app's own code would. */
  putDoc(app: string, collection: string, id: string, doc: unknown): Promise<void>;
  /** Errors the final app reports on a fresh load (uncaught, load, render), from app_logs: it reloads the app. */
  pageErrors(app: string): Promise<string[]>;
  /** What the eval's `setup` made: fixture URLs and files, by name. */
  vars: Record<string, string>;
  /** The eval's scratch directory (also where `setup` puts its files). */
  workDir: string;
  /** Every grant sheet the core showed, in order; the eval's host allowed each item. */
  sheets: { app: string; items: GrantItem[] }[];
  /** The app's requested items and their state, as the Apps × Grants window lists them. */
  grants(app: string): Promise<AppGrants | undefined>;
  /** The app's audit entries, newest first (the broker's log; agents cannot read it, the eval host can). */
  audit(app: string): Promise<AuditEntry[]>;
};

/** Fixtures an eval starts before its first turn. */
export type EvalWorld = {
  /** Named values; `{{name}}` in a prompt is replaced by the value. */
  vars: Record<string, string>;
  stop?(): void | Promise<void>;
};

export type CheckResult = { ok: boolean; notes: string[] };

export type EvalDef = {
  id: string;
  title: string;
  /** One per turn, same conversation. `{{name}}` is replaced by the `setup` variable of that name. */
  prompts: string[];
  /** Starts fixtures (servers, files in `workDir`); stopped after the run. */
  setup?(w: { workDir: string }): Promise<EvalWorld>;
  /** Runs after each turn, before the next prompt (the trip eval seeds its data here). */
  afterTurn?(ctx: EvalCtx, index: number): Promise<void>;
  check(ctx: EvalCtx): Promise<CheckResult>;
};

/** The record of one eval run: `evals/results/<time>-<driver>-<model>.json` holds a list of these. */
export type EvalRecord = {
  id: string;
  title: string;
  driver: string;
  model: string;
  ok: boolean;
  notes: string[];
  turns: TurnRecord[];
  totals: { toolCalls: number; tokens: Tokens; costUsd: number; seconds: number };
};

export type ResultFile = {
  time: string;
  driver: string;
  model: string;
  records: EvalRecord[];
};
