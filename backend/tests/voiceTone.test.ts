import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { voiceMatchSessionKey } from "@/lib/voiceMatchVerdict";
import { isWhisperMode, isWhisperTurn, __resetWhisperTurnsForTests } from "@/lib/whisperTurns";
import { listenForVoiceTone, takeVoiceTone, voiceToneFor, __resetVoiceToneForTests } from "@/lib/voiceToneHeard";

let people: BenchPeople;
const clip = new Float32Array(1600);
const heard = (effort: "whisper" | "normal") => ({ voiceTone: async () => ({ data: { cues: [], effort }, identity: {} }) }) as never;

beforeEach(async () => {
  await __drainBackgroundWorkForTests();
  resetDb();
  useDefaultScriptedStack();
  __resetVoiceToneForTests();
  __resetWhisperTurnsForTests();
  people = createBenchPeople();
});

afterEach(async () => {
  await __drainBackgroundWorkForTests();
  __resetStackEngineForTests();
  useDefaultScriptedStack();
});

describe("HUM-44 voice tone in the turn", () => {
  test("the setting is off by default", () => {
    expect(getHouseholdSettingValue("voice.tone_hints")).toBe(false);
  });

  test("an answer that arrives after its turn began is dropped", async () => {
    let answer!: () => void;
    const slow = { voiceTone: () => new Promise((resolve) => { answer = () => resolve({ data: { cues: [{ cue: "sigh", score: 0.9 }], effort: "normal" }, identity: {} }); }) } as never;
    const listening = listenForVoiceTone("s", clip, 16_000, slow);
    expect(takeVoiceTone("s", Date.now())).toBeNull();
    answer();
    await listening;
    expect(voiceToneFor("s", Date.now())).toBeNull();
  });

  test("a failed engine call leaves nothing behind", async () => {
    await listenForVoiceTone("s", clip, 16_000, { voiceTone: async () => { throw new Error("no"); } } as never);
    expect(voiceToneFor("s", Date.now())).toBeNull();
  });

  test("a whispered line whispers that reply only, once, and is not stored", async () => {
    const key = voiceMatchSessionKey("session-1", people.owner.id);
    await listenForVoiceTone(key, clip, 16_000, heard("whisper"));
    const result = await runTurnNext(people.owner, "chat", "good night", { voiceMatchSessionId: "session-1" });
    await __drainBackgroundWorkForTests();
    if (!("value" in result) || !result.value) throw new Error(JSON.stringify(result));
    const turnId = db.select().from(conversationTurns).all().at(-1)!.id;
    expect(isWhisperTurn(turnId)).toBe(true);
    expect(isWhisperMode(people.owner.id, result.value.conversation_id)).toBe(false);
    expect(voiceToneFor(key, Date.now())).toBeNull();
    const tables = db.$client.query("select name from sqlite_master where type = 'table'").all() as { name: string }[];
    // The scripted engine echoes its prompt as the reply, which proves the line rode in. Apart from that echo
    // (and the copies of the reply in memory of the conversation) no column anywhere holds it.
    const columns = tables.flatMap(({ name }) => (db.$client.query(`select * from "${name}"`).all() as Record<string, unknown>[])
      .flatMap((row) => Object.entries(row).filter(([, value]) => String(value).includes("How their last line sounded")).map(([column]) => `${name}.${column}`)));
    expect(columns).toContain("conversation_turns.reply_text");
    expect(columns.filter((c) => c !== "conversation_turns.reply_text" && !c.startsWith("episodes") && !c.startsWith("conversation_turns_fts"))).toEqual([]);
  });
});
