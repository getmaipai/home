// COMPANION-PROMPT-01: a holding line for a warmed voice reaches the speech output with no synthesis call, with its leading silence trimmed;
// a voice that was never warmed (or another voice) falls back to live synthesis.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { collectFrames, holdingAudio, trimLeadingSilence } from "@/lib/duplexSpeech";
import { HOLDING_LINE_POOLS } from "@/lib/robotHoldingLine";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

/** A 16-bit mono WAV at 16 kHz: `lead` quiet samples then `tone` loud ones. */
function wav(lead: number, tone: number): Uint8Array {
  const n = lead + tone;
  const bytes = new Uint8Array(44 + n * 2);
  const v = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0); v.setUint32(4, 36 + n * 2, true); bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  bytes.set([100, 97, 116, 97], 36); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i < lead ? 0 : 12000, true);
  return bytes;
}

beforeEach(() => { resetDb(); holdingAudio.clear(); });

async function robot(): Promise<{ actor: PersonRow; deviceId: string }> {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  return { actor, deviceId: issueDeviceToken(actor.id, "robot", "Pip").deviceId };
}

describe("kept audio for holding lines", () => {
  test("trims the quiet lead-in but keeps the sound", () => {
    const out = trimLeadingSilence([new Int16Array(8000), new Int16Array(1600).fill(12000)]);
    expect(out.length).toBe(1);
    expect(out[0]!.length).toBeLessThan(2500);
    expect(out[0]!.length).toBeGreaterThan(1600);
    expect(out[0]![0]).toBe(0);
  });
  test("a warmed holding line is spoken with no synthesis call; an unwarmed sentence is synthesized live", async () => {
    const { actor, deviceId } = await robot();
    const calls: string[] = [];
    const synth = (async (text: string) => { calls.push(text); return { ok: true, value: { stream: new Response(wav(6400, 3200)).body!, contentType: "audio/wav" } }; }) as never;
    const deps = makeDuplexDeps(actor, undefined, deviceId, synth);
    await deps.warmHolding!();
    const pool = Object.values(HOLDING_LINE_POOLS).flat();
    const warmed = calls.slice();
    expect(warmed.length).toBeGreaterThan(0);
    expect(warmed.every((line) => pool.includes(line))).toBe(true);
    expect(holdingAudio.size()).toBe(warmed.length);
    calls.length = 0;
    const frames = await collectFrames(deps.synthesize(warmed[0]!) as never);
    expect(calls).toEqual([]);
    const total = frames.reduce((n, f) => n + f.length, 0);
    expect(total).toBeLessThan(3200 + 800);
    expect(total).toBeGreaterThan(1000);
    await collectFrames(deps.synthesize("That sounds like a long day.") as never);
    expect(calls).toEqual(["That sounds like a long day."]);
  });
  test("a second warm costs nothing, and a failing engine leaves the lines to live synthesis", async () => {
    const { actor, deviceId } = await robot();
    let n = 0;
    const ok = (async () => { n++; return { ok: true, value: { stream: new Response(wav(1600, 1600)).body!, contentType: "audio/wav" } }; }) as never;
    const deps = makeDuplexDeps(actor, undefined, deviceId, ok);
    await deps.warmHolding!();
    const first = n;
    await deps.warmHolding!();
    expect(n).toBe(first);
    holdingAudio.clear();
    const bad = makeDuplexDeps(actor, undefined, deviceId, (async () => ({ ok: false })) as never);
    await bad.warmHolding!();
    expect(holdingAudio.size()).toBe(0);
  });
});
