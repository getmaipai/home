// The goal review shows a person what they wrote in their own Notes, Journal and Log since the last review, as a plain list (HOME-08 rows).
// Display only: nothing here reads a model, and the text is never put in a prompt. Adults only (a teen, child or guest gets 403). The
// person's own rows only: the lists are found through the person's own personal trackers, never by an id or name from the request.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { trackerRows } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { listGoalReviews } from "@/lib/goalStore";
import { compareHlc } from "@/lib/hlc";
import type { Result } from "@/lib/result";
import { getTracker, listTrackers, type TrackerColumn } from "@/lib/trackerStore";

export const REVIEW_NOTES_MAX = 50;
export const REVIEW_NOTES_DEFAULT_DAYS = 14;
const KINDS: Record<string, "note" | "journal" | "log"> = { Notes: "note", Journal: "journal", Log: "log" };
const NOT_FOR_YOU = "Your notes in the review are for adults.";

export interface ReviewNoteLine { id: string; kind: "note" | "journal" | "log"; date: string; text: string }
export interface ReviewNotes { since: string; notes: ReviewNoteLine[] }
type Actor = { id: string; role: string };

const pick = (columns: TrackerColumn[], name: string, kind: TrackerColumn["kind"]): string | undefined => (columns.find((c) => c.name === name && c.kind === kind) ?? columns.find((c) => c.kind === kind))?.id;

export function listReviewNotes(actor: Actor, goalId: string, now: Date = new Date()): Result<ReviewNotes, 403 | 404> {
  if (!isAdultRole(actor.role)) return { ok: false, status: 403, error: NOT_FOR_YOU };
  const reviews = listGoalReviews(actor, goalId);
  if (!reviews.ok) return { ok: false, status: reviews.status === 403 ? 403 : 404, error: reviews.error };
  const since = reviews.value[0]?.created_at ?? new Date(now.getTime() - REVIEW_NOTES_DEFAULT_DAYS * 86_400_000).toISOString();
  const lines: (ReviewNoteLine & { at: string; hlc: string })[] = [];
  for (const tracker of listTrackers(actor)) {
    const kind = KINDS[tracker.title];
    if (!kind || tracker.scope !== "person" || tracker.owner_person_id !== actor.id) continue;
    const detail = getTracker(actor, tracker.id);
    if (!detail.ok) continue;
    const entry = pick(tracker.columns, "Entry", "text");
    const day = pick(tracker.columns, "Date", "date");
    if (!entry) continue;
    // Two rows can share a created_at millisecond and their ids are random; the clock stamp keeps the order they were written in.
    const clocks = new Map(db.select({ id: trackerRows.id, hlc: trackerRows.hlc }).from(trackerRows).where(eq(trackerRows.trackerId, tracker.id)).all().map((r) => [r.id, r.hlc]));
    for (const row of detail.value.rows) {
      const text = row.cells[entry];
      if (typeof text !== "string" || !text || row.created_at < since) continue;
      const date = day && typeof row.cells[day] === "string" ? (row.cells[day] as string) : row.created_at.slice(0, 10);
      lines.push({ id: row.id, kind, date, text, at: row.created_at, hlc: clocks.get(row.id)! });
    }
  }
  lines.sort((a, b) => b.at.localeCompare(a.at) || compareHlc(b.hlc, a.hlc));
  return { ok: true, value: { since, notes: lines.slice(0, REVIEW_NOTES_MAX).map(({ at: _at, hlc: _hlc, ...line }) => line) } };
}
