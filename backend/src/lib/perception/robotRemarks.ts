// PERCEPT-35 and 36: a robot's occasional unprompted remark. Only in a job that keeps company, only about an allowed kind of thing it saw,
// only to an adult, never with a television in view, and within the manners counters of interactive.ts. It goes out as a robot offer.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { createRobotOffer } from "@/lib/robotOffers";
import { robotCompanionOf } from "@/lib/robotCompanion";
import { getDeviceSettingValue } from "@/lib/settings";
import { companionPresenceFor } from "@/lib/perception/companionPresence";
import { mayRemark, newRemarkState, noteRemark, type RemarkState } from "@/lib/perception/interactive";
import { BUILT_RULES, scenarioFor } from "@/lib/perception/scenarios";

export const ROBOT_JOB_KEY = "robot.job";
const ABILITIES: ReadonlySet<string> = new Set(["camera", "motion"]);
const PETS: Readonly<Record<string, string>> = { dog: "Hello to your dog.", cat: "Hello to your cat." };
const SCREENS: ReadonlySet<string> = new Set(["tv", "television"]);

const states = new Map<string, RemarkState>();
const seenBefore = new Set<string>();

/** Say something about a pet that has just come into view, or nothing. True when an offer was written. */
export function remarkOnScene(deviceId: string, labels: readonly string[], othersPresent: boolean, now = Date.now()): boolean {
  if (scenarioFor(getDeviceSettingValue(deviceId, ROBOT_JOB_KEY), ABILITIES, BUILT_RULES)?.mode !== "company") return false;
  const seen = labels.map((label) => label.toLowerCase());
  const pet = seen.find((label) => label in PETS);
  if (!pet) {
    for (const key of Object.keys(PETS)) seenBefore.delete(`${deviceId}:${key}`);
    return false;
  }
  if (seenBefore.has(`${deviceId}:${pet}`)) return false;
  seenBefore.add(`${deviceId}:${pet}`);
  const device = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, deviceId)).get();
  const person = device && db.select().from(people).where(eq(people.id, device.personId)).get();
  if (!person || speakerAgeBand(person, new Date(now)) !== "adult") return false;
  const state = states.get(deviceId) ?? newRemarkState();
  const context = {
    level: companionPresenceFor(robotCompanionOf(deviceId)?.id, "robot").remarks ?? "none",
    mediaPlaying: seen.some((label) => SCREENS.has(label)),
    inCall: false,   // a robot has no call to be in yet
    othersPresent,
  };
  if (!mayRemark(state, "pet", context, now)) return false;
  states.set(deviceId, noteRemark(state, now));
  createRobotOffer({ personId: person.id, tier: 2, text: PETS[pet]!, nonPersonalLine: "I have something for you.", provenance: "remark:pet", now: new Date(now) });
  return true;
}

export function __resetRemarksForTests(): void {
  states.clear();
  seenBefore.clear();
}
