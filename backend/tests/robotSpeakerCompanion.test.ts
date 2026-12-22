// BOT-SPEAKER-01 (docs/design/bundled-synths-and-bots-2026-12-22.md): a robot speaks as the recognized person's own companion.
import { installExplicitCompanions, removeExplicitCompanions } from "./explicitCompanions";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { companionForSpeaker, speakerRecognized } from "@/lib/robotCompanion";
import { robotLinkChoices, robotLinkProblem } from "@/lib/robotLinkChoices";
import { chooseSynth, getSynth } from "@/lib/synths";
import { setValue } from "@/lib/settings";
import { getHouseholdCompanion, updateHouseholdCompanion } from "@/lib/householdCompanions";
import { seedBundledSynths } from "@/lib/bundledSynthsMigration";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());
beforeAll(installExplicitCompanions);
afterAll(removeExplicitCompanions);

async function setup(robotDefault: string, controls: "child" | "teen" | "adult" = "adult") {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(row.id, "robot", "StackChan");
  expect(setValue(row, `device:${deviceId}`, "robot.controls", controls).ok).toBe(true);
  expect(setValue(row, `device:${deviceId}`, "robot.companion.id", robotDefault).ok).toBe(true);
  return { row, deviceId };
}
const link = (row: PersonRow, synth: string): string => { const made = chooseSynth(row, synth); if (!made.ok) throw new Error(made.error); return made.value.id; };

describe("a robot speaks as the person", () => {
  test("guests and unrecognized speakers get the robot's default synth", async () => {
    const { row, deviceId } = await setup("tessa");
    link(row, "tessa");
    expect(companionForSpeaker(deviceId, row, "adult", false)?.id).toBe("tessa");
    expect(companionForSpeaker(deviceId, { ...row, role: "guest" } as PersonRow, "adult", true)?.id).toBe("tessa");
  });
  test("a recognized person with no pick and no link hears the default", async () => {
    const { row, deviceId } = await setup("tessa");
    expect(companionForSpeaker(deviceId, row, "adult", true)?.id).toBe("tessa");
  });
  test("their own chosen companion beats the default; their link to the default synth beats their pick", async () => {
    const { row, deviceId } = await setup("tessa");
    const rivet = link(row, "rivet");
    expect(setValue(row, `person:${row.id}`, "persona.active_id", rivet).ok).toBe(true);
    expect(companionForSpeaker(deviceId, row, "adult", true)?.id).toBe(rivet);
    expect(companionForSpeaker(deviceId, row, "adult", false)?.id).toBe("tessa");
    const tessa = link(row, "tessa");
    expect(companionForSpeaker(deviceId, row, "adult", true)?.id).toBe(tessa);
  });
  test("a companion above the stricter band falls back to the default", async () => {
    const { row, deviceId } = await setup("tessa", "child");
    const adultLink = link(row, "zz-test-adult");
    expect(setValue(row, `person:${row.id}`, "persona.active_id", adultLink).ok).toBe(true);
    expect(companionForSpeaker(deviceId, row, "adult", true)?.id).toBe("tessa");
  });
  test("a seeded shipped synth works the same as the package it came from", async () => {
    const { row, deviceId } = await setup("tessa");
    seedBundledSynths({ apply: true });
    const rivet = link(row, "rivet");
    expect(setValue(row, `person:${row.id}`, "persona.active_id", rivet).ok).toBe(true);
    expect(companionForSpeaker(deviceId, row, "adult", true)?.id).toBe(rivet);
  });
  test("a link to a shipped synth follows an edit made to that synth", async () => {
    const { row } = await setup("tessa");
    seedBundledSynths({ apply: true });
    const rivet = link(row, "rivet");
    expect(updateHouseholdCompanion("rivet", { tagline: "Edited at home" }).ok).toBe(true);
    expect(getHouseholdCompanion(rivet)?.companion?.tagline).toBe("Edited at home");
  });
  test("a robot set to a person's own companion speaks as it for everyone, and only that person opens its memories", async () => {
    const { row, deviceId } = await setup("tessa");
    const mine = link(row, "rivet");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", mine).ok).toBe(true);
    expect(companionForSpeaker(deviceId, { ...row, role: "guest" } as PersonRow, "adult", true)?.id).toBe(mine);
    expect(companionForSpeaker(deviceId, row, "adult", false)?.id).toBe(mine);
    const guest = { ...row, id: "person-guest01", role: "guest" } as PersonRow;
    expect(getSynth(guest, mine)).toBeNull();
    expect(getSynth(row, mine)?.id).toBe(mine);
  });
  test("the picker names the person; a link above the robot's controls is not offered", async () => {
    const { row } = await setup("tessa", "child");
    const mine = link(row, "rivet");
    const adultLink = link(row, "zz-test-adult");
    const ids = robotLinkChoices(row, "child").map((c) => c.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(adultLink);
    expect(robotLinkChoices(row, "child").find((c) => c.id === mine)?.label).toBe("Rivet (Sage's)");
    expect(robotLinkProblem(row, mine)).toBeNull();
  });
  test("only confirmed evidence for this person counts as recognized", () => {
    const person = { id: "person-abc123", role: "adult" } as PersonRow;
    expect(speakerRecognized({ person: person.id, level: "confirmed" }, person)).toBe(true);
    expect(speakerRecognized({ person: person.id, level: "tentative" }, person)).toBe(false);
    expect(speakerRecognized({ person: "person-other1", level: "confirmed" }, person)).toBe(false);
    expect(speakerRecognized(null, person)).toBe(false);
  });
});
