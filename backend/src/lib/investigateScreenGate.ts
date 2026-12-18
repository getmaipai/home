// The `investigate_screen` offer gate: an adult on an adult turn who has a screen to look at.
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { listCameras, requireAdultActor } from "@/lib/perception/cameraSource";

/** `robotCamera`: the turn is a robot's own and its camera is on, so the robot itself can be asked for a picture of the screen. */
export function investigateScreenAllowed(actor: PersonRow, band: AgeBand, hasPicture: boolean, robotCamera = false): boolean {
  return isAdultBand(band) && requireAdultActor(actor).ok && (hasPicture || robotCamera || listCameras().length > 0);
}
