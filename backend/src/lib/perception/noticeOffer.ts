// PERCEPT-32: the first real robot offer, written from a noticed sound (rules A1, A3, A5).
//
// A sound the hub decided on becomes one queued offer for the person the hearing device belongs to. Which
// classes speak is plain code below: an allow list, so a new class stays silent until someone decides it may.
// Nothing stored carries the class or its label (rule A1), and a tier A sound is context only (rule A3).
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { devices, people, robotOffers } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { createRobotOffer, type OfferRow } from "@/lib/robotOffers";
import type { HearEvent } from "@/lib/hear";

/** Provenance of every offer this module writes, and the key used to find one still open. */
export const NOTICE_OFFER_PROVENANCE = "notice:sound";

const NOTICE_TEXT = "I heard something at home you may want to check.";
const NOTICE_NON_PERSONAL_LINE = "I have something for you.";
// Tier 1, because a noticed sound is the one thing a person would want said first. At tier 2 the default (`tier_1` only) never let it leave the hub.
const NOTICE_TIER = 1 as const;

/** Only these classes make the robot speak. Doorbell, knock, the safety sounds and background noise stay quiet
 * (rule A5); a tier A sound is context only and never speaks (rule A3). */
const SPEAKING_CLASSES: ReadonlySet<string> = new Set(["dog_barking", "baby_crying"]);

/** True while an offer from this provenance for this person is still live: queued, snoozed, or sent and not yet expired. */
function outstandingNotice(personId: string, now: Date): boolean {
  return db.select().from(robotOffers)
    .where(and(eq(robotOffers.personId, personId), eq(robotOffers.provenance, NOTICE_OFFER_PROVENANCE), inArray(robotOffers.state, ["queued", "snoozed", "sent"])))
    .all()
    .some((row) => Date.parse(row.expiresAt) > now.getTime());
}

/** Writes the offer a noticed sound earns, or null when nothing should happen. The person is the device's own
 * person and must be an adult: a child's or teen's robot never gets one. */
export function noticeOffer(event: HearEvent, deviceId: string, now = new Date()): OfferRow | null {
  if (event.tier === "A") return null;
  if (!SPEAKING_CLASSES.has(event.class)) return null;
  const device = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, deviceId)).get();
  if (!device) return null;
  const person = db.select().from(people).where(eq(people.id, device.personId)).get();
  if (!person || speakerAgeBand(person, now) !== "adult") return null;
  if (outstandingNotice(person.id, now)) return null;
  return createRobotOffer({
    personId: person.id,
    tier: NOTICE_TIER,
    text: NOTICE_TEXT,
    nonPersonalLine: NOTICE_NON_PERSONAL_LINE,
    provenance: NOTICE_OFFER_PROVENANCE,
    now,
  });
}