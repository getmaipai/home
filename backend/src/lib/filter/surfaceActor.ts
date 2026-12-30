// The stand-in person for a surface with no known viewer. Its own file so the core can use it without the filter door.
import type { AgeBand } from "@/lib/ageBand";
import type { PersonRow } from "@/types";

/** A News gate that has no person in hand (a story is gated once per band): the band's own role defaults decide, as they do for the shelf. */
export function surfaceActor(band: AgeBand): PersonRow {
  return { id: `surface:${band}`, role: band } as PersonRow;
}
