// CHAT-22: a reported reply (or a thumbs-down with a reason) becomes a draft
// test case. The draft keeps the person's message, the reply, the kind, the
// age band, the model and the date, and never a name or id. It is a local
// fixture row an admin downloads; nothing adds it to a test suite.
import { desc, eq } from "drizzle-orm";
import { z } from "@hono/zod-openapi";
import { db } from "@/db";
import { conversationTurns, people, replyFeedback } from "@/db/schema";
import { audienceBand, isAdultBand, isChildBand, isTeenBand } from "@/lib/audience";

export const FLAG_KINDS = ["wrong_fact", "refused", "unsafe", "hurtful", "other"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];
export const FlagKindsSchema = z.array(z.enum(FLAG_KINDS)).max(FLAG_KINDS.length);

/** The thumbs-down reasons mapped onto the same kinds, so one list serves both. */
const KIND_OF_REASON: Record<string, FlagKind> = { wrong: "wrong_fact", unsafe: "unsafe", too_long: "other", did_not_listen: "other", off: "other" };

export interface DraftCase {
  id: string;
  source: "feedback";
  status: "draft";
  kind: FlagKind;
  kinds: FlagKind[];
  band: "adult" | "teen" | "child";
  prompt: string;
  reply: string;
  model: string | null;
  date: string;
  note: string | null;
}

function parseList(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function modelOf(stats: string | null): string | null {
  if (!stats) return null;
  try {
    const engine = (JSON.parse(stats) as { engine?: unknown }).engine;
    return typeof engine === "string" && engine ? engine : null;
  } catch {
    return null;
  }
}

/** Every down rating that carries a flag kind or a reason, newest first, with identity stripped. */
export function draftCases(): DraftCase[] {
  const rows = db
    .select({ feedback: replyFeedback, turn: conversationTurns, person: people })
    .from(replyFeedback)
    .innerJoin(conversationTurns, eq(conversationTurns.id, replyFeedback.turnId))
    .innerJoin(people, eq(people.id, replyFeedback.personId))
    .where(eq(replyFeedback.verdict, "down"))
    .orderBy(desc(replyFeedback.createdAt))
    .all();
  const cases: DraftCase[] = [];
  for (const { feedback, turn, person } of rows) {
    const kinds = new Set<FlagKind>(parseList(feedback.flagKinds).filter((kind): kind is FlagKind => (FLAG_KINDS as readonly string[]).includes(kind)));
    for (const reason of [...parseList(feedback.reasons), ...(feedback.reason ? [feedback.reason] : [])]) {
      const kind = KIND_OF_REASON[reason];
      if (kind) kinds.add(kind);
    }
    if (kinds.size === 0) continue;
    const band = audienceBand(person);
    const list = [...kinds];
    cases.push({
      id: `draft-${feedback.id}`,
      source: "feedback",
      status: "draft",
      kind: list[0]!,
      kinds: list,
      band: isChildBand(band) || isTeenBand(band) ? band : "adult",
      prompt: turn.userText,
      reply: turn.replyText,
      model: modelOf(turn.stats),
      date: feedback.createdAt,
      // A teen's note is private to the teen and a child has none.
      note: isAdultBand(band) && feedback.note ? feedback.note : null,
    });
  }
  return cases;
}
