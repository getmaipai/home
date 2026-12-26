// Phase 1 of the chat and code revamp is screens only: these rows stand in for the hub's record of each person's coding agents and what they
// used. Nothing here is a credential. A real sign-in stays in the agent's own program on the paired computer; Home never reads or stores it.
// The shapes are what the later wiring fills in, so the screens do not change when it lands.

export type AgentId = "local" | "claude-code" | "codex" | "claude-api";
export type AgentStatus = "ready" | "connected" | "setup";

export interface AgentAccount {
  id: AgentId;
  name: string;
  /** A generic glyph from the kit icon set, never a service mark (TRADEMARKS.md). */
  glyph: "cpu" | "terminal" | "code" | "key";
  status: AgentStatus;
  /** Where the work runs, as a plain label. */
  where: "home" | "anthropic" | "openai";
  /** The paired computer whose sign-in this agent uses, when it uses one. */
  computer?: string;
}

export const AGENT_ACCOUNTS: readonly AgentAccount[] = [
  { id: "local", name: "Local coder", glyph: "cpu", status: "ready", where: "home" },
  { id: "claude-code", name: "Claude Code", glyph: "terminal", status: "connected", where: "anthropic", computer: "Indigo Studio" },
  { id: "codex", name: "Codex", glyph: "code", status: "connected", where: "openai", computer: "Indigo Studio" },
  { id: "claude-api", name: "Claude API", glyph: "key", status: "setup", where: "anthropic" },
];

/** A limit an agent reports about itself (a window or a monthly cap). The meter is drawn only when the agent reports one. */
export interface AgentLimit { label: string; percent: number; resets: string }

export interface AgentUsage {
  id: AgentId;
  /** Tokens per day, Monday to Sunday of this week; the days to come are zero. */
  daily: readonly number[];
  lastWeekTokens: number;
  /** What the agent says the week cost, in US dollars; absent when it does not say. */
  costUsd?: number;
  limits: readonly AgentLimit[];
}

export const AGENT_USAGE: readonly AgentUsage[] = [
  { id: "local", daily: [210_000, 340_000, 120_000, 410_000, 160_000, 0, 0], lastWeekTokens: 1_020_000, limits: [] },
  { id: "claude-code", daily: [80_000, 190_000, 140_000, 260_000, 172_000, 0, 0], lastWeekTokens: 752_000, costUsd: 4.1, limits: [
    { label: "5-hour window", percent: 41, resets: "in 2 h 10 min" },
    { label: "7-day window", percent: 23, resets: "on Monday" },
  ] },
  { id: "codex", daily: [0, 60_000, 90_000, 20_000, 141_000, 0, 0], lastWeekTokens: 355_000, limits: [{ label: "Weekly limit", percent: 18, resets: "on Monday" }] },
  { id: "claude-api", daily: [0, 0, 0, 0, 0, 0, 0], lastWeekTokens: 0, limits: [] },
];

export const weekTokens = (usage: AgentUsage): number => usage.daily.reduce((sum, day) => sum + day, 0);
