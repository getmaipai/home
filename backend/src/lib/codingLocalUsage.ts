// R6: what the local coder's usage shows: turns run, seconds the agent actually ran, tokens and context. It runs on this home's own model, so there is
// no cost, price, quota or percent-of-plan anywhere in this shape (a field that would say 0 dollars or 0% used is left out, not zeroed).
// The store is the transcript: each finished local turn leaves one `usage` part (tokens plus `seconds`), and the session row keeps the token totals.
import { z } from "@hono/zod-openapi";
import { and, eq, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { codingWindow } from "@/lib/codingContext";
import { localContextUsed } from "@/lib/codingLocalContext";
import { appendCodingMessage, listCodingMessages } from "@/lib/codingTranscript";
import { getSessionRow } from "@/lib/codingSessions";

export interface LocalUsageTotals { turns: number; working_seconds: number; input_tokens: number; output_tokens: number }
export interface LocalUsage extends LocalUsageTotals { context_used_tokens: number | null; context_window_tokens: number | null }
export interface LocalUsageSummary extends LocalUsageTotals { sessions: Array<{ session_id: string } & LocalUsageTotals> }

export const isLocalWorker = (worker: string | null | undefined): boolean => worker == null || worker === "local";
const empty = (): LocalUsageTotals => ({ turns: 0, working_seconds: 0, input_tokens: 0, output_tokens: 0 });
const secondsSince = (startedAt: number | null): number => (startedAt === null ? 0 : Math.max(0, Date.now() - startedAt) / 1000);

/** One line per finished turn. A local turn always leaves one (with its seconds, even when it reported no tokens); another worker keeps the old rule (only when it reported tokens). */
export function recordTurnUsage(personId: string, sessionId: string, usage: { input_tokens: number; output_tokens: number } | undefined, startedAt: number | null): void {
  const row = getSessionRow(personId, sessionId);
  if (!row) return;
  const input = usage?.input_tokens ?? 0; const output = usage?.output_tokens ?? 0;
  if (!isLocalWorker(row.worker)) { if (input > 0 || output > 0) appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "usage", input, output }] }); return; }
  if (startedAt === null) return; // the agent never started: nothing ran
  appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "usage", input, output, seconds: Math.round(secondsSince(startedAt) * 1000) / 1000 }] });
}

function totalsOf(personId: string, sessionId: string, range: { from?: string; to?: string } = {}): LocalUsageTotals {
  const t = empty();
  for (const m of listCodingMessages(personId, sessionId)) {
    if ((range.from && m.created_at < range.from) || (range.to && m.created_at > range.to)) continue;
    for (const p of m.parts) if (p.type === "usage") { t.turns += 1; t.working_seconds += p.seconds ?? 0; t.input_tokens += p.input; t.output_tokens += p.output; }
  }
  t.working_seconds = Math.round(t.working_seconds * 1000) / 1000;
  return t;
}

/** The session view's numbers; null for a session that another worker runs. */
export async function localUsageOf(personId: string, sessionId: string): Promise<LocalUsage | null> {
  const row = getSessionRow(personId, sessionId);
  if (!row || !isLocalWorker(row.worker)) return null;
  const t = totalsOf(personId, sessionId);
  const used = localContextUsed(sessionId);
  return { ...t, context_used_tokens: used ?? (t.turns ? latestContext(personId, sessionId) : null), context_window_tokens: await codingWindow() };
}
const latestContext = (personId: string, sessionId: string): number | null => {
  let last: number | null = null;
  for (const m of listCodingMessages(personId, sessionId)) for (const p of m.parts) if (p.type === "usage" && p.input + p.output > 0) last = p.input + p.output;
  return last;
};

/** The person's local sessions added up, for `GET /api/code/usage`; no cost or quota field. */
export function localUsageSummary(personId: string, range: { from?: string; to?: string }): LocalUsageSummary {
  const ids = db.select({ id: codingSessions.id }).from(codingSessions).where(and(eq(codingSessions.personId, personId), or(isNull(codingSessions.worker), eq(codingSessions.worker, "local")))).all();
  const sessions = ids.map(({ id }) => ({ session_id: id, ...totalsOf(personId, id, range) })).filter((s) => s.turns > 0);
  const total = sessions.reduce((a, s) => ({ turns: a.turns + s.turns, working_seconds: a.working_seconds + s.working_seconds, input_tokens: a.input_tokens + s.input_tokens, output_tokens: a.output_tokens + s.output_tokens }), empty());
  return { ...total, working_seconds: Math.round(total.working_seconds * 1000) / 1000, sessions };
}

const Totals = z.object({ turns: z.number(), working_seconds: z.number(), input_tokens: z.number(), output_tokens: z.number() });
export const LocalUsageSchema = Totals.extend({ context_used_tokens: z.number().nullable(), context_window_tokens: z.number().nullable() });
export const LocalUsageSummarySchema = Totals.extend({ sessions: z.array(Totals.extend({ session_id: z.string() })) });
