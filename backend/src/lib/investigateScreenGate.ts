// The `investigate_screen` offer gate: an adult on an adult turn who has a screen to look at.
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { listCameras, requireAdultActor } from "@/lib/perception/cameraSource";

export function investigateScreenAllowed(actor: PersonRow, band: AgeBand, hasPicture: boolean): boolean {
  return isAdultBand(band) && requireAdultActor(actor).ok && (hasPicture || listCameras().length > 0);
}
