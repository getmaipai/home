// P2-T3 gap D: after a person signs an outside agent back in, their sessions that stopped because the sign-in expired carry on in the same
// workspace (the stored adapter session is loaded, so the conversation continues). Only the person's own sessions for that program, and only
// ones whose last stop was the sign-in stop; nothing else is started.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import type { LoginAgent } from "@/lib/codingAccounts";
import { getCodingSession } from "@/lib/codingSessions";
import { RESUME_MESSAGE, submitTurn } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

/** The ids of the sessions resumed. A session whose resume is refused (still queued behind another, say) is skipped, never failed. */
export async function resumeAfterReconnect(personId: string, agent: LoginAgent): Promise<string[]> {
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!person) return [];
  const rows = db.select({ id: codingSessions.id, state: codingSessions.state }).from(codingSessions)
    .where(and(eq(codingSessions.personId, personId), isNull(codingSessions.deletedAt), isNull(codingSessions.archivedAt))).all()
    .filter((r) => r.state === "failed" || r.state === "idle");
  const resumed: string[] = [];
  for (const r of rows) {
    const wire = getCodingSession(person, r.id);
    if (!wire?.needs_reconnect || (wire.worker === "codex" ? "codex" : wire.worker === "claude-code" ? "claude_code" : null) !== agent) continue;
    try { submitTurn(person, r.id, RESUME_MESSAGE); resumed.push(r.id); } catch { /* the person can tap Resume themselves */ }
  }
  return resumed;
}
