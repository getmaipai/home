// P3-FO-16: the one definition of who may read a coding transcript outside the Code screen (chat search, Markdown export).
// Owner's ruling (relayed 2026-12-26): an adult whom Code admits, AND a teen holding an admin's explicit Code grant, on their OWN sessions that run on the LOCAL coder only.
// Never a child (grant or not), never a guest, never an ungranted teen, never a teen on an outside-agent session (Claude Code, Codex, Claude API), never another person's session.
// Reuses: `codingSessionRefusal` (the grant, Coding on and not paused, the piece installed), `audienceBand`, and Phase 2's `outsideProviderOf` for the session's worker (null means local).
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { outsideProviderOf } from "@/lib/codingOutside";
import { audienceBand, isAdultBand, isGuestRole, isTeenBand } from "@/lib/audience";
import { codingSessionRefusal } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

/** "adult" reads any of their own sessions; "teen" reads only their own local-coder sessions; null reads nothing (a child, a guest, an ungranted teen, Coding off or paused). */
export function codingTranscriptReader(actor: PersonRow): "adult" | "teen" | null {
  if (isGuestRole(actor.role) || codingSessionRefusal(actor) !== null) return null;
  const band = audienceBand(actor);
  return isAdultBand(band) ? "adult" : isTeenBand(band) ? "teen" : null;
}

/** True when the session runs on the local coder. Phase 2's rule, through its own `outsideProviderOf`: a null worker (never recorded) is local, an outside worker (Claude Code, Codex, Claude API) is not. A session that does not exist is false. */
export function sessionRunsLocally(sessionId: string): boolean {
  const row = db.select({ worker: codingSessions.worker }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
  return !!row && outsideProviderOf(row.worker) === null;
}

/** May this person read this session's transcript? Own sessions only; the teen rule is judged per session. */
export function codingTranscriptReadable(actor: PersonRow, session: { id: string; personId: string }): boolean {
  const reader = codingTranscriptReader(actor);
  if (reader === null || session.personId !== actor.id) return false;
  return reader === "adult" || sessionRunsLocally(session.id);
}
