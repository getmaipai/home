// The owner's rule (2026-12-20): wake the robot, it chimes ready, and the first thing said after that is answered without its name.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import { setValue } from "@/lib/settings";
import { ROBOT_VISION_KEY } from "@/settings/robotVisionKeys";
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
async function say(hello: Record<string, unknown>, lines: string[], directions: (number | undefined)[] = [], look?: { settings: [string, unknown][]; frame?: boolean }): Promise<string[]> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  for (const [key, value] of look?.settings ?? []) expect(setValue(actor, `device:${robot.deviceId}`, key, value as never).ok).toBe(true);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Sure." } } };
  }) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId);
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => next.splice(0) };
  deps.synthesize = () => new Int16Array(9600); // 600 ms: a short reply a person has heard
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Reachy", ...hello }));
  if (look && look.frame !== false) socket.message(JSON.stringify({ type: "woke", woke: "stare" }));
  const finals = () => sent.filter((m) => typeof m === "string" && m.includes('"transcript"') && m.includes('"role":"user"')).length;
  for (const [index, text] of lines.entries()) {
    const rad = directions[index];
    if (rad !== undefined) socket.message(JSON.stringify({ type: "direction", rad }));
    next = [{ type: "final", text }];
    socket.message(new ArrayBuffer(640));
    for (let i = 0; i < 200 && finals() <= index; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(finals()).toBe(index + 1);
    // Play the reply out, so the next line comes after it and not over it.
    for (let i = 0; i < 25; i += 1) {
      socket.tick();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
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

// The owner's report (2026-12-20): the conversation stops after one reply; a follow-up without the name got no answer.
describe("a follow-up right after a reply", () => {
  const talk = ["what is the weather today", "and what about tomorrow"];

  test("is answered without the robot's name when the robot sent no direction", async () => {
    expect(await say({ woke: "wake_word" }, talk)).toEqual(talk);
  });

  test("is answered when only one of the two lines had a direction", async () => {
    expect(await say({ woke: "wake_word" }, talk, [undefined, 1.4])).toEqual(talk);
  });

  test("keeps going for a third line", async () => {
    const three = [...talk, "will it rain on Friday"];
    expect(await say({ woke: "wake_word" }, three)).toEqual(three);
  });

  // The floor (owner, 2027-01-02): after a wake no who-is-speaking rule refuses a line, so these three are answered.
  test("is answered from another place while the floor is open", async () => {
    expect(await say({ woke: "wake_word" }, talk, [1.0, 4.0])).toEqual(talk);
  });

  test("a wake word said straight ahead: inside the floor a television line to the side is answered too, and so is the person's", async () => {
    const lines = ["Tonight the council voted to close the old bridge for repairs", "what is the weather today"];
    const front = Math.PI / 2;
    expect(await say({ woke: "wake_word", wake_rad: front }, lines, [front + 0.6, front + 0.05])).toEqual(lines);
  });

  test("a long remark inside the floor is answered", async () => {
    const long = "so then she told me that the whole meeting had been moved again to some other day";
    expect(await say({ woke: "wake_word" }, [talk[0]!, long])).toEqual([talk[0]!, long]);
  });
});

// Look to wake: the robot says somebody held a look at it, in the middle of a conversation.
describe("a held look", () => {
  const line = ["what is the weather today"];

  test("counts as a wake when look to wake is on", async () => {
    expect(await say({}, line, [], { settings: [["robot.wake.stare", true]] })).toEqual(line);
  });

  test("counts by default", async () => {
    expect(await say({}, line, [], { settings: [] })).toEqual(line);
  });

  test("is ignored when look to wake is switched off", async () => {
    expect(await say({}, line, [], { settings: [["robot.wake.stare", false]] })).toEqual([]);
  });

  test("is ignored when the robot's camera is off", async () => {
    expect(await say({}, line, [], { settings: [["robot.wake.stare", true], [ROBOT_VISION_KEY, "none"]] })).toEqual([]);
  });
});

describe("a conversation a held look opened", () => {
  const line = ["what is the weather today"];

  test("takes its first line without the name when look to wake is on", async () => {
    expect(await say({ woke: "stare" }, line, [], { settings: [["robot.wake.stare", true]], frame: false })).toEqual(line);
  });

  test("is judged as usual when look to wake is switched off", async () => {
    expect(await say({ woke: "stare" }, line, [], { settings: [["robot.wake.stare", false]], frame: false })).toEqual([]);
  });
});
