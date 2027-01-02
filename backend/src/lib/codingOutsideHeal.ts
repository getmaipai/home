// Turning on the switch for a Claude API key that was saved without it. Apart from lib/codingOutsideAdmin.ts so that only the routes pull in the accounts store.
import { credentialStatus, mayConnectAgents } from "@/lib/codingAccounts";
import { allowOwnOutsideWorker, outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { outsideSwitchedOff, removedBeforeRecords } from "@/lib/settingsAudit";
import type { PersonRow } from "@/types";

/** A Claude API key saved while its switch was never set (saved before connecting turned it on) turns it on when Home is next asked. Never a
 *  switch an admin turned off, their own included, and only for someone who may connect an account (adult, coding on, allowed to code). */
export function healSavedKeySwitch(person: PersonRow): void {
  if (outsideWorkerAllowed(person.id, "claude-api") || !mayConnectAgents(person)) return;
  if (!credentialStatus(person).agents.some((a) => a.id === "claude_api" && a.state === "ready")) return;
  if (outsideSwitchedOff(person.id, "claude-api") || removedBeforeRecords("claude-api")) return;
  allowOwnOutsideWorker(person.id, "claude-api");
}
