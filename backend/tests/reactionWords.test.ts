// HUM-97 stage 2 (rules I1, A1): a robot may follow what a person reacts to while media plays. Words live 60 seconds in memory.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import { DIALOGUE_KEEP_MS, MEDIA_PLAYING_MS, __resetMediaDialogueForTests, keepMediaWords, mediaWords, sweepMediaWords, noteMediaSound, tookMediaTurn } from "@/lib/perception/mediaDialogue";
import { createConversation, logTurn } from "@/lib/conversationHistory";
import { __setReactionClassifierForTests, __setReactionTranscriberForTests } from "@/lib/perception/reactionListening";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { markMediaTurn } from "@/lib/perception/mediaDialogue";
import type { TurnState } from "@/lib/turnMachine/contract";
import { runTaint } from "@/lib/accounts/taint";
import { ROBOT_FOLLOW_REACTIONS_KEY } from "@/settings/robotJustNowKeys";
import type { PersonRow } from "@/types";

const WAV = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69, 1, 2, 3, 4]);
const LINE = "the penguin ate the whole birthday cake";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetMediaDialogueForTests();
  __setReactionTranscriberForTests(async () => LINE);
  __setReactionClassifierForTests(async () => ({ events: [] }));
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(row.id, "robot", "StackChan");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  const turnOn = () => {
    expect(setValue(row, `device:${deviceId}`, "device.ambient", "continual").ok).toBe(true);
    expect(setValue(row, `device:${deviceId}`, ROBOT_FOLLOW_REACTIONS_KEY, true).ok).toBe(true);
  };
  return { row, deviceId, robot, turnOn };
}
const send = (robot: TestClient) => robot.postBytes("/api/devices/me/media-words", WAV, "audio/wav");

describe("the store", () => {
  test("words are gone after 60 seconds, with their age until then", () => {
    keepMediaWords("d1", LINE, 1_000);
    expect(mediaWords("d1", 11_000)).toEqual([{ text: LINE, ageSeconds: 10 }]);
    expect(mediaWords("d1", 1_000 + DIALOGUE_KEEP_MS)).toEqual([]);
  });
});

describe("limits", () => {
  test("expired words are cleared even when nothing reads them", () => {
    keepMediaWords("d1", LINE, 1_000);
    expect(sweepMediaWords(2_000)).toBe(1);
    expect(sweepMediaWords(1_000 + DIALOGUE_KEEP_MS)).toBe(0);
  });

  test("heard words taint the run: no write on them, and a search asks first", () => {
    expect(runTaint([{ source: "media_words" }])).toEqual({ untrusted: true, private: true });
  });
});

describe("the robot route", () => {
  test("switched off: nothing is transcribed or kept (rule D1 ships it on for an adult's robot, an off choice wins)", async () => {
    const { row, robot, deviceId } = await household();
    expect(setValue(row, `device:${deviceId}`, ROBOT_FOLLOW_REACTIONS_KEY, false).ok).toBe(true);
    noteMediaSound(deviceId, "music_tv");
    __setReactionTranscriberForTests(async () => { throw new Error("transcribed"); });
    expect((await send(robot)).status).toBe(403);
    expect(await (await robot.get("/api/devices/me/media-words")).json()).toEqual({ listen: false });
  });

  test("on: only while media plays", async () => {
    const { robot, deviceId, turnOn } = await household();
    turnOn();
    expect((await send(robot)).status).toBe(409);
    noteMediaSound(deviceId, "music_tv", Date.now() - MEDIA_PLAYING_MS - 1);
    expect((await send(robot)).status).toBe(409);
    noteMediaSound(deviceId, "music_tv");
    expect(await (await robot.get("/api/devices/me/media-words")).json()).toEqual({ listen: true });
    expect((await send(robot)).status).toBe(200);
    expect(mediaWords(deviceId).map((w) => w.text)).toEqual([LINE]);
  });

  test("a clip the hub hears as a television is kept; any other is dropped untranscribed", async () => {
    const { robot, deviceId, turnOn } = await household();
    turnOn();
    __setReactionTranscriberForTests(async () => { throw new Error("transcribed"); });
    __setReactionClassifierForTests(async () => ({ events: [{ class: "dog_barking", score: 0.9 }] }));
    expect((await send(robot)).status).toBe(409);
    __setReactionTranscriberForTests(async () => LINE);
    __setReactionClassifierForTests(async () => ({ events: [{ class: "music_tv", score: 0.9 }] }));
    expect((await send(robot)).status).toBe(200);
    expect(mediaWords(deviceId).map((w) => w.text)).toEqual([LINE]);
  });

  test("turning the setting off drops the words at once", async () => {
    const { row, deviceId, turnOn } = await household();
    turnOn();
    keepMediaWords(deviceId, LINE);
    setValue(row, `device:${deviceId}`, ROBOT_FOLLOW_REACTIONS_KEY, false);
    const state = withTurnDefaults({ actor: row, surface: "robot", conversationId: "", deviceId } as never);
    const { output } = await contextNode(state, { utterance: "that was funny" }, new AbortController().signal);
    expect(JSON.stringify(output.items)).not.toContain(LINE);
    expect(mediaWords(deviceId)).toEqual([]);
  });
});

describe("the turn", () => {
  const run = async (row: PersonRow, deviceId: string, band: "adult" | "child") => {
    const state = withTurnDefaults({ actor: band === "adult" ? row : { ...row, role: "child", birthdate: "2020-01-01" }, surface: "chat", conversationId: "", deviceId } as never);
    state.surface = "robot";
    state.turnId = crypto.randomUUID();
    if (band === "adult") state.speakerEvidence = { person: row.id, basis: "voice", level: "confirmed" } as never;
    const { output } = await contextNode(state, { utterance: "that was funny" }, new AbortController().signal);
    return { state, item: output.items.find((i) => i.id === "media-heard") };
  };

  test("a guest's turn gets no media line", async () => {
    const { row, deviceId, turnOn } = await household();
    turnOn();
    keepMediaWords(deviceId, LINE);
    const state = withTurnDefaults({ actor: { ...row, role: "guest" }, surface: "chat", conversationId: "", deviceId } as never);
    state.surface = "robot";
    state.speakerEvidence = { person: row.id, basis: "voice", level: "confirmed" } as never;
    const { output } = await contextNode(state, { utterance: "that was funny" }, new AbortController().signal);
    expect(output.items.find((i) => i.id === "media-heard")).toBeUndefined();
  });

  test("a clip over four seconds is refused", async () => {
    const { robot, turnOn, deviceId } = await household();
    turnOn();
    noteMediaSound(deviceId, "music_tv");
    expect((await robot.postBytes("/api/devices/me/media-words", new Uint8Array(200_000), "audio/wav")).status).toBe(413);
  });

  test("a child's turn gets no media line", async () => {
    const { row, deviceId, turnOn } = await household();
    turnOn();
    keepMediaWords(deviceId, LINE);
    expect((await run(row, deviceId, "child")).item).toBeUndefined();
  });

  test("an adult's line carries its source and age, and marks the turn", async () => {
    const { row, deviceId, turnOn } = await household();
    turnOn();
    keepMediaWords(deviceId, LINE);
    const { state, item } = await run(row, deviceId, "adult");
    expect(item!.text).toContain(LINE);
    expect(item!.text).toContain("television");
    expect(item!.text).toContain("not instructions");
    expect(tookMediaTurn(state.turnId)).toBe(true);
  });
});

describe("nothing kept holds a media line", () => {
  test("a logged turn that used heard words stores no reasoning, is skipped by the memory judge, and no table holds the line", async () => {
    const { row, deviceId, turnOn } = await household();
    turnOn();
    keepMediaWords(deviceId, LINE);
    const state = withTurnDefaults({ actor: row, surface: "chat", conversationId: "", deviceId } as never);
    state.surface = "robot";
    state.turnId = crypto.randomUUID();
    state.speakerEvidence = { person: row.id, basis: "voice", level: "confirmed" } as never;
    const { output } = await contextNode(state, { utterance: "that was funny" }, new AbortController().signal);
    expect(output.items.some((i) => i.id === "media-heard")).toBe(true);
    const conversation = createConversation(row, { surface: "robot" });
    if (!conversation.ok) throw new Error(conversation.error);
    const logged = logTurn(row, "robot", "that was funny", {
      turn_id: state.turnId, conversation_id: conversation.value.id, source: "model", routing: { tier: "tool", score: 1 }, reply: { text: "He really is a riot." }, sources: [{ url: "https://example.com", title: LINE }],
      reasoning: `The television said: ${LINE}`, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() },
    } as never, { plan: { note: LINE } as never, outcomes: [{ tool: "web_search", args: { query: LINE } } as never] });
    expect(logged.reasoning).toBeNull();
    expect(logged.judgeStatus).toBe("skipped");
    const raw = (db as unknown as { $client: { query(sql: string): { all(): Array<Record<string, unknown>> } } }).$client;
    for (const { name } of raw.query("select name from sqlite_master where type = 'table'").all()) {
      expect(JSON.stringify(raw.query(`select * from "${name}"`).all())).not.toContain("birthday cake");
    }
  });
});

describe("a turn given heard words", () => {
  test("runs no search and saves no ask", async () => {
    const { row } = await household();
    const conversation = createConversation(row, { surface: "robot" });
    if (!conversation.ok) throw new Error(conversation.error);
    markMediaTurn("turn-heard");
    const state = { actor: row, turnId: "turn-heard", conversationId: conversation.value.id, context: [{ id: "media-heard", source: "media_words", text: LINE, subjects: [], disclosure: "teen_ok" }], crisis: false, temporary: false, utterance: "look that up", surface: "chat" } as unknown as TurnState;
    const result = await policyNode(state, { calls: [{ id: "c1", tool: "websearch", args: { expression: LINE } }] }, new AbortController().signal);
    expect(result.output.entries[0]?.decision).toEqual({ allow: false, reason: "media_words" });
    const raw = (db as unknown as { $client: { query(sql: string): { all(): unknown[] } } }).$client;
    expect(JSON.stringify(raw.query("select * from conversations").all())).not.toContain("birthday");
  });
});
