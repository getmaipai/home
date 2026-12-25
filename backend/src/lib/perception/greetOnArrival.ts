import { listActivePeople } from "@/lib/access";
import { dayPartAt } from "@/lib/conversationOpening";
import { propose } from "@/lib/proactive/propose";
import { quietHours } from "@/lib/notifications";
import { personMayBeAddressed } from "@/lib/robotOffers";
import { getDeviceSettingValue, getHouseholdSettingSource, getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { robotShipsOn } from "@/lib/robotDefaults";
import { callInProgress, mediaPlaying } from "@/lib/sceneAutoStates";
import { noteUnprompted, unpromptedSpent } from "@/lib/unpromptedBudget";
import { greetingLine } from "@/lib/perception/greetingLine";
import { markGreeted, noteFaces } from "@/lib/perception/arrivals";

/** Rule D1: spoken greetings ship on for a robot that ships on (an adult's or a shared one, never a minor's or a guest's). A mode an admin
 * stored always wins; the schema default stays "gesture" and only an unset mode reads as spoken here. */
export function greetingMode(deviceId: string): unknown {
  return getHouseholdSettingSource("robot.greetings.mode") === undefined && robotShipsOn(deviceId) ? "spoken" : getHouseholdSettingValue("robot.greetings.mode");
}

/** Say one fixed greeting for a newly arrived, enrolled person when spoken greetings are enabled. */
export function greetArrivals(deviceId: string, names: Array<{ personId: string; name: string }>, now = Date.now()): void {
  if (greetingMode(deviceId) !== "spoken") return;
  const arrivals = noteFaces(deviceId, names, now);
  let greeted = false;
  const people = new Map(listActivePeople().map((person) => [person.id, person]));

  for (const arrival of arrivals) {
    const person = people.get(arrival.personId);
    if (!person || !personMayBeAddressed(person, new Date(now))) continue;
    if (quietHours(person, new Date(now)).active) continue;
    if (getHouseholdSettingValue("robot.initiative.enabled") !== true) continue;
    if (getDeviceSettingValue(deviceId, "robot.initiative.allowed_here") !== true) continue;
    if (callInProgress(deviceId) || mediaPlaying(deviceId, now)) continue;
    if (unpromptedSpent(person.id, now)) continue;

    if (!greeted) {
      const useName = getPersonSettingValue(person, "person.robot.greet_by_name") === true;
      const locale = String(getHouseholdSettingValue("household.locale") ?? "en-US");
      const text = greetingLine({ name: useName ? arrival.name : null, dayPart: dayPartAt(new Date(now)), locale, variant: Math.floor(now / 1000) % 4 });
      // The governor decides whether, when and where; the budget is charged only when the robot confirms it said the line.
      // One log line, no names and no words: what the governor and the robot did with the greeting.
      void propose({ deviceId, label: "Greeting", plain: text, verbatim: true, item: { source: "greeting.arrival", fingerprint: `${person.id}|${new Date(now).toISOString().slice(0, 13)}`, stateKey: "first", expiresAt: now + 5 * 60_000 } })
        .then((out) => console.info(`[greeting] ${out.said ? "said" : out.sent ? "sent_not_said" : "held"} ${out.decision.action} ${out.decision.reason}`))
        .catch(() => console.info("[greeting] failed"));
      greeted = true;
    }
    markGreeted(person.id, now);
  }
}
