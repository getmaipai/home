// The coding agents a person can hand work to: the fixed facts about each (its name, glyph and where the work runs). Whether one is signed in,
// what it used and its limits come from the hub (codingAccountsApi).
export type AgentId = "local" | "claude-code" | "codex" | "claude-api";

export interface AgentAccount {
  id: AgentId;
  name: string;
  /** A generic glyph from the kit icon set, never a service mark (TRADEMARKS.md). */
  glyph: "cpu" | "terminal" | "code" | "key";
  /** Where the work runs, as a plain label. */
  where: "home" | "anthropic" | "openai";
  /** The hub's names for this agent: in the account states, and in the usage rows. The local coder needs no account. */
  statusId?: "claude_code" | "codex" | "claude_api";
  usageId: "local" | "claude_code" | "codex" | "claude_api";
}

export const AGENT_ACCOUNTS: readonly AgentAccount[] = [
  { id: "local", name: "Local coder", glyph: "cpu", where: "home", usageId: "local" },
  { id: "claude-code", name: "Claude Code", glyph: "terminal", where: "anthropic", statusId: "claude_code", usageId: "claude_code" },
  { id: "codex", name: "Codex", glyph: "code", where: "openai", statusId: "codex", usageId: "codex" },
  { id: "claude-api", name: "Claude API", glyph: "key", where: "anthropic", statusId: "claude_api", usageId: "claude_api" },
];
