// Pause all: the one reader of a person's pause switch, and of the unprompted dial with the pause applied (a paused person reads as "off").
import { getSettingValueForPerson } from "@/lib/settings";
import { PROACTIVE_PAUSED_KEY, UNPROMPTED_DIAL_KEY } from "@/settings/unpromptedKeyNames";
import type { UnpromptedLevel } from "@/lib/unpromptedDial";

export function proactivePaused(personId: string): boolean {
  return getSettingValueForPerson(personId, PROACTIVE_PAUSED_KEY) === true;
}

export function unpromptedLevelOf(personId: string): UnpromptedLevel {
  if (proactivePaused(personId)) return "off";
  const raw = getSettingValueForPerson(personId, UNPROMPTED_DIAL_KEY);
  return raw === "off" || raw === "quiet" || raw === "chatty" ? raw : "normal";
}
