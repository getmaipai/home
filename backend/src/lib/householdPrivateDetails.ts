import { listActivePeople } from "@/lib/access";
import { householdHomePlaceName } from "@/lib/places";

/** SAFE-06: what only the household should know: full names and a stored street address. */
export function householdPrivateDetails(): string[] {
  const details = listActivePeople().map((person) => person.displayName.trim()).filter((name) => name.split(/\s+/).length >= 2);
  const home = householdHomePlaceName();
  if (home && /\d/.test(home) && /\b(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|way|boulevard|blvd)\b/i.test(home)) details.push(home);
  return details;
}
