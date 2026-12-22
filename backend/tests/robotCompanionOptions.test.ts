// BOT-COMPANION-01 (docs/design/bundled-synths-and-bots-2026-12-22.md): a robot's companion is a person's companion or a plain synth, for everyone.
import { installExplicitCompanions, removeExplicitCompanions } from "./explicitCompanions";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { companionLayersOf, robotCompanionIsPlainSynth, robotCompanionOf } from "@/lib/robotCompanion";
import { robotMemoryOff } from "@/lib/turnMachine/speaker";
import { robotLinkChoices, robotLinkProblem } from "@/lib/robotLinkChoices";
import { chooseSynth, getSynth } from "@/lib/synths";
import { setValue } from "@/lib/settings";
import { sqlite } from "@/db";
import { recall, list as listMemory } from "@/lib/memory";
import { nextHlc } from "@/lib/hlc";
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

const guestOf = (row: PersonRow): PersonRow => ({ ...row, id: "person-guest01", role: "guest" } as PersonRow);
const who = (deviceId: string, actor: PersonRow) => companionLayersOf(deviceId, actor, "adult").synth?.id;

describe("a robot's companion: a plain synth or a person's companion", () => {
  test("(b) a plain synth is the same for everyone: no switching to a person's link or pick", async () => {
    const { row, deviceId } = await setup("tessa");
    const rivet = link(row, "rivet"); link(row, "tessa");
    expect(setValue(row, `person:${row.id}`, "persona.active_id", rivet).ok).toBe(true);
    expect(who(deviceId, row)).toBe("tessa");
    expect(who(deviceId, guestOf(row))).toBe("tessa");
  });
  test("(a) a person's companion is the same for everyone, guests included", async () => {
    const { row, deviceId } = await setup("tessa");
    const mine = link(row, "rivet");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", mine).ok).toBe(true);
    expect(who(deviceId, row)).toBe(mine);
    expect(who(deviceId, guestOf(row))).toBe(mine);
  });
  test("a plain synth has no memories on the robot; a person's companion and a chat do", async () => {
    const { row, deviceId } = await setup("tessa");
    expect(robotCompanionIsPlainSynth(deviceId)).toBe(true);
    expect(robotMemoryOff({ surface: "robot", deviceId })).toBe(true);
    expect(robotMemoryOff({ surface: "chat", deviceId })).toBe(false);
    const mine = link(row, "rivet");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", mine).ok).toBe(true);
    expect(robotCompanionIsPlainSynth(deviceId)).toBe(false);
    expect(robotMemoryOff({ surface: "robot", deviceId })).toBe(false);
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", "").ok).toBe(true);
    expect(robotCompanionOf(deviceId)).toBeNull();
    expect(robotMemoryOff({ surface: "robot", deviceId })).toBe(false);
  });
  test("a person's companion on a robot: only its owner reads its memory; a guest or another person reads none", async () => {
    const { row, deviceId } = await setup("tessa");
    const mine = link(row, "rivet");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", mine).ok).toBe(true);
    expect(getSynth(row, mine)?.id).toBe(mine);
    expect(getSynth(guestOf(row), mine)).toBeNull();
    const other = { ...row, id: "person-other01", role: "adult" } as PersonRow;
    expect(getSynth(other, mine)).toBeNull();
  });
  test("memory written under a person's companion is read back for nobody but that person (read path, end to end)", async () => {
    const { row, deviceId } = await setup("tessa");
    const mine = link(row, "rivet");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", mine).ok).toBe(true);
    const now = new Date().toISOString();
    sqlite.query("INSERT INTO memory_records (id, record_kind, text, category, tier, status, scope, person, companion_id, source, importance, created_at, last_used_at, hlc) VALUES ('mem1-abc123','memory','Sage likes tea.','fact','durable','active','companion',NULL,?,'test',0.8,?,?,?)").run(mine, now, now, nextHlc());
    const other = { ...row, id: "person-other01", role: "adult" } as PersonRow;
    const seen = (actor: PersonRow) => listMemory(actor, { scope: "companion", companionId: mine }).length + recall(actor, "tea", { scope: "companion", companionId: mine, selfOnly: true, bumpUsage: false }).length;
    expect(seen(row)).toBeGreaterThan(0);
    expect(seen(other)).toBe(0);
    expect(seen(guestOf(row))).toBe(0);
  });
  test("a companion above the robot's controls reads as none", async () => {
    const { row, deviceId } = await setup("tessa", "adult");
    const adultLink = link(row, "zz-test-adult");
    expect(setValue(row, `device:${deviceId}`, "robot.companion.id", adultLink).ok).toBe(true);
    expect(robotCompanionOf(deviceId)?.id).toBe(adultLink);
    expect(setValue(row, `device:${deviceId}`, "robot.controls", "child").ok).toBe(true);
    expect(robotCompanionOf(deviceId)).toBeNull();
  });
  test("a seeded shipped synth works as a plain synth", async () => {
    const { deviceId } = await setup("tessa");
    seedBundledSynths({ apply: true });
    expect(robotCompanionOf(deviceId)?.id).toBe("tessa");
    expect(robotCompanionIsPlainSynth(deviceId)).toBe(true);
  });
  test("a link follows an edit made to a shipped synth", async () => {
    const { row } = await setup("tessa");
    seedBundledSynths({ apply: true });
    const rivet = link(row, "rivet");
    expect(updateHouseholdCompanion("rivet", { tagline: "Edited at home" }).ok).toBe(true);
    expect(getHouseholdCompanion(rivet)?.companion?.tagline).toBe("Edited at home");
  });
  test("the picker names the person; a link above the robot's controls is not offered", async () => {
    const { row } = await setup("tessa", "child");
    const mine = link(row, "rivet");
    const adultLink = link(row, "zz-test-adult");
    const ids = robotLinkChoices(row, "child").map((c) => c.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(adultLink);
    expect(robotLinkChoices(row, "child").find((c) => c.id === mine)?.label).toBe("Sage: Rivet");
    expect(robotLinkChoices(row, "child").find((c) => c.id === mine)).toMatchObject({ name: "Rivet", person: "Sage", person_id: row.id });
    expect(robotLinkProblem(row, mine)).toBeNull();
  });
});
