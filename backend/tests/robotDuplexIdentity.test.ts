import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue } from "@/lib/settings";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const result: string[] = [];
  for await (const item of iterable) result.push(item);
  return result;
}

async function setup(kind: "robot" | "pod") {
  const { TestClient } = await import("./client");
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "StackChan");
  if (kind === "pod") db.update(devices).set({ kind: "pod" }).where(eq(devices.id, deviceId)).run();
  if (kind === "robot") expect(setValue(actor, `device:${deviceId}`, "robot.voice.id", "voice-abcdefghijklmnop").ok).toBe(true);
  return { actor, deviceId };
}

describe("full-duplex robot identity", () => {
  test("passes robot identity to the turn and resolves its voice when each sentence is synthesized", async () => {
    const { actor, deviceId } = await setup("robot");
    const calls: unknown[][] = [];
    let passedVoice: string | undefined;
    const deps = makeDuplexDeps(actor, ((...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ ok: true, kind: "immediate", value: { reply: { text: "Hello." }, conversation_id: "conv" } });
    }) as never, deviceId, (async (_text: string, voiceId?: string) => {
      passedVoice = voiceId;
      return { ok: false } as never;
    }) as never);
    await collect(deps.reply("Hi", []));
    expect(calls[0]?.[3]).toMatchObject({ deviceId, robotName: "StackChan" });
    // The speech engine is called when a sentence is requested, resolving the configured voice then.
    const frames = await deps.synthesize("Hello.") as AsyncIterable<Int16Array>;
    try { await frames[Symbol.asyncIterator]().next(); } catch { /* unavailable fake result is sufficient to capture the call */ }
    expect(passedVoice).toBe("voice-abcdefghijklmnop");
  });

  test("non-robot device sessions pass no robot identity or voice override", async () => {
    const { actor, deviceId } = await setup("pod");
    const calls: unknown[][] = [];
    let synthVoice: string | undefined;
    const deps = makeDuplexDeps(actor, ((...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ ok: true, kind: "immediate", value: { reply: { text: "Hello." }, conversation_id: "conv" } });
    }) as never, deviceId, (async (_text: string, voiceId?: string) => {
      synthVoice = voiceId;
      return { ok: false } as never;
    }) as never);
    await collect(deps.reply("Hi", []));
    // The turn options carry other fields too (what may be saved from what was heard); this test pins only that no robot identity is passed.
    const options = calls[0]?.[3] as Record<string, unknown>;
    expect(options).toMatchObject({ spoken: true });
    expect(options.deviceId).toBeUndefined();
    expect(options.robotName).toBeUndefined();
    const frames = await deps.synthesize("Hello.") as AsyncIterable<Int16Array>;
    try { await frames[Symbol.asyncIterator]().next(); } catch { /* unavailable fake result */ }
    expect(synthVoice).toBeUndefined();
  });
});
