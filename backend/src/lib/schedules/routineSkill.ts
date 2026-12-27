// HOME-10 + SCHED-02: the context item that carries a routine's chosen saved skill into its run. Availability is checked now, not when
// it was chosen: a deleted skill, or one the person may no longer use, adds nothing and the routine runs without it (rule 6). A task with
// a live grant acts with nobody watching, so it takes only its owner's own skill: someone else's later edit can never steer it.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { scheduledTasks } from "@/db/schema";
import { getRuntimeSkill } from "@/lib/runtimeSkills";
import { listGrants } from "@/lib/taskGrants";
import { routineSkillText } from "@/lib/writingFormats";
import type { ContextItem } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";

export function routineSkillContextItem(actor: PersonRow, taskId: string): ContextItem | null {
  try {
    const row = db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get();
    if (!row || row.person !== actor.id || !row.skillId) return null;
    if (getRuntimeSkill(row.skillId)?.owner_id !== actor.id && listGrants(actor.id, taskId).some((grant) => grant.state === "live")) return null;
    const text = routineSkillText(row.skillId, actor);
    return text ? { id: "routine-skill", text, source: "skill", subjects: [], disclosure: "child_ok" } : null;
  } catch {
    return null;
  }
}
