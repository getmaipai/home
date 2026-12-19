// PERCEPT-49 and PERCEPT-58, rule I13 as amended: an unnamed face is kept encrypted, survives a restart for up to 30 days, and an admin can see and forget it.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { __resetSeenBeforeForTests, forgetUnnamedFaces, listUnnamedFaces, SEEN_BEFORE_TTL_MS, seenBefore } from "@/lib/perception/seenBefore";
import { TestClient } from "../client";
import type { PersonRow } from "@/types";

const vec = (hot: number) => Float32Array.from({ length: 128 }, (_, i) => (i === hot ? 1 : 0));

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const admin = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const kid = (await (await owner.post("/api/people", { displayName: "Rin", role: "child" })).json() as { id: string }).id;
  return { admin, child: db.select().from(people).where(eq(people.id, kid)).get()! as PersonRow };
}

beforeEach(() => { __resetSeenBeforeForTests(); });

test("a restart does not forget the face, and 30 days from the first sighting do", async () => {
  const { resetDb } = await import("../reset-db");
  resetDb();
  await household();
  const first = seenBefore(null, vec(1), 1000);
  expect(first.seenBefore).toBe(false);
  __resetSeenBeforeForTests();                                               // the process restarts: memory is gone, the database is not
  expect(seenBefore(null, vec(1), 2000)).toEqual({ id: first.id, seenBefore: true });
  expect(seenBefore(null, vec(2), 2500).seenBefore).toBe(false);
  expect(seenBefore(null, vec(1), 1000 + SEEN_BEFORE_TTL_MS + 1).seenBefore).toBe(false);
  expect(db.select().from(biometricPrints).where(eq(biometricPrints.subjectId, first.id)).get()?.deletedAt).not.toBeNull();
});

test("the vector is stored encrypted and carries no person and no name", async () => {
  const { resetDb } = await import("../reset-db");
  resetDb();
  await household();
  seenBefore(null, vec(7), 1000);
  const row = db.select().from(biometricPrints).get()!;
  expect(row.personId).toBeNull();
  expect(row.subjectName).toBeNull();
  expect(row.embeddingEncrypted).not.toBeNull();
  expect(row.embeddingEncrypted).not.toContain("1,0,0");
  expect(row.embeddingEncrypted).not.toMatch(/^\[/);
});

test("an admin sees and forgets the faces, a child cannot, and a forgotten face is new again", async () => {
  const { resetDb } = await import("../reset-db");
  resetDb();
  const { admin, child } = await household();
  const a = seenBefore(null, vec(1), 1000);
  seenBefore(null, vec(2), 1001);
  const listed = listUnnamedFaces(admin);
  expect(listed.ok && listed.faces.map((f) => f.id).sort()).toEqual([a.id, seenBefore(null, vec(2), 1002).id].sort());
  expect(listUnnamedFaces(child)).toMatchObject({ ok: false, status: 403 });
  expect(forgetUnnamedFaces(child)).toMatchObject({ ok: false, status: 403 });
  expect(forgetUnnamedFaces(admin, a.id)).toEqual({ ok: true, forgotten: 1 });
  expect(seenBefore(null, vec(1), 3000).seenBefore).toBe(false);
  expect(forgetUnnamedFaces(admin)).toMatchObject({ ok: true });
  expect(listUnnamedFaces(admin)).toEqual({ ok: true, faces: [] });
});

test("the store keeps no more than 200 faces on disk, dropping the oldest", async () => {
  const { resetDb } = await import("../reset-db");
  resetDb();
  const { admin } = await household();
  const wide = (hot: number) => Float32Array.from({ length: 256 }, (_, i) => (i === hot ? 1 : 0));
  for (let i = 0; i < 201; i++) seenBefore(null, wide(i), 1000 + i);
  const listed = listUnnamedFaces(admin);
  expect(listed.ok && listed.faces.length).toBe(200);
});
