// SOFT-WORD-01: the soft wake word on Home's side. A sleeping robot heard its name in a sentence, woke quietly (hello `woke: "soft_word"`) and
// sent the last seconds as an `overheard` clip. Home answers only when the words use the name as address (not a mention), reusing the
// addressed rules and judge. Anything else is a drop: the robot is sent `relax` and sleeps again with no sound. Who is speaking is Home's own
// computation (the gate's `speakerKnown` and `speakerAdult`); nothing the robot says about the speaker is read.
import type { AddressedDecision, AddressedInput, JudgeReading } from "@/lib/robotAddressed";
import { calledByName, nameUse } from "@/lib/robotAddressed";
import { getDeviceSettingValue } from "@/lib/settings";

export const SOFT_WORD_KEY = "robot.wake.soft_word";
export const SOFT_WORD_SENSITIVITY_KEY = "robot.wake.soft_word_sensitivity";
export const SOFT_WORD_WOKE = "soft_word";
export type SoftWordLevel = "low" | "medium" | "high";

export const softWordOn = (deviceId: string): boolean => getDeviceSettingValue(deviceId, SOFT_WORD_KEY) === true;
export function softWordLevel(deviceId: string): SoftWordLevel {
  const value = getDeviceSettingValue(deviceId, SOFT_WORD_SENSITIVITY_KEY);
  return value === "low" || value === "high" ? value : "medium";
}

/** What the judge must say, for a name the rules cannot place, at each sensitivity. All three need the name used to the robot, in a conversation. */
function judgeAccepts(reading: JudgeReading | null, level: SoftWordLevel): boolean {
  if (reading === null || reading.name_use !== "to" || reading.style !== "conversation") return false;
  if (level === "low") return reading.could_be_for_me === "yes";
  if (level === "medium") return reading.could_be_for_me !== "no";
  return true;
}

const drop: AddressedDecision = { verdict: "ignore", reason: "overheard_drop" };

/**
 * The name must be in the words and used as address. `address` by the rules answers; `about` and no name drop; `unsure` goes to the judge.
 * A speaker Home does not know to be an adult, with nobody seen at the voice, is dropped: no answer and no spoken question.
 */
export function decideSoftWord(input: AddressedInput, reading: JudgeReading | null, level: SoftWordLevel): AddressedDecision {
  const overheard = input.overheard;
  // A kept clip that holds the wake phrase wakes the robot from any direction, seen or not: when the robot's own detector misses, this is
  // the person's only way in (owner, 2027-01-02). The bare name used to address the robot counts the same; an unsure use keeps the rules below.
  if (overheard && calledByName(input.text, input.names)) return { verdict: "answer", reason: "overheard_answer" };
  if (!overheard || input.loudspeakerSuspected === true) return drop;
  const use = nameUse(input.text, input.names);
  if (use === "none" || use === "about") return drop;
  const judged = use === "unsure";
  if (judged && !judgeAccepts(reading, level)) return { ...drop, judged: true };
  const strict = !(overheard.speakerKnown === true && overheard.speakerAdult === true);
  // Owner rule: ignore any loudspeaker unprompted. A television can say the name, and a look wake would only ask; a sleeping robot that woke
  // for a name and has no face at the voice and no adult it knows says nothing at all (drop), where a look wake's offer asks aloud.
  if (strict && input.faceAtVoice !== true) return { ...drop, judged };
  return { verdict: "answer", reason: "overheard_answer", judged };
}
