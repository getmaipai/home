// CL-URGENT: confirming questions ("Were you playing Star Harbor?") are spoken offers treated as `passive`. They are dropped, never queued,
// in quiet hours; never asked on a robot assigned to a minor or guest; and an urgent event drops every one still waiting.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { quietHours } from "@/lib/notifications";
import type { PersonRow } from "@/types";

export interface QuestionOffer { personId: string; text: string; at: number; deviceId?: string | null }
export type QuestionResult = { queued: true } | { queued: false; reason: "quiet_hours" | "child_robot" | "unknown_person" };

let pending: QuestionOffer[] = [];

export function offerConfirmingQuestion(offer: QuestionOffer): QuestionResult {
  const person = db.select().from(people).where(and(eq(people.id, offer.personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
  if (!person) return { queued: false, reason: "unknown_person" };
  if (offer.deviceId) {
    const device = db.select().from(devices).where(eq(devices.id, offer.deviceId)).get();
    const holder = device ? db.select().from(people).where(eq(people.id, device.personId)).get() as PersonRow | undefined : undefined;
    if (device?.kind === "robot" && holder && audienceBand(holder) !== "adult") return { queued: false, reason: "child_robot" };
  }
  if (quietHours(person, new Date(offer.at)).active) return { queued: false, reason: "quiet_hours" };
  pending.push(offer);
  return { queued: true };
}

/** An urgent event clears the queue and says what it dropped. */
export function dropPendingQuestions(): string[] {
  const dropped = pending.map((q) => q.text);
  pending = [];
  return dropped;
}
export const pendingQuestionTexts = (): string[] => pending.map((q) => q.text);
export const __resetQuestions = () => { pending = []; };
