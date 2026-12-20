// The owner's rule (2026-12-20): wake the robot, it chimes ready, and the first thing said after that is answered without its name.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => {
  resetDb();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => __setStackClientForTests(null));

/** A robot with "Answer only when spoken to" on, talking over the real duplex socket. Returns the lines that reached the turn. */
async function say(hello: Record<string, unknown>, lines: string[]): Promise<string[]> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Sure." } } };
  }) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId);
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => next.splice(0) };
  deps.synthesize = () => new Int16Array(160);
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Reachy", ...hello }));
  const finals = () => sent.filter((m) => typeof m === "string" && m.includes('"transcript"')).length;
  for (const [index, text] of lines.entries()) {
    next = [{ type: "final", text }];
    socket.message(new ArrayBuffer(640));
    for (let i = 0; i < 200 && finals() <= index; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(finals()).toBe(index + 1);
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  socket.close();
  return turns;
}

describe("the first line after a wake", () => {
  for (const woke of ["wake_word", "antenna"]) {
    test(`is answered without the robot's name after a ${woke} wake`, async () => {
      expect(await say({ woke }, ["what is the weather today"])).toEqual(["what is the weather today"]);
    });
  }

  test("is judged as usual when nobody woke the robot", async () => {
    expect(await say({}, ["what is the weather today"])).toEqual([]);
  });

  test("an unknown wake value is not a wake", async () => {
    expect(await say({ woke: "notice" }, ["what is the weather today"])).toEqual([]);
  });

  test("is not spent on a bare wake phrase heard by itself", async () => {
    expect(await say({ woke: "wake_word" }, ["Hey Reachy.", "what is the weather today"])).toContainEqual(expect.stringContaining("what is the weather today"));
  });
});
