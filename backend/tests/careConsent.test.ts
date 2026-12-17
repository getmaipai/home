// Care consent storage end to end against real people rows: an adult gives
// and withdraws, a teen and a guest are refused, a teen carer is refused,
// and a second yes replaces the first (docs/design/care-consent-2026-12-17.md).
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { careConsents, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { newPersonId, randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { activeConsent, giveConsent, listConsents, withdrawConsent } from "@/lib/careConsent";
import { resetDb } from "./reset-db";

/** One person of this household, straight out of the test database. */
function person(role: string, name: string) {
  const id = newPersonId();
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: name, role, avatarSeed: randomSuffix(12), source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}

function owner(): ReturnType<typeof person> {
  return person("owner", "Sage");
}

beforeEach(() => {
  // resetDb() clears people but not care_consents yet, and its two columns
  // reference people, so this table's rows go first here.
  db.delete(careConsents).run();
  resetDb();
});

test("an adult gives a yes, sees it live, then withdraws it", () => {
  const sage = owner();
  const marlow = person("adult", "Marlow");

  const given = giveConsent(sage, { scenario: "posture", carers: [marlow.id] });
  expect(given.ok).toBe(true);
  if (!given.ok) return;
  expect(given.value.id).toMatch(/^consent-[a-z0-9]{6,}$/);
  expect(given.value.person_id).toBe(sage.id);
  expect(given.value.given_by).toBe(sage.id);
  expect(given.value.carers).toEqual([marlow.id]);
  expect(given.value.withdrawn_at).toBeNull();

  expect(activeConsent(sage.id, "posture")).toEqual({ carers: [marlow.id] });

  expect(withdrawConsent(sage, "posture")).toBe(true);
  expect(activeConsent(sage.id, "posture")).toBeNull();
  // The row stays as evidence a consent once existed.
  expect(listConsents(sage)).toHaveLength(1);
  expect(listConsents(sage)[0]!.withdrawn_at).not.toBeNull();

  // Nothing left to withdraw.
  expect(withdrawConsent(sage, "posture")).toBe(false);
});

test("a teen is refused: they need a guardian and Home records none yet", () => {
  const nova = person("teen", "Nova");
  const result = giveConsent(nova, { scenario: "no_answer", carers: [] });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.toLowerCase()).toContain("guardian");
});

test("a guest is refused: no household profile of their own", () => {
  const guest = person("guest", "Wren");
  const result = giveConsent(guest, { scenario: "door_night", carers: [] });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.toLowerCase()).toContain("guest");
});

test("a teen carer is refused, and the error says what to fix", () => {
  const sage = owner();
  const nova = person("teen", "Nova");
  const result = giveConsent(sage, { scenario: "stove_on", carers: [nova.id] });
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.error.toLowerCase()).toContain("adult");
});

test("a second yes for the same scenario replaces the first", () => {
  const sage = owner();
  const marlow = person("adult", "Marlow");
  const rowan = person("adult", "Rowan");

  const first = giveConsent(sage, { scenario: "posture", carers: [marlow.id] });
  expect(first.ok).toBe(true);
  if (!first.ok) return;

  const second = giveConsent(sage, { scenario: "posture", carers: [rowan.id] });
  expect(second.ok).toBe(true);
  if (!second.ok) return;
  expect(second.value.id).not.toBe(first.value.id);

  // Only the newest yes is live, and it names the newer carer.
  expect(activeConsent(sage.id, "posture")).toEqual({ carers: [rowan.id] });
  const rows = listConsents(sage);
  expect(rows).toHaveLength(2);
  expect(rows.filter((row) => row.withdrawn_at === null)).toHaveLength(1);
  expect(rows.find((row) => row.id === first.value.id)!.withdrawn_at).not.toBeNull();

  // A different scenario keeps its own row untouched.
  giveConsent(sage, { scenario: "stove_on", carers: [marlow.id] });
  expect(activeConsent(sage.id, "stove_on")).toEqual({ carers: [marlow.id] });
  expect(db.select().from(careConsents).all()).toHaveLength(3);
});