// The one definition of a worker's usage meters. The sidebar's usage block and the worker picker both render from workerUsage(), so a limit
// reads the same in both places. Phase 1 reads the Accounts fixture; the swap to GET /api/code/accounts/limits changes only workerUsage()
// below (the fixture path stays behind it). A worker with no limits, or no ready account, has windows null and state "unavailable": no meter.
import { i18n } from "@lingui/core";
import { AGENT_ACCOUNTS, AGENT_USAGE, type AgentId } from "@/apps/settings/agentAccountsFixture";

export type WorkerUsageState = "ok" | "near" | "capped" | "unavailable";
export type LimitWindowName = "5 hour" | "weekly";

export interface UsageWindow {
  window: LimitWindowName;
  usedPct: number;
  /** "Resets in 2 h 10 min": when the window refills, in words. */
  resets: string;
  /** "41% of the 5 hour limit used": what the figure measures, for a tooltip or second line. */
  words: string;
  state: Exclude<WorkerUsageState, "unavailable">;
}

export interface WorkerUsage {
  id: AgentId;
  label: string;
  /** Every window the worker reports; null when it reports none (hide the meter). */
  windows: readonly UsageWindow[] | null;
  /** The worst window's state. */
  state: WorkerUsageState;
}

export interface UsageSource { id: AgentId; name: string; ready: boolean; limits: readonly { label: string; percent: number; resets: string }[] }

const NEAR_AT = 80;
export const limitState = (usedPct: number): Exclude<WorkerUsageState, "unavailable"> => (usedPct >= 100 ? "capped" : usedPct >= NEAR_AT ? "near" : "ok");
const RANK: Record<WorkerUsageState, number> = { unavailable: 0, ok: 1, near: 2, capped: 3 };

/** A label that names neither window is not a meter: null, never guessed as weekly. */
const windowName = (label: string): LimitWindowName | null => (/\b(5|five)[- ]?h(ou)?r/i.test(label) ? "5 hour" : /week|7[- ]?day/i.test(label) ? "weekly" : null);

function toWindow(limit: UsageSource["limits"][number]): UsageWindow | null {
  const usedPct = Math.round(limit.percent);
  const window = windowName(limit.label);
  if (!window) return null;
  return {
    window, usedPct, state: limitState(usedPct),
    words: i18n._({ id: "{percent}% of the {window} limit used", message: "{percent}% of the {window} limit used", values: { percent: usedPct, window: window === "5 hour" ? i18n._({ id: "5 hour", message: "5 hour" }) : i18n._({ id: "weekly", message: "weekly" }) } }),
    resets: i18n._({ id: "Resets {when}", message: "Resets {when}", values: { when: limit.resets } }),
  };
}

export function buildWorkerUsage(sources: readonly UsageSource[]): WorkerUsage[] {
  return sources.map((source) => {
    const known = source.ready ? source.limits.map(toWindow).filter((w): w is UsageWindow => w !== null) : [];
    const windows = known.length > 0 ? known : null;
    const state = windows ? windows.reduce<WorkerUsageState>((worst, w) => (RANK[w.state] > RANK[worst] ? w.state : worst), "ok") : "unavailable";
    return { id: source.id, label: source.name, windows, state };
  });
}

/** Per-worker usage for a person. Coding off: nothing, so no meter shows anywhere. */
export function workerUsage(codingOn: boolean): WorkerUsage[] {
  if (!codingOn) return [];
  return buildWorkerUsage(AGENT_ACCOUNTS.map((account) => ({
    id: account.id, name: account.name, ready: account.status !== "setup",
    limits: AGENT_USAGE.find((usage) => usage.id === account.id)?.limits ?? [],
  })));
}
