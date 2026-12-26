// Background labeling at learn time, and the live re-check of a draft at speak time (discretion design section 4, "The judge").
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { applyLabel } from "./label";
import { judgeItem, DRAFT_BUDGET_MS, LEARN_BUDGET_MS, type JudgeDeps } from "./judge";
import { mayDisclose } from "./gate";
import { recordHeld } from "./log";
import { markNewHeld } from "./fade";
import { stackJudgeCall } from "./stackJudge";
import { listHits } from "./topics";
import type { AudienceState, GateResult, SourceKind } from "./types";

let override: JudgeDeps["call"] | null = null;
/** Tests inject a recorded or fake judge; null restores the Stack. */
export function setJudgeCallForTests(call: JudgeDeps["call"] | null): void { override = call; }
const callFor = (): JudgeDeps["call"] => override ?? stackJudgeCall();

/** Judges one stored record in the background and sets its label. Until this finishes the record stays held. Never throws. */
export async function prejudgeMemory(id: string, budgetMs = LEARN_BUDGET_MS): Promise<void> {
  try {
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
    if (!row || !row.sourceKind) return;
    const source = row.sourceKind as SourceKind;
    const hits = listHits(row.text, source);
    const verdict = await judgeItem({ text: row.text, sourceKind: source, listHits: hits.map((h) => h.id) }, { call: callFor(), budgetMs });
    const fresh = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
    if (!fresh) return; // forgotten while the judge ran
    const labeled = applyLabel({ text: row.text, sourceKind: source }, hits, verdict, fresh.labelSource === "person");
    db.update(memoryRecords).set({
      discretion: labeled.discretion ?? true,
      audience: labeled.discretion ? null : labeled.audience ?? "household",
      discretionTopics: JSON.stringify(labeled.topics ?? []),
      labelSource: labeled.labelSource ?? "judge",
      fadesAt: labeled.discretion ? fresh.fadesAt : null,
    }).where(eq(memoryRecords.id, id)).run();
    if (labeled.discretion && fresh.discretionOwner) {
      markNewHeld(id);
      recordHeld(fresh.discretionOwner, id, "learn", [], verdict.reasoning, fresh.fadesAt);
    }
  } catch {
    // A failed judge leaves the record held, which is the safe state.
  }
}

/** Before the companion volunteers a sentence: judge the draft within 400 ms, then the one gate decides. Slow or unsure means hold. */
export async function recheckDraft(draft: string, audience: AudienceState, about?: string, stored?: string): Promise<GateResult> {
  const verdict = await judgeItem({ text: draft, sourceKind: "inferred", about, stored }, { call: callFor(), budgetMs: DRAFT_BUDGET_MS });
  const labeled = applyLabel({ text: draft, sourceKind: "inferred" }, listHits(draft, "inferred"), verdict);
  return mayDisclose(labeled, audience, "volunteer");
}
