import { listActivePeople } from "@/lib/access";
import { propose } from "@/lib/proactive/propose";
import { quietHours } from "@/lib/notifications";
import { personMayBeAddressed } from "@/lib/robotOffers";
import { getDeviceSettingValue, getHouseholdSettingSource, getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { robotShipsOn } from "@/lib/robotDefaults";
import { getDeviceById } from "@/lib/devices";
import { callInProgress, mediaPlaying } from "@/lib/sceneAutoStates";
import { noteUnprompted, unpromptedSpent } from "@/lib/unpromptedBudget";
import { robotQuiet } from "@/lib/robotQuiet";
import { sendEphemeralDeviceCommand } from "@/lib/deviceCommands";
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
    // One log line per held arrival: the gate that stopped it, never a name or a word.
    const hold = (gate: string): void => console.info(`[greeting] arrival held ${gate}`);
    const person = people.get(arrival.personId);
    if (!person) { hold("not_active"); continue; }
    if (!personMayBeAddressed(person, new Date(now))) { hold("may_address"); continue; }
    if (quietHours(person, new Date(now)).active) { hold("quiet_hours"); continue; }
    if (getHouseholdSettingValue("robot.initiative.enabled") !== true) { hold("initiative_off"); continue; }
    if (getDeviceSettingValue(deviceId, "robot.initiative.allowed_here") !== true) { hold("not_allowed_here"); continue; }
    if (callInProgress(deviceId)) { hold("call"); continue; }
    if (mediaPlaying(deviceId, now)) { hold("media"); continue; }
    if (unpromptedSpent(person.id, now)) { hold("budget_spent"); continue; }
    if (robotQuiet(deviceId, now)) { hold("robot_quiet"); continue; }

    if (!greeted) {
      const useName = getPersonSettingValue(person, "person.robot.greet_by_name") === true;
      const locale = String(getHouseholdSettingValue("household.locale") ?? "en-US");
      const text = greetingLine({ personId: person.id, name: useName ? arrival.name : null, locale, ...(arrival.awayMs === undefined ? {} : { awayMs: arrival.awayMs }), variant: Math.floor(now / 1000) });
      if (text === null) {
        // A look and a nod, no words: a person seen a short while ago does not get a sentence every time.
        sendEphemeralDeviceCommand(deviceId, "notify_gesture", { gesture: "arrival" });
        console.info("[greeting] gesture sent arrival");
      } else {
        // The governor decides whether, when and where; the budget is charged only when the robot confirms it said the line.
        // One log line, no names and no words: what the governor and the robot did with the greeting.
        void propose({ deviceId, label: "Greeting", plain: text, verbatim: true, item: { source: "greeting.arrival", fingerprint: `${person.id}|${new Date(now).toISOString().slice(0, 13)}`, stateKey: "first", expiresAt: now + 5 * 60_000 } })
          .then((out) => console.info(`[greeting] ${out.said ? "said" : out.sent ? "sent_not_said" : "held"} ${out.decision.action} ${out.decision.reason}`))
          .catch(() => console.info("[greeting] failed"));
      }
      greeted = true;
    }
    markGreeted(person.id, now);
  }
}

// ---- someone Home does not know -------------------------------------------------------------------------------------------------
// A person who lives in a house looks up when anyone walks in. A face Home cannot name gets a look and a nod and nothing else: no words,
// no name, no guess about who or how old (R3, I12), so it is the same for a relative, a guest or a child. Only on a robot that ships on
// (D1: an adult's or a shared one), never when greetings are off, with the same quiet-hours, call, media and "allowed here" gates.
const STRANGER_GAP_MS = 90_000;
const STRANGER_COOLDOWN_MS = 30 * 60_000;
const strangers = new Map<string, { lastSeen: number; lastNod: number }>();

export function greetStrangers(deviceId: string, unknown: number, now = Date.now()): void {
  const mode = greetingMode(deviceId);
  if (mode !== "spoken" && mode !== "gesture") return;
  if (unknown <= 0) return;
  const state = strangers.get(deviceId) ?? { lastSeen: -Infinity, lastNod: -Infinity };
  const arrived = now - state.lastSeen > STRANGER_GAP_MS;
  strangers.set(deviceId, { ...state, lastSeen: now });
  if (!arrived) return;
  const hold = (gate: string): void => console.info(`[greeting] stranger held ${gate}`);
  if (now - state.lastNod < STRANGER_COOLDOWN_MS) { hold("cooldown"); return; }
  if (!robotShipsOn(deviceId)) { hold("not_adult_robot"); return; }
  if (getDeviceSettingValue(deviceId, "robot.initiative.allowed_here") !== true) { hold("not_allowed_here"); return; }
  if (callInProgress(deviceId)) { hold("call"); return; }
  if (mediaPlaying(deviceId, now)) { hold("media"); return; }
  const owner = getDeviceById(deviceId)?.personId;
  // A shared robot has no owner: the household's hours apply (read through any active person, whose own hours only an adult may set).
  const active = listActivePeople();
  const person = (owner ? active.find((entry) => entry.id === owner) : undefined) ?? active[0];
  if (!person || quietHours(person, new Date(now)).active) { hold("quiet_hours"); return; }
  strangers.set(deviceId, { lastSeen: now, lastNod: now });
  sendEphemeralDeviceCommand(deviceId, "notify_gesture", { gesture: "arrival" });
  console.info("[greeting] gesture sent stranger");
}

export function __resetStrangersForTests(): void { strangers.clear(); }
