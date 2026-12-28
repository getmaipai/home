// Household synths and links are folders in the data dir, not rows, so resetDb() leaves them: a later file in the same
// process would find another file's "Moss" or "Marlow Fox" in the persona catalog.
import { rmSync } from "node:fs";
import { householdCompanionFolder, isBundledSynthId, listHouseholdCompanionIds, listLinkIds } from "@/lib/householdCompanions";
import { __reloadPersonasForTests } from "@/lib/persona";

export function removeHouseholdSynths(): void {
  for (const id of [...listLinkIds(), ...listHouseholdCompanionIds()]) if (!isBundledSynthId(id)) rmSync(householdCompanionFolder(id)!, { recursive: true, force: true });
  __reloadPersonasForTests();
}
