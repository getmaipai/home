// The maker-only "Preview, checking" idle: the code-made idle loop shown to the person who is making a character while the picture check
// still runs on the loop's own frames. It is a deterministic geometric warp of a picture whose exact bytes already passed the upload
// check (scale, shift, tilt, crop, matte), with no eyelid, gaze or mouth pixels painted on, so it adds nothing a check has not seen.
//
// It lives in this process's memory only: never in the companion's folder, its pack, a take, the states file or any job record, and
// only the signed-in maker who started the job can fetch it. It is dropped the moment the checks finish (pass, refuse, cancel or fail)
// and after a short time at most. Child, teen, unknown or shared surfaces never get one, and a picture with no stored ok verdict never does.
import { audienceBand } from "@/lib/audience";
import { screenInputImage, type ImageCheck } from "@/lib/pictures/ageCheck";
import type { PersonRow } from "@/types";

/** How long a held preview may live if nothing drops it (longer than the quick preview's whole check wait). */
export const IDLE_PREVIEW_TTL_MS = 120_000;

interface Held { actor: string; job: string; bytes: Buffer; until: number }
const held = new Map<string, Held>();

export function holdIdlePreview(companionId: string, input: { actor: string; job: string; bytes: Buffer }): void {
  held.set(companionId, { ...input, bytes: Buffer.from(input.bytes), until: Date.now() + IDLE_PREVIEW_TTL_MS });
}
export function dropIdlePreview(companionId: string): void { held.delete(companionId); }
/** The held preview for this exact person, or null: nobody else gets it, and a stale one is gone. */
export function idlePreviewFor(companionId: string, actorId: string): { job: string; bytes: Buffer } | null {
  const row = held.get(companionId);
  if (!row) return null;
  if (row.until < Date.now()) { held.delete(companionId); return null; }
  return row.actor === actorId ? { job: row.job, bytes: row.bytes } : null;
}
export function __clearIdlePreviewsForTests(): void { held.clear(); }

/** Whether a preview may be shown before the picture check: every lane an adult, the companion's audience adult, and the stored verdict for these exact bytes says ok. Anything else: no preview. */
export async function idlePreviewAllowed(input: { lanes: PersonRow[]; companionAudience: string | null | undefined; bytes: Uint8Array; known: ImageCheck | null }): Promise<boolean> {
  if (input.companionAudience !== "adult" || input.lanes.length === 0) return false;
  if (input.known?.ok !== true) return false; // no stored verdict for these bytes: the wait stays
  if (input.lanes.some((person) => audienceBand(person) !== "adult")) return false;
  const screened = await screenInputImage(input.bytes, "", "adult", input.known); // the stored verdict only: never a new look
  return screened.ok;
}
