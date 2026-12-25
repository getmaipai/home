// Reading and writing one learned row, with the same sealing rule as the evidence writer: a `seen_once` guess is encrypted and archived,
// so no recall path can read it. Shared by consolidation and retraction.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret } from "@/lib/secrets";
import { factConfidence } from "./confidence";
import { realEvidence } from "./markers";
import { originOf } from "./promotion";
import type { BeliefStatus, Evidence, FactType } from "./types";

export type LearnedRow = ReturnType<typeof import("./evidenceWriter").learnedRows>[number];

export const lastEvidenceAt = (ev: Evidence[]): string => realEvidence(ev).map((e) => e.observed_at).sort().at(-1) ?? "1970-01-01T00:00:00Z";

/** Write a row back: text, evidence and status together. `archived` is set for a sealed guess and for an expired fact (nothing recalls either). */
export function saveRow(row: LearnedRow, o: { text?: string; evidence: Evidence[]; status: BeliefStatus; confidence?: number; now: string; validTo?: string | null; derivedFrom?: string[] }): void {
  const text = o.text ?? row.text;
  const sealed = o.status === "seen_once";
  const hidden = sealed || o.status === "expired";
  const real = realEvidence(o.evidence);
  db.update(memoryRecords).set({
    text: sealed ? "enc1:" + encryptSecret(text) : text,
    confidenceEvidence: sealed ? JSON.stringify([{ enc: encryptSecret(JSON.stringify(o.evidence)) }]) : JSON.stringify(o.evidence),
    beliefStatus: o.status,
    factConfidence: o.confidence ?? factConfidence(row.row.factType as FactType, real, { now: o.now, halfLifeDays: row.row.factType === "language" && /prefers/i.test(text) ? 90 : undefined }),
    origin: originOf(real), status: hidden ? "archived" : "active", archivedReason: o.status === "expired" ? "expired" : null,
    validTo: o.validTo === undefined ? row.row.validTo : o.validTo,
    ...(o.derivedFrom ? { derivedFrom: o.derivedFrom.length ? JSON.stringify(o.derivedFrom) : null } : {}),
    hlc: nextHlc(),
  }).where(eq(memoryRecords.id, row.row.id)).run();
}

/** Forget one row: gone with its evidence. A tombstone, so a restore does not bring it back. */
export function tombstone(id: string, now: string): void {
  db.update(memoryRecords).set({ text: "", status: "archived", archivedReason: "forgotten", confidenceEvidence: "[]", factConfidence: null, deletedAt: now, hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
}
