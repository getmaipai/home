import { and, eq, isNull } from "drizzle-orm";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { db } from "@/db";
import { codingSessions, conversations } from "@/db/schema";
import type { PersonRow } from "@/types";
import { listCodingMessages } from "@/lib/codingTranscript";
import { mapTranscriptToTurns } from "@/lib/codingTranscriptTurns";
import { upsertTurnRow } from "@/lib/codingTurnRows";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { mayRetain } from "@/lib/gate/retention";
import { getHouseholdSettingValue } from "@/lib/settings";
import { CODING_TRANSCRIPT_SHADOW_KEY } from "@/settings/codingTranscriptKeys";

// The shadow period is the household setting `coding.transcript_shadow` (on by default). A test may override it; null hands it back to the setting.
let shadowOverride: boolean | null = null;
export function codeTranscriptShadow(): boolean { return shadowOverride ?? getHouseholdSettingValue(CODING_TRANSCRIPT_SHADOW_KEY) === true; }
export function setCodeTranscriptShadowForTest(value: boolean | null): void { shadowOverride = value; }

export function importCodingTranscript(actor: PersonRow, sessionId: string): { imported: number; updated: number; skipped: number } {
  bumpTranscriptGeneration();
  const session = db.select().from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, actor.id), isNull(codingSessions.deletedAt))).get();
  if (!session) return { imported: 0, updated: 0, skipped: 0 };
  ensureWorkspaceConversation(actor, sessionId);
  const conversation = db.select().from(conversations).where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, actor.id))).get();
  if (!conversation) return { imported: 0, updated: 0, skipped: 0 };
  // PRIVACY-LEVEL-PROOF-01 guard: Code transcripts are adult-only, so a minor's session is never copied, and a temporary chat keeps nothing.
  const band = audienceBand(actor);
  if (!isAdultBand(band) || !mayRetain("transcript", { temporary: conversation.mode === "temporary", band })) return { imported: 0, updated: 0, skipped: 0 };
  const drafts = mapTranscriptToTurns(sessionId, listCodingMessages(actor.id, sessionId));
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  for (const draft of drafts) {
    const result = upsertTurnRow(conversation.id, actor.id, draft);
    if (result === "inserted") imported++; else if (result === "updated") updated++; else skipped++;
  }
  return { imported, updated, skipped };
}
