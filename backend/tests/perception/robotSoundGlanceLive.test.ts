// PERCEPT-60: a robot's own microphone stream is listened to for sounds that are not speech, and a bark or a doorbell sends the robot a
// "glance_sound" command so it can look toward it. Driven through the real duplex session and deps with a stand-in classifier only.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue } from "@/lib/settings";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type DuplexMessage } from "@/lib/duplexSession";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

async function setup(ambient: "continual" | "none" = "continual") {
  const { TestClient } = await import("../client");
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Pip");
  expect(setValue(actor, `device:${deviceId}`, "device.ambient", ambient).ok).toBe(true);
  return { actor, deviceId };
}

/** Frames of silence for a few seconds, a second at a time so each window's classification can finish (it needs two windows in a row). */
async function feed(session: ReturnType<typeof createDuplexSession>, seconds = 4) {
  for (let sec = 0; sec < seconds; sec++) {
    for (let i = 0; i < 50; i++) session.audio(new Int16Array(320));
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function listen(ambient: "continual" | "none", classes: string[], bearingRad?: number) {
  const { actor, deviceId } = await setup(ambient);
  const sent: DuplexMessage[] = [];
  const deps = makeDuplexDeps(actor, undefined, deviceId, undefined, { classify: async () => ({ events: classes.map((c) => ({ class: c, score: 0.9 })) }) });
  const session = createDuplexSession(deps, (m) => sent.push(m));
  if (bearingRad !== undefined) session.direction(bearingRad);
  await feed(session);
  await new Promise((resolve) => setTimeout(resolve, 50));
  session.close();
  return sent;
}

const glances = (sent: DuplexMessage[]) => sent.filter((m) => typeof m === "object" && !(m instanceof Uint8Array) && (m as { name?: string }).name === "glance_sound");

test("a bark heard twice in a row on the robot's microphone sends one glance with the kind of sound", async () => {
  const sent = await listen("continual", ["dog_barking"], (130 * Math.PI) / 180);
  expect(glances(sent)).toEqual([{ type: "command", name: "glance_sound", kind: "dog_barking", yaw_deg: -40 }]);
});

test("without a bearing the command carries none, so the robot uses its own last direction", async () => {
  const sent = await listen("continual", ["doorbell"]);
  expect(glances(sent)).toEqual([{ type: "command", name: "glance_sound", kind: "doorbell" }]);
});

test("a television, music or running water is context and never makes the robot look", async () => {
  expect(glances(await listen("continual", ["music_tv", "water_running"]))).toEqual([]);
});

test("with household sounds off for this robot, nothing is listened for and nothing is sent", async () => {
  expect(glances(await listen("none", ["dog_barking"]))).toEqual([]);
});
