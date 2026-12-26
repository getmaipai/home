// P3-FO-16: the one definition of who may read a coding transcript outside the Code screen (chat search, Markdown export).
// Owner's ruling (relayed 2026-12-26): an adult whom Code admits, AND a teen holding an admin's explicit Code grant, on their OWN sessions that run on the LOCAL coder only.
// Never a child (grant or not), never a guest, never an ungranted teen, never a teen on an outside-agent session (Claude Code, Codex, Claude API), never another person's session.
// Reuses: `codingSessionRefusal` (the grant, Coding on and not paused, the piece installed) and `audienceBand`. Not reusable yet: Phase 2's `isOutsideAgentAudience` and the
// session `worker` column live only on wt/p2-integration. Until that column exists here, a session's worker kind is unknown, and unknown counts as an outside agent.
import { sqlite } from "@/db";
import { audienceBand } from "@/lib/audience";
import { codingSessionRefusal } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

/** "adult" reads any of their own sessions; "teen" reads only their own local-coder sessions; null reads nothing (a child, a guest, an ungranted teen, Coding off or paused). */
export function codingTranscriptReader(actor: PersonRow): "adult" | "teen" | null {
  if (actor.role === "guest" || codingSessionRefusal(actor) !== null) return null;
  const band = audienceBand(actor);
  return band === "adult" ? "adult" : band === "teen" ? "teen" : null;
}

/** True only when the sessions table records a worker for this session and it is the local coder (null, as Phase 2 stores it, means local). Unknown is false. */
export function sessionRunsLocally(sessionId: string): boolean {
  const columns = sqlite.query("PRAGMA table_info(coding_sessions)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "worker")) return false;
  const row = sqlite.query("SELECT worker FROM coding_sessions WHERE id = ?").get(sessionId) as { worker: string | null } | null;
  return !!row && (row.worker === null || row.worker === "local");
}

/** May this person read this session's transcript? Own sessions only; the teen rule is judged per session. */
export function codingTranscriptReadable(actor: PersonRow, session: { id: string; personId: string }): boolean {
  const reader = codingTranscriptReader(actor);
  if (reader === null || session.personId !== actor.id) return false;
  return reader === "adult" || sessionRunsLocally(session.id);
}
