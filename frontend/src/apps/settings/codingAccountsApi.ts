// G16: the person's own Code accounts, usage and limits (backend/src/routes/codingAccounts.ts). Thin: every rule lives on the hub, and no
// answer carries a key or a login token.
import { request } from "@/lib/api";

const base = "/api/code/accounts";

export type AgentState = "ready" | "not_set_up" | "not_installed" | "not_checked";
export interface AccountStatus { allowed: boolean; agents: { id: "claude_code" | "codex" | "claude_api" | "openai_api"; kind: "login" | "api_key"; state: AgentState; hint?: string; turned_off?: boolean }[] }
export interface UsageSum { input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number | null }
export interface UsageSummary { totals: UsageSum; agents: (UsageSum & { agent: string })[] }
interface LimitWindow { used_percent: number; resets_at: string | null }
export interface AccountLimits {
  claude_code: { five_hour: LimitWindow | null; seven_day: LimitWindow | null } | null;
  codex: { windows: (LimitWindow & { window_minutes: number | null })[] } | null;
}

/** A sign-in the program on the hub is running for this person. Only the link and the one-time display code ever reach the screen; a pasted code goes one way, to the hub. */
export interface ConnectView {
  state: "idle" | "starting" | "waiting" | "signed_in" | "failed" | "timed_out" | "cancelled" | "terminal_required";
  url: string | null; code: string | null; expires_at: string | null; message: string | null; command: string | null;
}

export type SignInAgent = "codex" | "claude_code";

export const codingAccountsApi = {
  connectState: (agent: SignInAgent) => request<ConnectView>(`${base}/${agent}/connect`),
  // The hub waits up to 15 s for the program to print its link.
  connect: (agent: SignInAgent) => request<ConnectView>(`${base}/${agent}/connect`, { method: "POST", timeoutMs: 30_000 }),
  /** The code the provider showed, handed to the person's own running program. The hub does not keep it. */
  submitCode: (code: string) => request<ConnectView>(`${base}/claude_code/connect/code`, { method: "POST", body: JSON.stringify({ code }), timeoutMs: 30_000 }),
  cancelConnect: (agent: SignInAgent) => request<ConnectView>(`${base}/${agent}/connect/cancel`, { method: "POST" }),
  disconnect: (agent: SignInAgent) => request<unknown>(`${base}/${agent}/connect`, { method: "DELETE" }),
  status: () => request<AccountStatus>(base),
  /** The key goes one way, to the hub, which stores it encrypted and shows back only a hint. */
  saveKey: (provider: "anthropic", key: string) => request<AccountStatus>(`${base}/${provider}/key`, { method: "PUT", body: JSON.stringify({ key }) }),
  removeKey: (provider: "anthropic") => request<AccountStatus>(`${base}/${provider}/key`, { method: "DELETE" }),
  usage: (from: Date, to: Date) => request<UsageSummary>(`${base}/usage?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  limits: () => request<AccountLimits>(`${base}/limits`),
};
