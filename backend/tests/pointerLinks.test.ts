// PEOPLE-LINK-01: a person's chosen companion is always a link, so it shows under their name.
import { installExplicitCompanions, removeExplicitCompanions } from "./explicitCompanions";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getPersonSettingValue, setValue } from "@/lib/settings";
import { isLinkId, linkOf, readLink } from "@/lib/householdCompanions";
import { seedBundledSynths } from "@/lib/bundledSynthsMigration";
import { migratePointersToLinks } from "@/lib/pointerLinksMigration";
import { robotLinkChoices } from "@/lib/robotLinkChoices";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());
beforeAll(installExplicitCompanions);
afterAll(removeExplicitCompanions);

async function owner() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  seedBundledSynths({ apply: true });
  return { client, row };
}

describe("a person's companion is a link", () => {
  test("a pointer that names a synth becomes a link and the pointer moves; a dry run changes nothing", async () => {
    const { row } = await owner();
    expect(setValue(row, `person:${row.id}`, "persona.active_id", "rivet").ok).toBe(true);
    const plan = migratePointersToLinks();
    expect(plan.lines.find((l) => l.person_id === row.id)).toMatchObject({ action: "converted", from: "rivet" });
    expect(getPersonSettingValue(row, "persona.active_id")).toBe("rivet");
    const done = migratePointersToLinks({ apply: true });
    const line = done.lines.find((l) => l.person_id === row.id)!;
    expect(line).toMatchObject({ action: "converted", from: "rivet" });
    expect(isLinkId(line.to!)).toBe(true);
    expect(readLink(line.to!)?.synth_id).toBe("rivet");
    expect(getPersonSettingValue(row, "persona.active_id")).toBe(line.to);
    expect(robotLinkChoices(row, "adult").map((c) => c.id)).toContain(line.to!);
  });
  test("a second run changes nothing and a person with no pointer shows nothing", async () => {
    const { row } = await owner();
    expect(robotLinkChoices(row, "adult")).toEqual([]);
    expect(setValue(row, `person:${row.id}`, "persona.active_id", "tessa").ok).toBe(true);
    migratePointersToLinks({ apply: true });
    const again = migratePointersToLinks({ apply: true });
    expect(again.lines.every((l) => l.action === "kept")).toBe(true);
    expect(linkOf(row.id, "tessa")).not.toBeNull();
  });
  test("Set as my default on a synth makes a link and points at it", async () => {
    const { client, row } = await owner();
    const res = await client.put("/api/companions/buddy/default", {});
    expect(res.status).toBe(200);
    const pointer = getPersonSettingValue(row, "persona.active_id") as string;
    expect(isLinkId(pointer)).toBe(true);
    expect(readLink(pointer)?.synth_id).toBe("buddy");
    expect(((await res.json()) as { default_id: string }).default_id).toBe(pointer);
  });
});
