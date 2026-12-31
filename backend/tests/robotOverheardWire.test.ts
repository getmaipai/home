// OVERHEARD-01 wire: `{"type":"overheard","started_ms_ago":N,"ended_ms_ago":N}` then the clip as ordinary microphone frames, before live audio.
// Home takes (started - ended) ms of 16 kHz audio as the clip, treats it as the first utterance, and leaves every gate in place.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { OVERHEARD_ENABLED_KEY, OVERHEARD_WINDOW_KEY } from "@/settings/robotOverheardKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => {
  resetDb();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => __setStackClientForTests(null));

const FRAME = 640; // 20 ms of 16 kHz s16le
const judgeSays = (could: "yes" | "no" | "unsure"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: "none" });

/** A robot that was just woken (a look) and then sends an overheard clip. Returns what reached the turn, what the transcriber was fed, and what the robot was sent. */
async function overheard(options: { text: string; judge?: AddressedJudge; settings?: [string, unknown][]; message?: Record<string, unknown>; face?: boolean; frames?: number; liveFrames?: number }) {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  for (const [key, value] of options.settings ?? []) expect(setValue(actor, `device:${robot.deviceId}`, key, value as never).ok).toBe(true);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Sure." } } };
  }) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId, undefined, { judge: options.judge ?? judgeSays("yes") });
  let fed = 0;
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => { fed += 1; return next.splice(0); } };
  deps.synthesize = () => new Int16Array(9600);
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Reachy", woke: "wake_word" }));
  if (options.face) for (const sample of evidenceSamples("face")) socket.message(JSON.stringify({ type: "evidence", source: sample }));
  socket.message(JSON.stringify(options.message ?? { type: "overheard", started_ms_ago: 3000, ended_ms_ago: 1000 }));
  next = [{ type: "final", text: options.text }];
  const clipFrames = options.frames ?? 100; // 2000 ms
  for (let i = 0; i < clipFrames; i += 1) socket.message(new ArrayBuffer(FRAME));
  const fedForClip = fed;
  for (let i = 0; i < (options.liveFrames ?? 0); i += 1) socket.message(new ArrayBuffer(FRAME));
  for (let i = 0; i < 60; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 10)); }
  socket.close();
  return { turns, fedForClip, fed, sent, cues: sent.filter((m) => typeof m === "string" && m.includes('"cue"')) };
}

describe("the overheard message on the duplex socket", () => {
  test("the session-start message announces accepted source evidence versions", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const sent: unknown[] = [];
    const socket = createDuplexSocket(makeDuplexDeps(actor, undefined, undefined), { send: (data) => sent.push(data) });
    socket.message(JSON.stringify({ type: "hello" }));
    expect(sent).toContain(JSON.stringify({ type: "session_start", accepts: ["source_evidence_v2"] }));
    socket.close();
  });
  test("a clear question heard before the look is answered, though nobody said the robot's name", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?", face: true });
    expect(result.turns).toEqual(["Is it supposed to rain tomorrow?"]);
    expect(result.fedForClip).toBeGreaterThan(0);
  });

  test("talk that was not for the robot starts no turn and gets no spoken reply", async () => {
    const result = await overheard({ text: "I told him I would call.", judge: judgeSays("no"), face: true });
    expect(result.turns).toEqual([]);
    expect(result.sent.filter((m) => m instanceof ArrayBuffer).length).toBe(0);
  });

  test("a murmur from a voice nobody matched is dropped (the ask is for a matched adult: see robotOverheard.test.ts)", async () => {
    const result = await overheard({ text: "Hmm, the thing.", judge: judgeSays("unsure"), face: true });
    expect(result.turns).toEqual([]);
    expect(result.cues).toEqual([]);
  });

  test("an unknown voice with nobody seen at it is asked about, never answered straight off", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?" });
    expect(result.turns).toEqual([]);
    expect(result.cues.some((m) => String(m).includes('"offer"'))).toBe(true);
  });

  test("with robot.overheard.enabled off the message is ignored and its frames never reach the transcriber", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?", face: true, settings: [[OVERHEARD_ENABLED_KEY, false]] });
    expect(result.turns).toEqual([]);
    expect(result.fed).toBe(0);
  });

  test("speech that ended longer ago than the window is ignored", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?", face: true, settings: [[OVERHEARD_WINDOW_KEY, 2]], message: { type: "overheard", started_ms_ago: 6000, ended_ms_ago: 3000 }, frames: 150 });
    expect(result.turns).toEqual([]);
    expect(result.fed).toBe(0);
  });

  test("an unreadable message is ignored", async () => {
    for (const message of [{ type: "overheard" }, { type: "overheard", started_ms_ago: "a", ended_ms_ago: 1 }, { type: "overheard", started_ms_ago: 1000, ended_ms_ago: 2000 }, { type: "overheard", started_ms_ago: 20000, ended_ms_ago: 1000 }]) {
      resetDb();
      expect((await overheard({ text: "Is it supposed to rain tomorrow?", face: true, message, frames: 0 })).turns).toEqual([]);
    }
  });

  test("with the address gate off the clip is not taken (nothing could judge it)", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?", face: true, settings: [[ROBOT_ADDRESSED_KEY, false]] });
    expect(result.turns).toEqual([]);
    expect(result.fed).toBe(0);
  });

  test("audio after the clip is live audio again", async () => {
    const result = await overheard({ text: "Is it supposed to rain tomorrow?", face: true, liveFrames: 10 });
    expect(result.fed).toBeGreaterThan(result.fedForClip);
  });
});

describe("every message the robot may send is on the record", () => {
  test("voiceDuplex.ts handles only message types the wire decision names", () => {
    const root = resolve(import.meta.dir, "../..");
    const route = readFileSync(resolve(root, "backend/src/routes/voiceDuplex.ts"), "utf8");
    const doc = readFileSync(resolve(root, "docs/design/duplex-wire-messages.md"), "utf8");
    const types = [...route.matchAll(/record\.type === "([^"]+)"/g)].map((match) => match[1]);
    expect(types).toContain("overheard");
    for (const type of new Set(types)) expect(doc, `wire decision must name the robot message \`${type}\``).toContain("`" + type + "`");
  });
});
