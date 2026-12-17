// Care consent storage (docs/design/care-consent-2026-12-17.md): no care
// scenario runs without a recorded yes from the person being looked after.
// The person looked after is ALWAYS the actor - they say yes from their own
// sign-in, never an admin ticking for them. One row per yes: scenario,
// person, who said yes, when, and when withdrawn. No picture, sound,
// posture or history is stored here.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { careConsents, people } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import type { PersonRow } from "@/types";

export const CARE_SCENARIOS = ["posture", "no_answer", "door_night", "stove_on"] as const;
export type CareScenario = (typeof CARE_SCENARIOS)[number];

type ConsentRow = typeof careConsents.$inferSelect;

/** What one stored yes looks like once read back: carers parsed from their JSON column. */
export interface CareConsentSummary {
  id: string;
  scenario: CareScenario;
  person_id: string;
  given_by: string;
  carers: string[];
  given_at: string;
  withdrawn_at: string | null;
  hlc: string;
}

function toSummary(row: ConsentRow): CareConsentSummary {
  return {
    id: row.id,
    scenario: row.scenario as CareScenario,
    person_id: row.personId,
    given_by: row.givenBy,
    carers: JSON.parse(row.carers) as string[],
    given_at: row.givenAt,
    withdrawn_at: row.withdrawnAt,
    hlc: row.hlc,
  };
}

function findPerson(personId: string): Pick<PersonRow, "id" | "role" | "controls" | "displayName"> | undefined {
  return db.select({ id: people.id, role: people.role, controls: people.controls, displayName: people.displayName }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get();
}

/** An adult gives and withdraws; a child or teen needs a guardian and Home records none yet, so they are refused here. A guest has no record of their own to look after. */
export function giveConsent(actor: PersonRow, input: { scenario: CareScenario; carers: string[] }): { ok: true; value: CareConsentSummary } | { ok: false; error: string } {
  if (!CARE_SCENARIOS.includes(input.scenario)) {
    return { ok: false, error: `Unknown scenario "${input.scenario}". Choose one of: ${CARE_SCENARIOS.join(", ")}.` };
  }
  if (isGuestRole(actor.role)) {
    return { ok: false, error: "A guest cannot hold care consent. Ask an admin to make a household profile first." };
  }
  if (speakerAgeBand(actor, new Date()) !== "adult") {
    return { ok: false, error: `${actor.displayName} is not an adult yet, and a child or teen needs a guardian whose sign-in says yes. Home records no guardians yet, so ask an adult to give this consent.` };
  }
  if (input.carers.length === 0) {
    return { ok: false, error: "Name at least one carer. With no named carer, nobody is told when a scenario fires." };
  }

  const carerIds: string[] = [];
  for (const carerId of input.carers) {
    const carer = findPerson(carerId);
    if (!carer) return { ok: false, error: `No such person "${carerId}". Check the carer's profile exists before naming them.` };
    if (audienceBand(carer) !== "adult") return { ok: false, error: `Carer "${carer.displayName ?? carerId}" is not an adult. Only named adults are told, so pick an adult carer.` };
    if (isGuestRole(carer.role)) return { ok: false, error: `Carer "${carer.displayName ?? carerId}" is a guest. Guests are never named as carers; use a household profile.` };
    carerIds.push(carer.id);
  }

  const now = new Date().toISOString();
  // A new yes for the same scenario and person withdraws the old row: the
  // design says adding a carer needs a new yes, so the previous one stops
  // counting the moment the new one lands.
  db.update(careConsents)
    .set({ withdrawnAt: now })
    .where(and(eq(careConsents.personId, actor.id), eq(careConsents.scenario, input.scenario), isNull(careConsents.withdrawnAt)))
    .run();

  const row: ConsentRow = {
    id: `consent-${randomSuffix(10)}`,
    scenario: input.scenario,
    personId: actor.id,
    givenBy: actor.id,
    carers: JSON.stringify(carerIds),
    givenAt: now,
    withdrawnAt: null,
    hlc: nextHlc(),
  };
  db.insert(careConsents).values(row).run();
  return { ok: true, value: toSummary(row) };
}

/** Withdrawal takes effect at once, on the actor's own active row for that scenario. False when there was no active row to withdraw. */
export function withdrawConsent(actor: PersonRow, scenario: CareScenario): boolean {
  const existing = db
    .select()
    .from(careConsents)
    .where(and(eq(careConsents.personId, actor.id), eq(careConsents.scenario, scenario), isNull(careConsents.withdrawnAt)))
    .get();
  if (!existing) return false;
  db.update(careConsents).set({ withdrawnAt: new Date().toISOString() }).where(eq(careConsents.id, existing.id)).run();
  return true;
}

/** The live yes for one person and scenario, or null when none is active (never withdrawn). */
export function activeConsent(personId: string, scenario: CareScenario): { carers: string[] } | null {
  const row = db
    .select()
    .from(careConsents)
    .where(and(eq(careConsents.personId, personId), eq(careConsents.scenario, scenario), isNull(careConsents.withdrawnAt)))
    .get();
  if (!row) return null;
  return { carers: JSON.parse(row.carers) as string[] };
}

/** Every consent row where the actor is the person looked after, withdrawn or not. */
export function listConsents(actor: PersonRow): CareConsentSummary[] {
  const rows = db.select().from(careConsents).where(eq(careConsents.personId, actor.id)).all();
  return rows.map(toSummary);
}