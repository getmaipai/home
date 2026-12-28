// P2 outside-agent audit trail ("nothing leaves home unannounced"): one row each time a person's message goes to an outside coding agent.
// Who (person), which session, which worker and provider, when, how many bytes and how many attachments. Counts only: never the message,
// a path, a file name or a key (RULES.md 6a, spec coding-outside-send). Each person reads their own rows (routes/codingOutsideAdmin.ts, `codingOutsideOwnRoutes`).
// An admin reads counts that name no person (`outsideSendCounts`). A person-by-person admin log would put a stable person id next to an activity, which 6a
// allows only by an Owner-approved exception; none covers outside agents hosted on the hub, so none is built.
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { codingOutsideSends } from "@/db/schema";
import { mayRetain } from "@/lib/gate/retention";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { CodingOutsideSend } from "@maipai/spec/gen/ts/coding-outside-send.js";

export const PROVIDER_OF: Record<"claude-code" | "codex" | "claude-api", "anthropic" | "openai"> = { "claude-code": "anthropic", "claude-api": "anthropic", codex: "openai" };
export interface OutsideSendInput { personId: string; sessionId: string; worker: string; bytes: number; attachments?: number }

/** Writes the row for one send. Throws when it cannot, so the caller refuses the send: an outside send with no audit row is the thing this trail exists to prevent.
 * Only adults reach an outside agent (checked at create and send), so the retention question is asked as a normal, non-temporary adult record: the one retention function decides. */
export function recordOutsideSend(input: OutsideSendInput): CodingOutsideSend {
  const provider = PROVIDER_OF[input.worker as keyof typeof PROVIDER_OF];
  if (!provider) throw new Error("not_outside_worker");
  if (!mayRetain("tool_audit", { temporary: false, band: "adult" })) throw new Error("audit_not_kept");
  const row = {
    id: `cosend-${randomSuffix(12)}`, personId: input.personId, sessionId: input.sessionId, worker: input.worker, provider,
    bytes: Math.max(0, Math.floor(input.bytes)), attachments: Math.max(0, Math.floor(input.attachments ?? 0)),
    at: new Date().toISOString(), provenance: "Written by Home when the message was handed to the outside agent", hlc: nextHlc(),
  };
  db.insert(codingOutsideSends).values(row).run();
  return toSpec(row);
}

const toSpec = (r: typeof codingOutsideSends.$inferSelect): CodingOutsideSend => CodingOutsideSend.parse({
  id: r.id, person_id: r.personId, session_id: r.sessionId, worker: r.worker, provider: r.provider, bytes: r.bytes, attachments: r.attachments, at: r.at, provenance: r.provenance, hlc: r.hlc,
});

/** Rows newest first, for the person whose rows they are (own view). Never carries content: the table has none. */
export function listOutsideSends(opts: { personId?: string; sessionId?: string; from?: string; to?: string; limit?: number } = {}): CodingOutsideSend[] {
  const limit = Math.min(500, Math.max(1, Math.floor(opts.limit ?? 100)));
  const where = and(
    opts.personId ? eq(codingOutsideSends.personId, opts.personId) : undefined,
    opts.sessionId ? eq(codingOutsideSends.sessionId, opts.sessionId) : undefined,
    opts.from ? gte(codingOutsideSends.at, opts.from) : undefined,
    opts.to ? lte(codingOutsideSends.at, opts.to) : undefined,
  );
  return db.select().from(codingOutsideSends).where(where).orderBy(desc(codingOutsideSends.at), desc(codingOutsideSends.id)).limit(limit).all().map(toSpec);
}

/** What an admin may read: counts per day and provider, naming no person and no session (6a). */
export interface OutsideSendCount { day: string; provider: "anthropic" | "openai"; sends: number; bytes: number; attachments: number }
export function outsideSendCounts(opts: { from?: string; to?: string } = {}): { totals: { sends: number; bytes: number; attachments: number }; days: OutsideSendCount[] } {
  const rows = db.select({ at: codingOutsideSends.at, provider: codingOutsideSends.provider, bytes: codingOutsideSends.bytes, attachments: codingOutsideSends.attachments }).from(codingOutsideSends)
    .where(and(opts.from ? gte(codingOutsideSends.at, opts.from) : undefined, opts.to ? lte(codingOutsideSends.at, opts.to) : undefined)).all();
  const by = new Map<string, OutsideSendCount>(); const totals = { sends: 0, bytes: 0, attachments: 0 };
  for (const r of rows) {
    const day = r.at.slice(0, 10); const key = `${day}|${r.provider}`;
    const entry = by.get(key) ?? { day, provider: r.provider as OutsideSendCount["provider"], sends: 0, bytes: 0, attachments: 0 };
    entry.sends += 1; entry.bytes += r.bytes; entry.attachments += r.attachments; by.set(key, entry);
    totals.sends += 1; totals.bytes += r.bytes; totals.attachments += r.attachments;
  }
  return { totals, days: [...by.values()].sort((a, b) => (a.day === b.day ? a.provider.localeCompare(b.provider) : b.day.localeCompare(a.day))) };
}
