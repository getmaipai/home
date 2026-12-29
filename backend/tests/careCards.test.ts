// CARE-CARD-01: who may read and write an emergency card, and that it is stored sealed.
import { beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { careCards, devices, sessions } from "@/db/schema";
import { createBenchPeople, insertBenchPerson } from "../scripts/bench/conversationRunner";
import { resetDb } from "./reset-db";
import { listCareSubjects, removeCareCard, saveCareCard } from "@/lib/careCards";
import { createEntity, deleteEntity } from "@/lib/entities";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });

const card = (over: object = {}) => ({ shared: false, allergies: ["peanuts"], conditions: [], medicines: [], contacts: [], clinician: null, notes: null, ...over });
const seen = (actor: typeof people.owner, id: string) => listCareSubjects(actor).find((s) => s.name === id);

test("another adult's unshared card is not listed to an admin and answers like a missing one; shared, they may read it only", () => {
  const adult = insertBenchPerson("Marlow", "adult");
  expect(saveCareCard(adult, adult.id, card()).ok).toBe(true);
  expect(seen(people.owner, "Marlow")).toBeUndefined();
  expect(saveCareCard(people.owner, adult.id, card())).toMatchObject({ ok: false, status: 404 });
  expect(removeCareCard(people.owner, adult.id)).toMatchObject({ ok: false, status: 404 });
  expect(saveCareCard(adult, adult.id, card({ shared: true })).ok).toBe(true);
  expect(seen(people.owner, "Marlow")).toMatchObject({ can_edit: false, card: { allergies: ["peanuts"] } });
  expect(saveCareCard(people.owner, adult.id, card())).toMatchObject({ ok: false, status: 403 });
});

test("a child reads their own card and cannot write or share it; an admin does", () => {
  expect(saveCareCard(people.child, people.child.id, card({ shared: true }))).toMatchObject({ ok: false, status: 403 });
  expect(saveCareCard(people.owner, people.child.id, card()).ok).toBe(true);
  expect(seen(people.child, people.child.displayName)).toMatchObject({ can_edit: false, card: { shared: false } });
});

test("a pet is managed by an admin and private until shared; a guest sees nothing; the values are sealed and cleared on delete", () => {
  const pet = createEntity(people.owner, { kind: "pet", name: "Biscuit" }).value!;
  const adult = insertBenchPerson("Marlow", "adult");
  const guest = insertBenchPerson("Nova", "guest");
  expect(saveCareCard(adult, pet.id, card())).toMatchObject({ ok: false, status: 404 });
  expect(saveCareCard(people.owner, pet.id, card()).ok).toBe(true);
  expect(seen(adult, "Biscuit")).toBeUndefined();
  saveCareCard(people.owner, pet.id, card({ shared: true }));
  expect(seen(adult, "Biscuit")?.card?.allergies).toEqual(["peanuts"]);
  expect(listCareSubjects(guest)).toEqual([]);
  expect(JSON.stringify(db.select().from(careCards).all())).not.toContain("peanuts");
  deleteEntity(people.owner, pet.id);
  expect(db.select().from(careCards).all()).toMatchObject([{ sealed: null }]);
});

test("a signed-out caller and a paired device get nothing from the routes", async () => {
  expect((await app.request("/api/care-cards")).status).toBe(401);
  const token = "care-card-device-session";
  const now = new Date().toISOString();
  db.insert(devices).values({ id: "device-care", kind: "robot", name: "Rivet", personId: people.owner.id, createdAt: now, updatedAt: now, hlc: "1:0:careab" } as typeof devices.$inferInsert).run();
  db.insert(sessions).values({ id: "sess-care", personId: people.owner.id, deviceId: "device-care", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  expect((await app.request("/api/care-cards", { headers: { cookie: `session=${token}` } })).status).toBe(403);
});
