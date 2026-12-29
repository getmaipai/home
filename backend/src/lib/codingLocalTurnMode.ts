// R15: the local coder's permission mode can change between rounds. A round reads the mode the session holds now, so a switch made while a turn runs
// (or while an ask is pending) applies from the next round; an ask already shown stays pending and is answered under the rule it was asked under.
// Plan lets nothing further write: its approval record carries no write or command allowance and no one-time grant.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import type { CodingHost } from "@/lib/codingBridge";

/** The mode the session holds right now; the mode the turn started with when the session is gone. */
export function currentRoundMode(sessionId: string, startedWith: string): string {
  return db.select({ mode: codingSessions.mode }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.mode ?? startedWith;
}

/** The auto-accept allowances for one round, asked again every round from the mode the session holds now: tightening to ask or plan drops them at once, and a switch to
 * auto_edit (which the route only takes after the person's Allow) takes effect from the next round. Any other mode asks nothing and allows nothing. */
export async function roundAllowances(host: Pick<CodingHost, "permit">, mode: string): Promise<{ allowWrites: boolean; allowCommands: boolean }> {
  if (mode !== "auto_edit") return { allowWrites: false, allowCommands: false };
  return { allowWrites: (await host.permit({ effect: "file_write" })) === "allow", allowCommands: (await host.permit({ effect: "command" })) === "allow" };
}

export interface RoundApproval { mode: "ask" | "auto_edit" | "plan"; allowWrites: boolean; allowCommands: boolean; grants: { tool: string; key: string }[] }
/** The approval record one Pi round carries. Plan strips every allowance, so a grant given under an earlier mode cannot write once the person switched to plan. */
export function localApprovalJson(input: RoundApproval): string {
  const plan = input.mode === "plan"; const auto = input.mode === "auto_edit";
  return JSON.stringify({ mode: input.mode, allowWrites: auto && input.allowWrites, allowCommands: auto && input.allowCommands, grants: plan ? [] : input.grants, wait: true });
}
