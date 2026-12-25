// REPLY-EXPECTED-01, the path with no reply of Home's own: the robot says an announce line by itself, then tells Home what it said
// (`said`, in the hello or as its own message). Driven over the real duplex socket with the real deps and the real addressed gate.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import { REPLY_WINDOW_S } from "@/lib/robotReplyExpected";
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

const ANSWER = "yes we are all coming down in a minute just let me find my other shoe first";

/** Opens the socket with `first` messages, says one line with no name, and returns what reached the turn and what Home sent. */
async function afterTheRobotSaid(first: Record<string, unknown>[]): Promise<{ turns: string[]; listens: unknown[] }> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Good." } } };
  }) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId, undefined, { judge: async () => null });
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => next.splice(0) };
  deps.synthesize = () => new Int16Array(9600);
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  for (const message of first) socket.message(JSON.stringify(message));
  const finals = () => sent.filter((m) => typeof m === "string" && m.includes('"transcript"') && m.includes('"role":"user"')).length;
  next = [{ type: "final", text: ANSWER }];
  socket.message(new ArrayBuffer(640));
  for (let i = 0; i < 150 && finals() < 1 && turns.length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  for (let i = 0; i < 10; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 10)); }
  socket.close();
  const listens = sent.filter((m): m is string => typeof m === "string" && m.includes('"listen"')).map((m) => JSON.parse(m));
  return { turns, listens };
}

describe("the robot said a line by itself, then a person spoke with no name", () => {
  test("a question in the hello: the robot is told to listen and the answer reaches the turn", async () => {
    const { turns, listens } = await afterTheRobotSaid([{ type: "hello", endpoint: "local", device: "Reachy", said: "Dinner is ready. Are you coming?" }]);
    expect(listens).toEqual([{ type: "listen", reason: "reply_expected", seconds: REPLY_WINDOW_S }]);
    expect(turns).toEqual([ANSWER]);
  });

  test("a question reported during the call works the same way", async () => {
    const { turns, listens } = await afterTheRobotSaid([{ type: "hello", endpoint: "local", device: "Reachy" }, { type: "said", text: "Dinner is ready. Are you coming?" }]);
    expect(listens.length).toBe(1);
    expect(turns).toEqual([ANSWER]);
  });

  test("a statement opens nothing: no listen message, and the same line is not answered", async () => {
    const { turns, listens } = await afterTheRobotSaid([{ type: "hello", endpoint: "local", device: "Reachy", said: "Dinner is ready." }]);
    expect(listens).toEqual([]);
    expect(turns).toEqual([]);
  });

  test("with nothing said, the same line is not answered", async () => {
    expect((await afterTheRobotSaid([{ type: "hello", endpoint: "local", device: "Reachy" }])).turns).toEqual([]);
  });
});
