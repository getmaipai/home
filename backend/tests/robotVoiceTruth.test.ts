// What a robot says in is what Settings, Devices shows: one voice choice, used by speech and by both device routes.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { createHouseholdCompanion } from "@/lib/householdCompanions";
import { reloadPersonas } from "@/lib/persona";
import { companionLayersOf, robotCompanionOf } from "@/lib/robotCompanion";
import { setValue } from "@/lib/settings";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import type { PersonRow } from "@/types";

const moss = { display_name: "Moss", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", audience: "all", status: "ready", voice_id: "voice-mossmossmossmoss", examples: ["Hello there.", "Good to see you.", "Let me think."] } as const;

beforeEach(() => resetDb());

async function setup() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(row.id, "robot", "StackChan");
  const made = createHouseholdCompanion(moss as never, { display_name: row.displayName, person_id: row.id }, "all", { companion: { status: "ready", audience: "all" } });
  if (!made.ok) throw new Error(made.error);
  reloadPersonas();
  const scope = `device:${deviceId}`;
  await owner.put("/api/settings", { scope, key: "robot.controls", value: "adult" });
  await owner.put("/api/settings", { scope, key: "robot.companion.id", value: made.value.id });
  return { owner, row, deviceId, scope, companionId: made.value.id };
}

async function speakingOf(owner: TestClient, deviceId: string) {
  const single = (await (await owner.get(`/api/devices/${deviceId}/companion`)).json()) as { speaking: { voice_id: string; source: string; companion_name?: string } };
  const list = (await (await owner.get("/api/devices/robots")).json()) as Array<{ id: string; speaking?: { voice_id: string; source: string } }>;
  return { single: single.speaking, listed: list.find((d) => d.id === deviceId)?.speaking };
}

describe("a robot turn with an assigned companion and no voice of its own", () => {
  test("resolves that companion and its built-in voice", async () => {
    const { row, deviceId, companionId } = await setup();
    expect(robotCompanionOf(deviceId)?.id).toBe(companionId);
    const layers = companionLayersOf(deviceId, row, "adult");
    expect(layers.customization?.id).toBe(companionId);
    expect(layers.guise).toBe(false);
    expect(voiceForSpeech({ actor: row, deviceId })).toBe("voice-mossmossmossmoss");
  });
});

describe("what the device routes say the robot speaks with", () => {
  test("a companion's built-in voice shows as the companion's, in the single route and the list", async () => {
    const { owner, deviceId } = await setup();
    const { single, listed } = await speakingOf(owner, deviceId);
    expect(single).toMatchObject({ voice_id: "voice-mossmossmossmoss", source: "companion", companion_name: "Moss" });
    expect(listed).toMatchObject({ voice_id: "voice-mossmossmossmoss", source: "companion" });
  });

  test("a voice of the robot's own outranks the companion's, and both routes say so", async () => {
    const { owner, row, deviceId, scope } = await setup();
    expect(setValue(row, scope, "robot.voice.id", "voice-yyyyyyyyyyyyyyyy").ok).toBe(true);
    expect(voiceForSpeech({ actor: row, deviceId })).toBe("voice-yyyyyyyyyyyyyyyy");
    const { single, listed } = await speakingOf(owner, deviceId);
    expect(single).toMatchObject({ voice_id: "voice-yyyyyyyyyyyyyyyy", source: "robot" });
    expect(listed).toMatchObject({ voice_id: "voice-yyyyyyyyyyyyyyyy", source: "robot" });
  });
});
