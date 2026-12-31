// The one definition of a worker's usage meters. The sidebar's usage block and the worker picker both render from workerUsage(), so a limit
// reads the same in both places. The numbers come only from what the hub reports (each outside worker's options route carries its limit
// windows); there is no fixture here. A worker that reports no limit window, is not ready, or is the local coder (no quota, no cost) has
// windows null and state "unavailable": no meter.
import { i18n } from "@lingui/core";
import type { WorkerOptions } from "@/apps/code/codeApi";
import { formatDate, formatTime } from "@/lib/format";

export type AgentId = "local" | "claude-code" | "codex" | "claude-api";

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
  /** The program is set up and answering. */
  ready: boolean;
  /** Every window the worker reports; null when it reports none (hide the meter). */
  windows: readonly UsageWindow[] | null;
  /** The worst window's state. */
  state: WorkerUsageState;
  /** Reported windows that are neither the 5 hour nor the weekly one, listed under the program's own label. */
  other?: readonly { label: string; usedPct: number; resets: string }[];
  /** Present when any window is full: the worker cannot answer until `until` (null: the program did not say when). */
  out?: { until: string | null };
}

/** `resets` is empty when the hub does not say when the window refills. */
export interface UsageSource { id: AgentId; name: string; ready: boolean; exhausted?: boolean; limits: readonly { label: string; percent: number; resets?: string; resetsAt?: string | null }[] }

const NEAR_AT = 80;
export const limitState = (usedPct: number): Exclude<WorkerUsageState, "unavailable"> => (usedPct >= 100 ? "capped" : usedPct >= NEAR_AT ? "near" : "ok");
const RANK: Record<WorkerUsageState, number> = { unavailable: 0, ok: 1, near: 2, capped: 3 };

/** A label that names neither window is not a meter: null, never guessed as weekly. */
const windowName = (label: string): LimitWindowName | null => (/\b(5|five)[-_ ]?h(ou)?r/i.test(label) ? "5 hour" : /week|7[-_ ]?day|seven/i.test(label) ? "weekly" : null);

/** "3:40 PM" today, "Tue, 3:40 PM" within a week, a date after that. */
export function resetWhen(iso: string): string {
  const at = new Date(iso);
  if (at.toDateString() === new Date().toDateString()) return formatTime(at);
  return at.getTime() - Date.now() < 6 * 86_400_000 ? formatTime(at, { weekday: "short" }) : formatDate(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
const passed = (iso: string | null | undefined): boolean => Boolean(iso) && Date.parse(iso!) <= Date.now();
const resetsWords = (limit: UsageSource["limits"][number]): string => {
  const when = limit.resetsAt && !passed(limit.resetsAt) ? resetWhen(limit.resetsAt) : limit.resets;
  return when ? i18n._({ id: "Resets {when}", message: "Resets {when}", values: { when } }) : "";
};

/** Out when a window is full (and has not reset since), or the program says so and no window shows why. Never guessed from a near figure. */
function outOf(source: UsageSource): WorkerUsage["out"] {
  const full = source.limits.filter((l) => l.percent >= 100);
  const still = full.filter((l) => !passed(l.resetsAt));
  if (still.length === 0) return source.exhausted && full.length === 0 ? { until: null } : undefined;
  return { until: still.every((l) => l.resetsAt) ? still.map((l) => l.resetsAt!).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)! : null };
}

/** The words a provider's row carries while it is out. */
export const outWords = (out: NonNullable<WorkerUsage["out"]>): string =>
  out.until ? i18n._({ id: "Out until {when}", message: "Out until {when}", values: { when: resetWhen(out.until) } }) : i18n._({ id: "Out of usage", message: "Out of usage" });

/** One entry per window, the 5 hour and weekly ones always, so one the program did not report is said, not left out. used null: not reported. */
export type WindowMeter = { id: string; label: string } & ({ used: null } | { used: number; resets: string; state: UsageWindow["state"] });
export function windowMeters(worker: WorkerUsage): WindowMeter[] {
  const names: { window: LimitWindowName; label: string }[] = [
    { window: "5 hour", label: i18n._({ id: "5 hour limit", message: "5 hour limit" }) },
    { window: "weekly", label: i18n._({ id: "Weekly limit", message: "Weekly limit" }) },
  ];
  return [
    ...names.flatMap(({ window, label }): WindowMeter[] => {
      const found = (worker.windows ?? []).filter((w) => w.window === window);
      if (found.length === 0) return [{ id: window, label, used: null }];
      return found.map((w, index) => ({ id: `${window}-${index}`, label, used: w.usedPct, resets: w.resets, state: w.state }));
    }),
    ...(worker.other ?? []).map((w, index) => ({ id: `other-${index}`, label: w.label, used: w.usedPct, resets: w.resets, state: limitState(w.usedPct) })),
  ];
}

/** The same windows as text, for the picker's notes under a provider. */
export function windowLines(worker: WorkerUsage): { id: string; label: string; value: string }[] {
  return windowMeters(worker).map((m) => ({ id: m.id, label: m.label, value: m.used === null
    ? i18n._({ id: "Not reported", message: "Not reported" })
    : [i18n._({ id: "{percent}% used.", message: "{percent}% used.", values: { percent: m.used } }), m.resets || i18n._({ id: "Reset time not reported", message: "Reset time not reported" })].join(" ") }));
}

function toWindow(limit: UsageSource["limits"][number]): UsageWindow | null {
  const usedPct = Math.round(limit.percent);
  const window = windowName(limit.label);
  if (!window) return null;
  return {
    window, usedPct, state: limitState(usedPct),
    words: i18n._({ id: "{percent}% of the {window} limit used", message: "{percent}% of the {window} limit used", values: { percent: usedPct, window: window === "5 hour" ? i18n._({ id: "5 hour", message: "5 hour" }) : i18n._({ id: "weekly", message: "weekly" }) } }),
    resets: resetsWords(limit),
  };
}

export function buildWorkerUsage(sources: readonly UsageSource[]): WorkerUsage[] {
  return sources.map((source) => {
    const known = source.ready ? source.limits.map(toWindow).filter((w): w is UsageWindow => w !== null) : [];
    const windows = known.length > 0 ? known : null;
    const state = windows ? windows.reduce<WorkerUsageState>((worst, w) => (RANK[w.state] > RANK[worst] ? w.state : worst), "ok") : "unavailable";
    const other = source.ready ? source.limits.filter((l) => !windowName(l.label)).map((l) => ({ label: l.label, usedPct: Math.round(l.percent), resets: resetsWords(l) })) : [];
    const out = source.ready ? outOf(source) : undefined;
    return { id: source.id, label: source.name, ready: source.ready, windows, state, ...(other.length ? { other } : {}), ...(out ? { out } : {}) };
  });
}

/** What the hub reported, per outside worker (the same options the picker already loads). Absent or null means it reported nothing. */
export type LiveUsage = Partial<Record<"claude-code" | "codex", Pick<WorkerOptions, "state" | "limits"> | undefined>>;
const NAMES: readonly { id: "claude-code" | "codex"; name: string }[] = [{ id: "claude-code", name: "Claude Code" }, { id: "codex", name: "Codex" }];

/** Per-worker usage for a person. Coding off, or nothing reported: no meter anywhere. The local coder never has one. */
export function workerUsage(codingOn: boolean, live: LiveUsage = {}): WorkerUsage[] {
  if (!codingOn) return [];
  return buildWorkerUsage(NAMES.map(({ id, name }) => {
    const reported = live[id];
    return { id, name, ready: reported?.state === "ready", exhausted: reported?.limits?.exhausted === true,
      limits: (reported?.limits?.windows ?? []).map((w) => ({ label: windowName(w.window) ? w.window : w.label, percent: w.used_percent, resetsAt: w.resets_at ?? null })) };
  }));
}
