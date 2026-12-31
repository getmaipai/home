// P2-T3: the credentials center (lib/codingAccounts.ts) is the one source for "this person set up this outside agent". Home never reads a token here, only ready or not.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { readdirSync } from "node:fs";
import { cachedLoginState, credentialStatus, detectLogin } from "@/lib/codingAccounts";
import { outsideCredentialReady, outsideFenceLine } from "@/lib/codingOutside";
import { personHomeRoot } from "@/lib/codingPersonHome";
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

/**
 * After a restart the login cache is empty and every outside worker would read "not connected" until the first check. Priming reads each adult's own config home once,
 * in the background: only people who already have a folder (they connected before) are probed, so nobody else costs a program start.
 */
export async function primeOutsideLogins(): Promise<void> {
  const root = personHomeRoot();
  let names: string[] = [];
  try { names = readdirSync(root); } catch { return; }
  for (const id of names) {
    const person = db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;
    if (!person || !credentialStatus(person).allowed) continue;
    for (const agent of ["claude_code", "codex"] as const) { try { await detectLogin(person, agent); } catch { /* the next send checks again */ } }
  }
}

/** Codex limit windows as the accounts store takes them: reset times are epoch seconds there, ISO strings in the worker. */
export function codexLimitsPayload(limits: { windows: { used_percent: number; window_minutes: number | null; resets_at: string | null }[] }): Record<string, unknown> {
  return Object.fromEntries(limits.windows.slice(0, 2).map((w, i) => [i === 0 ? "primary" : "secondary", { used_percent: w.used_percent, window_minutes: w.window_minutes, resets_at: w.resets_at && !Number.isNaN(Date.parse(w.resets_at)) ? Math.floor(Date.parse(w.resets_at) / 1000) : null }]));
}

/** For the menu's lists: is this provider set up for the person? A sign-in not checked yet (just after a restart) is checked now instead of read as
 *  "not connected". "fenced" is set up but blocked by the safety fence, with the fence's reason, so the menu can say why. */
export async function outsideSetupState(person: PersonRow, worker: "codex" | "claude-code"): Promise<{ setUp: true; blocked: string | null } | { setUp: false }> {
  if (outsideCredentialReady(person.id, worker)) return { setUp: true, blocked: null };
  const agent = AGENT[worker] as "codex" | "claude_code";
  if (cachedLoginState(person.id, agent) === "not_checked") await detectLogin(person, agent).catch(() => undefined);
  if (outsideCredentialReady(person.id, worker)) return { setUp: true, blocked: null };
  const fence = outsideFenceLine(worker);
  return fence && cachedLoginState(person.id, agent) === "ready" ? { setUp: true, blocked: fence } : { setUp: false };
}

/** Why a provider's lists are not shown, in the hub log: the state and the plain line, never an account or a token. */
export const logOfferState = (worker: "codex" | "claude-code", state: string, line: string | null): void => { console.warn(`[coding] ${worker} options: ${state}: ${line ?? ""}`); };
