// MOOD-01: the care mood a robot reported, as labelled background data for a turn. The rule is Home's
// (settings robot.mood.*), the robot counts its own care and reports the mood with a reason from the closed
// list no_care_days, care_low, cared_for, rule_off, unknown (spec RobotState.$defs.mood). Home writes no
// spoken answer here: the companion reads the record and explains it in its own words. One path for a
// robot's own turn and for Home chat.
import type { RobotState } from "@maipai/spec/gen/ts/robot-state.js";
import type { ContextItem } from "@/lib/turnMachine/contract";
import { getDeviceById, listDevicesByKind } from "@/lib/devices";
import { getRobotMood } from "@/lib/deviceStates";

type Mood = NonNullable<RobotState["mood"]>;

/** One robot's mood in plain words, or null when there is nothing worth telling (rule off, or plain with no known reason). */
export function robotMoodText(name: string, mood: Mood, own: boolean): string | null {
  if (mood.reason === "rule_off" || (mood.level === "plain" && mood.reason !== "cared_for")) return null;
  const who = own ? "your" : "its";
  const days = mood.days_since_care;
  const limit = mood.sad_after_days;
  const why = mood.reason === "no_care_days"
    ? `nobody has patted ${who} head for ${days ?? "several"} day${days === 1 ? "" : "s"}${limit ? `, and ${own ? "you turn" : "it turns"} sad after ${limit} day${limit === 1 ? "" : "s"} without a pat` : ""}. Reason code: no_care_days. A pat on the head cheers ${own ? "you" : "it"} up at once`
    : mood.reason === "care_low"
      ? `${own ? "you have" : "it has"} had few pats on the head lately. Reason code: care_low. A pat on the head helps`
      : mood.reason === "cared_for"
        ? `someone patted ${who} head ${days === 0 ? "today" : "lately"}. Reason code: cared_for`
        : "the robot did not say why";
  const head = own ? `Your own mood right now (read-only record from your body): ${mood.level}.` : `Mood of the robot ${name} (read-only record): ${mood.level}.`;
  return `${head} Why: ${why}. If someone asks how ${own ? "you feel" : `${name} feels`} or why ${own ? "you look" : "it looks"} ${mood.level === "sad" ? "sad" : "this way"}, explain this in your own words. Do not bring it up unasked.`;
}

/** The mood item for a turn: the robot's own on its turn or its page, every robot with something to tell in Home chat. */
export function robotMoodItems(surface: string, deviceId: string | null | undefined): ContextItem[] {
  const texts: string[] = [];
  const device = deviceId ? getDeviceById(deviceId) : null;
  if (device?.kind === "robot") {
    const mood = getRobotMood(device.id);
    const text = mood ? robotMoodText(device.name, mood, surface === "robot") : null;
    if (text) texts.push(text);
  } else if (surface === "chat" && !deviceId) {
    for (const robot of listDevicesByKind("robot")) {
      const mood = getRobotMood(robot.id);
      const text = mood ? robotMoodText(robot.name, mood, false) : null;
      if (text) texts.push(text);
    }
  }
  return texts.length ? [{ id: "robot-mood", text: texts.join("\n"), source: "page", subjects: [], disclosure: "child_ok" }] : [];
}
