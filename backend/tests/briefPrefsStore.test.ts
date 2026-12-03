import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { briefFor } from "@/lib/media/brief";
import { defaultPrefs, personPrefsStore } from "@/lib/media/brief/prefs";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { placeSetting } from "@/lib/settingsAreas";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

async function owner(): Promise<{ client: TestClient; row: PersonRow }> {
  const client = new TestClient();
  const response = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as { person: { id: string } }).person.id;
  return { client, row: db.select().from(people).where(eq(people.id, id)).get() as PersonRow };
}

async function child(client: TestClient): Promise<PersonRow> {
  const response = await client.post("/api/people", { displayName: "Nova", role: "child" });
  expect(response.status).toBe(201);
  const { id } = await response.json() as { id: string };
  return db.select().from(people).all().find((person) => person.id === id)! as PersonRow;
}

beforeEach(() => resetDb());

describe("per-person brief preference store", () => {
  test("round trips privately, clears, and registers the setting key", async () => {
    const { client, row } = await owner();
    const other = await child(client);
    const prefs = { ...defaultPrefs(), look: "film grain" };
    personPrefsStore.write(row, prefs);
    expect(personPrefsStore.read(row)).toEqual(prefs);
    expect(personPrefsStore.read(other)).toEqual(defaultPrefs());
    personPrefsStore.write(row, defaultPrefs());
    expect(personPrefsStore.read(row)).toEqual(defaultPrefs());
    const key = getRegistryKey("media.brief.prefs");
    expect(key).toMatchObject({ scope: "person", level: "expert" });
    expect(key && placeSetting(key, { role: "owner", band: "adult", capabilities: new Set() })).toBeUndefined();
  });

  test("uses adult preferences and the child cartoon default", async () => {
    const { client, row } = await owner();
    const kid = await child(client);
    const prefs = { ...defaultPrefs(), look: "film grain", richness: "rich" as const, useMyWordsExactly: true };
    personPrefsStore.write(row, prefs);
    const adultBrief = await briefFor(row, { surface: "image", words: "a cat", chosen: [] });
    expect(adultBrief.ok && adultBrief.brief.look.style).toMatchObject({ value: "film grain", source: "preference" });
    expect(adultBrief.ok && adultBrief.brief.mode).toMatchObject({ richness: "rich", useMyWordsExactly: true });
    personPrefsStore.write(kid, prefs);
    const childBrief = await briefFor(kid, { surface: "image", words: "a cat", chosen: [] });
    expect(childBrief.ok && childBrief.brief.look.style).toMatchObject({ value: "cartoon", source: "default", locked: true });
  });
});
