// Who a web search is for. Its own file so the settings store (core) can ask without the row raters (docs/dev/core-boundary.md).
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { AgeBand } from "@/lib/ageBand";
import { currentBlockViewer } from "@/lib/blocklists/blockViewer";
import type { Audience } from "@/lib/filter/ceiling";
import { surfaceActor } from "@/lib/filter/surfaceActor";
import type { PersonRow } from "@/types";

export function personFor(id: string | undefined): PersonRow | null {
  if (!id) return null;
  try {
    return db.select().from(people).where(eq(people.id, id)).get() ?? null;
  } catch {
    return null;
  }
}

/** The audience a search is for: the real person wherever one is known (the caller's, else the block viewer's), otherwise the band's own defaults (D). */
export function searchAudienceFor(band: AgeBand, actor?: PersonRow | null): Audience {
  const person = actor ?? personFor(currentBlockViewer());
  return person ? { actor: person, band } : { actor: surfaceActor(band), band };
}
