import { i18n } from "@lingui/core";
import type { RobotCompanionInfo } from "@/lib/api";

export const NONE_COMPANION = "none";
export type CompanionEntry = { id: string; label: string };
export type CompanionGroup = { value: string; items: CompanionEntry[] };

const synthLabel = (companion: RobotCompanionInfo["companions"][number]): string => companion.audience === "all"
  ? companion.name
  : i18n._({ id: "{name} ({audience} only)", message: "{name} ({audience} only)", values: { name: companion.name, audience: companion.audience } });

/** PEOPLE-LINK-01: "No companion", then "Synths", then each person's own companions under their name, a row reading "Jesse: BMO". A person with none shows nothing. */
export function companionGroups(companions: RobotCompanionInfo["companions"]): CompanionGroup[] {
  const none: CompanionGroup = { value: i18n._({ id: "No companion", message: "No companion" }), items: [{ id: NONE_COMPANION, label: i18n._({ id: "None (child controls)", message: "None (child controls)" }) }] };
  const synths: CompanionGroup = { value: i18n._({ id: "All synths", message: "All synths" }), items: companions.filter((c) => c.kind !== "person").map((c) => ({ id: c.id, label: synthLabel(c) })) };
  const byPerson = new Map<string, CompanionGroup>();
  for (const c of companions.filter((entry) => entry.kind === "person")) {
    const key = c.person_id ?? c.person ?? c.id;
    const group = byPerson.get(key) ?? { value: c.person ?? key, items: [] };
    group.items.push({ id: c.id, label: `${c.person ?? key}: ${c.name}` });
    byPerson.set(key, group);
  }
  const people = [...byPerson.values()].sort((a, b) => a.value.localeCompare(b.value));
  return [none, synths, ...people].filter((group) => group.items.length > 0);
}
