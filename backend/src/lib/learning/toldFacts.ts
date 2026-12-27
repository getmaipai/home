// Phase 4: what a person can see and do about what Home learned about them (design "See, correct, delete"). A person sees their own facts
// and guesses and nobody else's: not an admin and not a parent, who get a count and may delete. Saying a fact aloud never counts as evidence.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { isOwnerOrAdmin } from "@/lib/access";
import { encryptSecret } from "@/lib/secrets";
import { endEncounter } from "./fastLoop";
import { isMarker } from "./markers";
import { retractCascade } from "./retraction";
import { tombstone } from "./rowStore";
import { learnedRows, recordEvidence } from "./evidenceWriter";
import { blockUntil, settle } from "./promotion";
import type { BeliefStatus, Evidence } from "./types";
import type { PersonRow } from "@/types";

type Viewer = Pick<PersonRow, "id" | "role">;
type Result<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404; error: string };

export interface FactView { id: string; text: string; status: BeliefStatus | null; origin: string | null; evidence_count: number; groups: number; first_at: string | null; last_at: string | null; source: string; guess: boolean }

/** How the fact is sourced, in the words the robot says it ("You told me", "I have seen it three times", "I looked it up"). */
export function sourcePhrase(origin: string | null, evidence: Evidence[]): string {
  if (origin === "told_self") return "You told me";
  if (origin === "told_adult") return "A grown-up in your house told me";
  if (origin === "looked_up") return "I looked it up";
  const days = new Set(evidence.map((e) => e.observed_at.slice(0, 10))).size;
  return days <= 1 ? "I have seen it once" : `I have seen it on ${days} days`;
}

function view(r: ReturnType<typeof learnedRows>[number]): FactView {
  const shown = r.evidence.filter((e) => !isMarker(e));
  const dates = shown.map((e) => e.observed_at).sort();
  return {
    id: r.row.id, text: r.text, status: r.row.beliefStatus as BeliefStatus | null, origin: r.row.origin, evidence_count: shown.length,
    groups: new Set(shown.map((e) => `${e.observed_at.slice(0, 10)}|${e.encounter_id ?? ""}|${e.modality ?? e.kind}`)).size,
    first_at: dates[0] ?? null, last_at: dates.at(-1) ?? null, source: sourcePhrase(r.row.origin, shown), guess: r.row.beliefStatus === "seen_once" || r.row.beliefStatus === "candidate",
  };
}

/** The People page for one person. Their own facts in full; anybody else, an admin or a parent too, a count only. */
export function listFacts(viewer: Viewer, personId: string): { facts: FactView[]; guesses: FactView[]; count: number; own: boolean } {
  const rows = learnedRows(personId).filter((r) => r.row.beliefStatus !== "contradicted" && !r.row.deletedAt);
  if (viewer.id !== personId) return { facts: [], guesses: [], count: rows.length, own: false };
  const all = rows.map(view);
  return { facts: all.filter((f) => !f.guess), guesses: all.filter((f) => f.guess), count: all.length, own: true };
}

/** "What do you know about me?" Ordinary facts only, read with their source; guesses are offered apart. With anyone else present: a count and an offer. */
export function whatDoYouKnow(person: Viewer, opts: { alone: boolean }): { say: string } {
  const own = listFacts(person, person.id);
  if (!opts.alone) return { say: own.count ? `I know ${own.count} things about you. Ask me again when it is just us and I will tell you.` : "I do not know anything about you yet." };
  const lines = own.facts.map((f) => `${f.source}: ${f.text}`);
  const guessLine = own.guesses.length ? ` I also have ${own.guesses.length === 1 ? "one guess" : `${own.guesses.length} guesses`}. Want to hear ${own.guesses.length === 1 ? "it" : "them"}?` : "";
  return { say: (lines.join(" ") || "I do not know anything for sure yet.") + guessLine };
}

function own(viewer: Viewer, id: string): Result<ReturnType<typeof learnedRows>[number]> {
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!row || !row.factType || row.deletedAt || !row.person) return { ok: false, status: 404, error: "No such fact. It may already be forgotten." };
  // Nobody reads or changes another person's item; a parent or admin can delete, never read or edit (see forgetFact).
  if (row.person !== viewer.id) return { ok: false, status: 404, error: "No such fact. It may already be forgotten." };
  return { ok: true, value: learnedRows(row.person).find((r) => r.row.id === id)! };
}

/** Right: the person adds their own word to the fact. It confirms at once, except where the type's rule says otherwise. */
export function markRight(viewer: Viewer, id: string, now: string): Result<FactView> {
  const f = own(viewer, id);
  if (!f.ok) return f;
  const r = recordEvidence({ personId: viewer.id, factType: f.value.row.factType as never, value: f.value.text, now, evidence: { source_id: `right-${id}-${now}`, source_person_id: viewer.id, kind: "corroboration", modality: "dashboard", told: "self" } });
  if (!r.written) return { ok: false, status: 400, error: r.reason ?? "That could not be saved. Try again." };
  return { ok: true, value: view(learnedRows(viewer.id).find((x) => x.row.id === r.recordId)!) };
}

/** Wrong ("that is wrong"): the fact is contradicted and observation cannot relearn it for 180 days. Only the person saying the opposite can. */
export function markWrong(viewer: Viewer, id: string, now: string): Result<{ blocked_until: string }> {
  const f = own(viewer, id);
  if (!f.ok) return f;
  const until = blockUntil(now);
  // Keep the claim, sealed, so the block has something to match; drop the evidence it rested on and every fact derived from it.
  db.update(memoryRecords).set({ text: "enc1:" + encryptSecret(f.value.text), beliefStatus: "contradicted", status: "archived", blockedUntil: until, factConfidence: 0, confidenceEvidence: "[]", validTo: now, lastUsedAt: now, hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
  retractDerived(viewer.id, id, now);
  return { ok: true, value: { blocked_until: until } };
}

/** Edit: the person's new words are saved as told by them; the old claim counts as wrong, so watching does not bring it back. */
export function editFact(viewer: Viewer, id: string, text: string, now: string): Result<FactView> {
  const f = own(viewer, id);
  if (!f.ok) return f;
  const value = text.trim();
  if (!value) return { ok: false, status: 400, error: "Type what is true, then save." };
  const r = recordEvidence({ personId: viewer.id, factType: f.value.row.factType as never, value, now, evidence: { source_id: `edit-${id}-${now}`, source_person_id: viewer.id, kind: "initial_assertion", modality: "dashboard", told: "self" } });
  if (!r.written) return { ok: false, status: 400, error: "That could not be saved. Check that learning is on in Settings, then try again." };
  // New words are a new record; the old one is retired. A change of case or punctuation lands on the same record.
  if (r.recordId !== id) markWrong(viewer, id, now);
  return { ok: true, value: view(learnedRows(viewer.id).find((x) => x.row.id === r.recordId)!) };
}

/** A fact listing a retracted one in `derived_from` is recomputed without it; with nothing left it is forgotten (see retraction.ts). */
const retractDerived = (personId: string, parentId: string, now: string): number => retractCascade(personId, parentId, now);

/**
 * Standing over time, run by the daily memory maintenance job: an unconfirmed guess seen once is deleted after 30 days, an unconfirmed
 * candidate after 90, a confirmed fact whose confidence fell goes back to candidate, and a faded one expires. Runs whether or not
 * learning is on, because deleting stored guesses is never the risky direction.
 */
export function sweepLearning(now: string): { deleted: number; changed: number } {
  let deleted = 0, changed = 0;
  const personIds = new Set(db.select().from(memoryRecords).where(isNull(memoryRecords.deletedAt)).all().filter((r) => r.factType && r.person).map((r) => r.person!));
  for (const personId of personIds) {
    let rows: ReturnType<typeof learnedRows>;
    try { rows = learnedRows(personId); } catch { continue; } // one unreadable row must not stop the daily maintenance
    for (const found of rows) {
      const row = found.row;
      try {
        if (found.evidence.length === 0) continue;
        const last = found.evidence.map((e) => e.observed_at).sort().at(-1)!;
        const out = settle({ fact_type: row.factType as never, belief_status: row.beliefStatus as BeliefStatus | null, blocked_until: row.blockedUntil, evidence: found.evidence }, now, last);
        if (out.delete) { tombstone(row.id, now); retractDerived(personId, row.id, now); deleted++; }
        // Only steps down: a promotion needs the writer (it unseals a guess), never this sweep.
        else if (out.status !== row.beliefStatus && (row.beliefStatus === "confirmed" || row.beliefStatus === "candidate") && (out.status === "candidate" || out.status === "expired")) { db.update(memoryRecords).set({ beliefStatus: out.status, hlc: nextHlc() }).where(eq(memoryRecords.id, row.id)).run(); changed++; }
      } catch { /* this row stays as it is */ }
    }
  }
  return { deleted, changed };
}

/** Forget one fact: gone with its evidence. The person themself, or an owner or admin acting for them (delete only; nobody else reads it). */
export function forgetFact(viewer: Viewer, id: string, now: string): Result<{ id: string }> {
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!row || !row.factType || row.deletedAt || !row.person) return { ok: false, status: 404, error: "No such fact. It may already be forgotten." };
  const mayDelete = viewer.id === row.person || isOwnerOrAdmin(viewer as PersonRow);
  if (!mayDelete) return { ok: false, status: 404, error: "No such fact. It may already be forgotten." };
  tombstone(id, now);
  retractDerived(row.person, id, now);
  return { ok: true, value: { id } };
}

/** "Forget me": every learned fact, its evidence and the working beliefs of this person. Tombstones, so a restore does not bring them back. */
export function forgetMe(personId: string, now: string): { forgotten: number } {
  const rows = db.select().from(memoryRecords).where(and(eq(memoryRecords.person, personId), isNull(memoryRecords.deletedAt))).all().filter((r) => r.factType);
  for (const r of rows) tombstone(r.id, now);
  endEncounter(personId);
  return { forgotten: rows.length };
}

/** The robot said a fact aloud. Use is not evidence: only `uses` and the time move, never the evidence list or the confidence. */
export function markSaid(id: string, now: string): void {
  const row = db.select({ uses: memoryRecords.uses }).from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (row) db.update(memoryRecords).set({ uses: row.uses + 1, lastUsedAt: now }).where(eq(memoryRecords.id, id)).run();
}

/** Not this person: the evidence from the named encounters belongs to somebody else. It moves, and both people's facts are recomputed. */
export function notThisPerson(viewer: Viewer, id: string, encounterIds: string[], toPersonId: string, now: string): Result<{ moved: number }> {
  const f = own(viewer, id);
  if (!f.ok) return f;
  const target = db.select().from(people).where(and(eq(people.id, toPersonId), isNull(people.deletedAt))).get();
  if (!target) return { ok: false, status: 404, error: "That person is not here. Pick someone from the list." };
  const moving = f.value.evidence.filter((e) => e.encounter_id && encounterIds.includes(e.encounter_id));
  const staying = f.value.evidence.filter((e) => !moving.includes(e));
  for (const e of moving) recordEvidence({ personId: toPersonId, factType: f.value.row.factType as never, value: f.value.text, now: e.observed_at, evidence: { ...e, source_person_id: toPersonId, identity_level: "tentative" } });
  if (!staying.length) tombstone(id, now);
  else recordEvidenceReplace(id, f.value.row.factType as never, f.value.text, staying, now);
  return { ok: true, value: { moved: moving.length } };
}

import { evaluate, originOf } from "./promotion";
import { factConfidence } from "./confidence";
function recordEvidenceReplace(id: string, factType: Parameters<typeof factConfidence>[0], text: string, evidence: Evidence[], now: string): void {
  const v = evaluate({ fact_type: factType, belief_status: null, blocked_until: null, evidence }, now);
  const sealed = v.status === "seen_once";
  db.update(memoryRecords).set({ text: sealed ? "enc1:" + encryptSecret(text) : text, status: sealed ? "archived" : "active", beliefStatus: v.status, factConfidence: factConfidence(factType, evidence, { now }), origin: originOf(evidence), confidenceEvidence: sealed ? JSON.stringify([{ enc: encryptSecret(JSON.stringify(evidence)) }]) : JSON.stringify(evidence), hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
}
