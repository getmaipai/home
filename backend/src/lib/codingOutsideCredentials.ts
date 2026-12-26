// P2-T3: the credentials center (lib/codingAccounts.ts) is the one source for "this person set up this outside agent". Home never reads a token here, only ready or not.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { credentialStatus, detectLogin } from "@/lib/codingAccounts";
import type { CodingWorker } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

const AGENT: Record<Exclude<CodingWorker, "local">, "claude_code" | "codex" | "claude_api"> = { "claude-code": "claude_code", codex: "codex", "claude-api": "claude_api" };

export function accountsCredentialCheck(personId: string, worker: CodingWorker): boolean {
  if (worker === "local") return true;
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!person) return false;
  const status = credentialStatus(person);
  if (!status.allowed) return false;
  const id = AGENT[worker];
  const row = status.agents.find((a) => a.id === id);
  // A login not checked yet is refreshed in the background so the next send sees it; this send says "set up" and points at Accounts.
  if (row && row.state === "not_checked" && (id === "claude_code" || id === "codex")) void detectLogin(person, id).catch(() => undefined);
  return row?.state === "ready";
}
