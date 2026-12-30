// G16: the person's own Code accounts, usage and limits (backend/src/routes/codingAccounts.ts). Thin: every rule lives on the hub, and no
// answer carries a key or a login token.
import { request } from "@/lib/api";

const base = "/api/code/accounts";

export type AgentState = "ready" | "not_set_up" | "not_installed" | "not_checked";
export interface AccountStatus { allowed: boolean; agents: { id: "claude_code" | "codex" | "claude_api" | "openai_api"; kind: "login" | "api_key"; state: AgentState; hint?: string }[] }
export interface UsageSum { input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number | null }
export interface UsageSummary { totals: UsageSum; agents: (UsageSum & { agent: string })[] }
interface LimitWindow { used_percent: number; resets_at: string | null }
export interface AccountLimits {
  claude_code: { five_hour: LimitWindow | null; seven_day: LimitWindow | null } | null;
  codex: { windows: (LimitWindow & { window_minutes: number | null })[] } | null;
}

/** A sign-in the program on the hub is running for this person. Only the link and the one-time code ever reach the screen. */
export interface ConnectView {
  state: "idle" | "starting" | "waiting" | "signed_in" | "failed" | "timed_out" | "cancelled" | "terminal_required";
  url: string | null; code: string | null; expires_at: string | null; message: string | null; command: string | null;
}

export const codingAccountsApi = {
  connectState: (agent: "codex") => request<ConnectView>(`${base}/${agent}/connect`),
  // The hub waits up to 15 s for the program to print its link.
  connect: (agent: "codex") => request<ConnectView>(`${base}/${agent}/connect`, { method: "POST", timeoutMs: 30_000 }),
  cancelConnect: (agent: "codex") => request<ConnectView>(`${base}/${agent}/connect/cancel`, { method: "POST" }),
  disconnect: (agent: "codex") => request<unknown>(`${base}/${agent}/connect`, { method: "DELETE" }),
  status: () => request<AccountStatus>(base),
  usage: (from: Date, to: Date) => request<UsageSummary>(`${base}/usage?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  limits: () => request<AccountLimits>(`${base}/limits`),
};
