import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../../../tests/client";
import { resetDb } from "../../../tests/reset-db";
import { sqlite } from "@/db";
import { remember } from "@/lib/memory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { recordHeld } from "./log";
import type { PersonRow } from "@/types";

beforeEach(resetDb);
const person = (id: string) => sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as PersonRow;

async function setup() {
  const sage = new TestClient();
  expect((await sage.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const made = await (await sage.post("/api/people", { displayName: "Alex", role: "adult", secret: "adultsecret" })).json() as { id: string };
  const alex = new TestClient();
  await alex.post("/api/auth/verify-secret", { personId: made.id, secret: "adultsecret" });
  const sageId = (sqlite.query("SELECT id FROM people WHERE display_name = 'Sage'").get() as { id: string }).id;
  expect(setHouseholdSettingValue("discretion.enabled", true).ok).toBe(true);
  const hold = (ownerId: string, text: string) => {
    const r = remember(person(ownerId), { text, category: "fact", tier: "durable", importance: 0.5, scope: "person", person: ownerId, source: "test", source_kind: "witnessed" });
    if (!r.ok) throw new Error(r.error);
    recordHeld(ownerId, r.value.id, "chat", ["household_adult"], "A private screen.", null);
    return r.value.id;
  };
  return { sage, alex, sageId, alexId: made.id, hold };
}

describe("discretion routes", () => {
  test("the log is the owner's alone, and an admin gets a count", async () => {
    const { sage, alex, sageId, alexId, hold } = await setup();
    const mine = hold(sageId, "Sage was reading a bank page");
    const theirs = hold(alexId, "Alex watched adult videos");
    const own = await (await sage.get("/api/discretion/log")).json() as { items: { id: string; text: string }[]; entries: unknown[] };
    expect(own.items.map((i) => i.id)).toEqual([mine]);
    expect(JSON.stringify(own)).not.toContain("adult videos");
    const alexLog = await (await alex.get("/api/discretion/log")).json() as { items: { text: string }[] };
    expect(alexLog.items.map((i) => i.text)).toEqual(["Alex watched adult videos"]);
    const counts = await (await sage.get("/api/discretion/counts")).json() as { counts: { owner: string; count: number }[] };
    expect(counts.counts.find((c) => c.owner === alexId)).toEqual({ owner: alexId, count: 1 });
    expect((await alex.get("/api/discretion/counts")).status).toBe(403);
    // An admin cannot keep, forget or loosen another person's item; she can delete it and learns nothing.
    expect((await sage.post(`/api/discretion/items/${theirs}/forget`, {})).status).toBe(403);
    expect((await sage.post(`/api/discretion/items/${theirs}/fine-to-mention`, {})).status).toBe(403);
    expect((await alex.post(`/api/discretion/items/${theirs}/forget`, {})).status).toBe(200);
  });
});
