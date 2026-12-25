// PM-L2 (rule I22): a guess about what a named adult likes is kept hedged, encrypted, for 30 days, asked about once a day when alone, and
// never for a guest, a child, an unsure age, a private screen or an upload. Synthetic data only.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { inferredLikes, memoryRecords, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { answerLike, expireLikes, forgetLikes, likePhrases, mayAskLike, noteSeenLike, listLikesFor } from "@/lib/perception/inferredLikes";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-12-24T12:00:00Z");
let client: TestClient;
let owner: PersonRow;
let guest: PersonRow;
let child: PersonRow;
let other: PersonRow;

const person = async (displayName: string, role: string) => db.select().from(people).where(eq(people.id, ((await (await client.post("/api/people", { displayName, role, secret: "adultpin1" })).json()) as { id: string }).id)).get()! as PersonRow;
const switchOn = (on: boolean) => { expect(setHouseholdSettingValue("people.infer_likes", on).ok).toBe(true); __resetSettingsCacheForTests(); };

beforeEach(async () => {
  resetDb();
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  guest = await person("Gus", "guest");
  child = await person("Rin", "child");
  other = await person("Marlow", "adult");
  switchOn(true);
});

describe("what may be kept", () => {
  test("off by default: nothing is kept until an admin turns it on", () => {
    switchOn(false);
    expect(noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 })).toEqual({ kept: false, reason: "off" });
    expect(db.select().from(inferredLikes).all()).toEqual([]);
  });
  test("a named adult's worn thing is kept as the thing only, encrypted", () => {
    expect(noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 })).toEqual({ kept: true });
    const rows = db.select().from(inferredLikes).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.personId).toBe(owner.id);
    expect(JSON.stringify(rows[0])).not.toContain("SpongeBob");
    expect(listLikesFor(owner, owner.id, T0).map((l) => l.thing)).toEqual(["SpongeBob"]);
  });
  test("the same thing seen again is one record", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    noteSeenLike({ person: owner, thing: "spongebob", seen: "held", now: T0 + DAY });
    expect(db.select().from(inferredLikes).all()).toHaveLength(1);
  });
  test("never for a guest, a child, a private screen or an upload", () => {
    expect(noteSeenLike({ person: guest, thing: "Lego", seen: "worn", now: T0 })).toEqual({ kept: false, reason: "guest" });
    expect(noteSeenLike({ person: child, thing: "Lego", seen: "worn", now: T0 })).toEqual({ kept: false, reason: "child" });
    expect(noteSeenLike({ person: owner, thing: "Lego", seen: "screen", now: T0 })).toEqual({ kept: false, reason: "private_screen" });
    expect(noteSeenLike({ person: owner, thing: "Lego", seen: "upload", now: T0 })).toEqual({ kept: false, reason: "upload" });
    expect(db.select().from(inferredLikes).all()).toEqual([]);
  });
  test("a dress or body word is never kept as a like", () => {
    expect(noteSeenLike({ person: owner, thing: "pajamas", seen: "worn", now: T0 })).toEqual({ kept: false, reason: "dress" });
  });
});

describe("what is said, asked and forgotten", () => {
  test("it is said hedged, to that person only", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    expect(likePhrases(owner, T0)).toEqual(["You might like SpongeBob."]);
    expect(likePhrases(other, T0)).toEqual([]);
  });
  test("an admin may list it, another adult may not", () => {
    noteSeenLike({ person: other, thing: "Jazz", seen: "held", now: T0 });
    expect(listLikesFor(owner, other.id, T0).map((l) => l.thing)).toEqual(["Jazz"]);
    expect(listLikesFor(guest, other.id, T0)).toEqual([]);
  });
  test("one question per person per day, only when alone", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    expect(mayAskLike(owner, T0, { alone: false })).toBe(false);
    expect(mayAskLike(owner, T0, { alone: true })).toBe(true);
    expect(mayAskLike(owner, T0 + 1000, { alone: true })).toBe(false);
    expect(mayAskLike(owner, T0 + DAY + 1, { alone: true })).toBe(true);
  });
  test("a yes makes a stated preference, a no deletes it and keeps it from coming back", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    expect(answerLike(owner, "SpongeBob", "yes", T0)).toEqual({ ok: true });
    expect(listLikesFor(owner, owner.id, T0)).toEqual([]);
    const stated = db.select().from(memoryRecords).all().filter((r) => r.person === owner.id && r.text.includes("SpongeBob"));
    expect(stated).toHaveLength(1);
    noteSeenLike({ person: owner, thing: "Jazz", seen: "held", now: T0 });
    expect(answerLike(owner, "Jazz", "no", T0)).toEqual({ ok: true });
    expect(noteSeenLike({ person: owner, thing: "Jazz", seen: "held", now: T0 + DAY })).toEqual({ kept: false, reason: "declined" });
  });
  test("30 days unconfirmed and it is gone", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    expireLikes(T0 + 29 * DAY);
    expect(listLikesFor(owner, owner.id, T0 + 29 * DAY)).toHaveLength(1);
    expireLikes(T0 + 31 * DAY);
    expect(listLikesFor(owner, owner.id, T0 + 31 * DAY)).toEqual([]);
    expect(db.select().from(inferredLikes).all().filter((r) => r.deletedAt === null)).toEqual([]);
  });
  test("forget me deletes every guess about that person", () => {
    noteSeenLike({ person: owner, thing: "SpongeBob", seen: "worn", now: T0 });
    noteSeenLike({ person: owner, thing: "Jazz", seen: "held", now: T0 });
    expect(forgetLikes(owner.id)).toEqual({ forgotten: 2 });
    expect(listLikesFor(owner, owner.id, T0)).toEqual([]);
  });
  test("erasing a person erases every guess about them", async () => {
    noteSeenLike({ person: other, thing: "Jazz", seen: "held", now: T0 });
    expect(db.select().from(inferredLikes).all().filter((r) => r.deletedAt === null)).toHaveLength(1);
    expect((await client.delete(`/api/people/${other.id}`)).status).toBe(200);
    expect(db.select().from(inferredLikes).all()).toEqual([]);
  });
});
