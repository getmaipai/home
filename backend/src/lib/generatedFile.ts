// Its own file so the access rules (core) can read provenance without the music types (docs/dev/core-boundary.md).
import { libraryProvenance } from "@/lib/libraryProvenance";
import { generationOf } from "@/lib/music/types";

/** A file Home made (a picture, video, edit, poster or song), by the note its writer left in provenance (the one source;
 * the stored origin is only "sent" or "fetched"). */
export function isGeneratedFile(row: { origin: string; provenance: string }): boolean {
  return Boolean(libraryProvenance(row.provenance).writer) || generationOf(row.provenance) !== null;
}
