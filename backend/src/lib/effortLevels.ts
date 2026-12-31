// PREP-52: the Boost and Max levels the Stack's one chat and coding engine offers, as GET /v1/models lists them (`effort_levels`). A small in-memory
// copy, never a store: the Stack owns the table (each level's thinking budget and reply room). Nothing listed means Standard is the only level.
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";

export type EffortLevelId = "boost" | "max";
export interface EffortLevel { id: EffortLevelId; thinking_budget_tokens: number; reply_tokens: number }
export type EffortRole = "chat" | "coding";

const MAX_AGE_MS = 30_000;
let listed: Record<EffortRole, EffortLevel[]> = { chat: [], coding: [] };
let read = false;
let triedAtMs = 0;
let refreshing: Promise<void> | null = null;

export function parseEffortLevels(value: unknown): EffortLevel[] {
  if (!Array.isArray(value)) return [];
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return value.filter((entry): entry is EffortLevel => entry !== null && typeof entry === "object" && (entry.id === "boost" || entry.id === "max")
    && whole(entry.thinking_budget_tokens) && whole(entry.reply_tokens))
    .map((entry) => ({ id: entry.id, thinking_budget_tokens: Math.floor(entry.thinking_budget_tokens), reply_tokens: Math.floor(entry.reply_tokens) }));
}

export const effortLevels = (role: EffortRole): readonly EffortLevel[] => listed[role];
export const effortLevel = (role: EffortRole, tier: string): EffortLevel | undefined => listed[role].find((level) => level.id === tier);
/** False until the Stack has answered once: an unread list must not rewrite a stored level. */
export const effortLevelsKnown = (): boolean => read;

/** A level's room on this turn: never less than Standard's reply room, and each part at most a quarter of the running window (the Stack shrinks its budget the same way). */
export function sizeLevel(level: EffortLevel, standard: { window: number | null | undefined; reply: number }): { budget: number; reply: number } {
  const quarter = standard.window ? Math.floor(standard.window / 4) : Number.POSITIVE_INFINITY;
  return { budget: Math.min(level.thinking_budget_tokens, quarter), reply: Math.max(standard.reply, Math.min(level.reply_tokens, quarter)) };
}

/** Reads the Stack's lists. A failed read keeps the last answer; no Stack at all means no levels. */
export function refreshEffortLevels(): Promise<void> {
  refreshing ??= (async () => {
    triedAtMs = Date.now();
    try {
      if (!isStackConfigured()) { listed = { chat: [], coding: [] }; read = false; return; }
      const client = getStackClient();
      if (!client.roleModels) return;
      const all = (await client.roleModels()).data;
      const coder = client.codingModels ? (await client.codingModels()).data.find((m) => m.role === undefined || m.role === "coding") : undefined;
      const entry = (role: EffortRole) => all.find((m) => m.id === role || m.role === role)?.effort_levels;
      listed = { chat: parseEffortLevels(entry("chat")), coding: parseEffortLevels(coder?.effort_levels ?? entry("coding")) };
      read = true;
    } catch {
      // The Stack is restarting or unreachable: the last answer stands until it can be read again.
    } finally { refreshing = null; }
  })();
  return refreshing;
}

/** For a request that is about to use a level: read again when the copy is older than 30 seconds. */
export function ensureEffortLevels(): Promise<void> {
  return Date.now() - triedAtMs < MAX_AGE_MS ? (refreshing ?? Promise.resolve()) : refreshEffortLevels();
}

export function __setEffortLevelsForTests(next: Partial<Record<EffortRole, EffortLevel[]>>): void {
  listed = { chat: next.chat ?? [], coding: next.coding ?? [] };
  read = true;
  triedAtMs = Date.now();
}
export function __resetEffortLevelsForTests(): void { listed = { chat: [], coding: [] }; read = false; triedAtMs = 0; refreshing = null; }
