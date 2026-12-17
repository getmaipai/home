// The `who_is_that` offer gate, kept apart from the tool itself: the chat picture path reaches the tool list, and it must
// never load face code on the way (VISION-02c). The tool loads its face modules only when it runs.
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { listCameras, requireAdultActor } from "@/lib/perception/cameraSource";

/** The `who_is_that` offer gate: an adult on an adult turn who has something to look at. */
export function whoIsThatAllowed(actor: PersonRow, band: AgeBand, hasPicture: boolean): boolean {
  return isAdultBand(band) && requireAdultActor(actor).ok && (hasPicture || listCameras().length > 0);
}
