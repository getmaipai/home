// The memory rule for speech a bot heard (docs/design/bot-heard-memory-2027-01-01.md), driven through the real turn: runTurnNext() logs the
// turn, the memory judge reads it back from the database, and the record table says what was saved. The bot's person is signed in on every
// bot turn here, so it is the rule that refuses, not an unknown speaker.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { conversationTurns, episodes, memoryRecords, people } from "@/db/schema";
import { __resetHeardMemoryForTests, decideHeardMemory, heardMemoryFor, heardMemoryRefusal, noteHeardMemory, type HeardMemoryCues } from "@/lib/heardMemoryGate";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { remember } from "@/lib/memory";
import { judgeTurn } from "@/lib/memoryJudge";
import { __resetMediaDialogueForTests, holdMediaTitle } from "@/lib/perception/mediaDialogue";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetTurnActivityForTests } from "@/lib/turnActivity";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { startStackFixture, useDefaultScriptedStack } from "./stackFixture";

const BOT = "bot-heard-memory-test";
let fixture: ReturnType<typeof startStackFixture> | null = null;
let embeddings: { stop(): Promise<void> } | null = null;
let chat: { stop(): Promise<void> } | null = null;

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
  __resetHeardMemoryForTests();
  __resetMediaDialogueForTests();
  useDefaultScriptedStack();
});

afterEach(async () => {
  fixture?.stop();
  fixture = null;
  await embeddings?.stop();
  embeddings = null;
  await chat?.stop();
  chat = null;
  __resetStackEngineForTests();
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

async function sage(): Promise<PersonRow> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}

/** One real turn, then the real judge over the row it logged. The judge's model is scripted to find one preference in the line. */
async function turnThenJudge(actor: PersonRow, surface: "robot" | "chat", text: string, quote: string, cues?: Omit<HeardMemoryCues, "contentIdentified">): Promise<{ saved: string[]; judgeStatus: string | null; turnId: string; reply: string }> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Good to know." });
  chat = stub;
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const result = await runTurnNext(actor, surface, text, surface === "robot"
    ? { spoken: true, speakerEvidence: { person: actor.id, basis: "signed_in", level: "confirmed" }, ...(cues ? { heardMemory: await heardMemoryFor(cues, BOT) } : {}) }
    : {});
  if (!result.ok) throw new Error(`the turn failed: ${JSON.stringify(result)}`);
  const turnId = result.value.turn_id;
  const row = db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()!;
  const embed = startStubLlmServer(0);
  embeddings = embed;
  fixture = startStackFixture({
    "POST /v1/chat/completions": async (req) => {
      const request = await req.json() as ChatCompletionRequest;
      const schema = request.response_format?.type === "json_schema" ? request.response_format.json_schema.name : undefined;
      const value = schema === "memory_extraction" ? { facts: [{ text: `Sage loves ${quote}`, quote, category: "preference", scope: "person", importance: 0.7 }] } : schema === "memory_dedupe" ? { action: "ADD" } : { text: "" };
      return Response.json({ model: "scripted-judge", choices: [{ message: { role: "assistant", content: JSON.stringify(value) } }] });
    },
    "POST /v1/embeddings": async (req) => fetch(`${embed.url}/v1/embeddings`, { method: "POST", headers: req.headers, body: await req.arrayBuffer() }),
  });
  __setStackClientForTests(fixture.client);
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __resetTurnActivityForTests(); // the judge waits for an idle hub; the turn above just ran
  await judgeTurn(row);
  const saved = db.select().from(memoryRecords).where(eq(memoryRecords.source, turnId)).all().map((record) => record.text);
  return { saved, judgeStatus: db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()!.judgeStatus, turnId, reply: result.value.reply.text };
}

describe("the rule itself", () => {
  test("a face at the voice saves; a screen, the name alone and the words alone do not", () => {
    expect(decideHeardMemory({ faceAtVoice: true })).toEqual({ allow: true, reason: "face_at_voice" });
    expect(decideHeardMemory({ faceAtVoice: true, source: "screen" })).toEqual({ allow: true, reason: "face_at_voice" });
    expect(decideHeardMemory({ source: "screen", nameAddressed: true, knownVoice: true, contentIdentified: true })).toEqual({ allow: false, reason: "source_screen" });
    expect(decideHeardMemory({ source: "own_voice", faceAtVoice: true })).toEqual({ allow: false, reason: "own_voice" });
    expect(decideHeardMemory({ nameAddressed: true })).toEqual({ allow: false, reason: "name_alone" });
    expect(decideHeardMemory({ source: "person" })).toEqual({ allow: false, reason: "no_evidence" });
    expect(decideHeardMemory({})).toEqual({ allow: false, reason: "no_evidence" });
  });

  test("the name counts with one more cue, and no cue counts without the name", () => {
    expect(decideHeardMemory({ nameAddressed: true, knownVoice: true })).toEqual({ allow: true, reason: "name_and_voice" });
    expect(decideHeardMemory({ nameAddressed: true, wakeDirection: true })).toEqual({ allow: true, reason: "name_and_wake" });
    expect(decideHeardMemory({ nameAddressed: true, contentIdentified: true })).toEqual({ allow: true, reason: "name_and_content" });
    expect(decideHeardMemory({ knownVoice: true, wakeDirection: true, contentIdentified: true }).allow).toBe(false);
  });
});

describe("a bot turn through the real turn and the real judge", () => {
  test("television speech with no face saves nothing, and the bot still answers", async () => {
    const actor = await sage();
    const out = await turnThenJudge(actor, "robot", "I love pineapple pizza more than anything", "pineapple pizza", { source: "screen" });
    expect(out.reply).not.toBe("");
    expect(out.saved).toEqual([]);
    expect(out.judgeStatus).toBe("skipped");
    expect(heardMemoryRefusal(out.turnId)).toBe("source_screen");
    // The line stays in the transcript, and is never recalled later as something the household said.
    expect(db.select().from(episodes).where(eq(episodes.turnId, out.turnId)).all()).toEqual([]);
  });

  test("the bot's name plus an identified title saves the preference", async () => {
    const actor = await sage();
    holdMediaTitle(BOT, "The Long Harbor", "title");
    const out = await turnThenJudge(actor, "robot", "Rivet, I love this movie", "this movie", { nameAddressed: true });
    expect(out.saved).toEqual(["Sage loves this movie"]);
    expect(heardMemoryRefusal(out.turnId)).toBeNull();
  });

  test("the bot's name alone saves nothing", async () => {
    const actor = await sage();
    const out = await turnThenJudge(actor, "robot", "Rivet, I love this movie", "this movie", { nameAddressed: true });
    expect(out.saved).toEqual([]);
    expect(out.judgeStatus).toBe("skipped");
    expect(heardMemoryRefusal(out.turnId)).toBe("name_alone");
  });

  test("a face at the voice saves", async () => {
    const actor = await sage();
    const out = await turnThenJudge(actor, "robot", "I love pineapple pizza more than anything", "pineapple pizza", { faceAtVoice: true });
    expect(out.saved).toEqual(["Sage loves pineapple pizza"]);
    expect(db.select().from(episodes).where(eq(episodes.turnId, out.turnId)).all().length).toBeGreaterThan(0);
  });

  test("a bot turn that arrives with no verdict at all saves nothing", async () => {
    const actor = await sage();
    const out = await turnThenJudge(actor, "robot", "I love pineapple pizza more than anything", "pineapple pizza");
    expect(out.saved).toEqual([]);
    expect(heardMemoryRefusal(out.turnId)).toBe("no_evidence");
  });

  test("a typed chat turn saves as before", async () => {
    const actor = await sage();
    const out = await turnThenJudge(actor, "chat", "I love pineapple pizza more than anything", "pineapple pizza");
    expect(out.saved).toEqual(["Sage loves pineapple pizza"]);
    expect(heardMemoryRefusal(out.turnId)).toBeNull();
  });
});

describe("the write itself", () => {
  test("a memory written for a refused turn is refused with a line that says what to do; any other write goes through", async () => {
    const actor = await sage();
    noteHeardMemory("turn-refused", { allow: false, reason: "source_screen" });
    const fact = { text: "Sage loves pineapple pizza", category: "preference", tier: "durable", scope: "person", person: actor.id, importance: 0.5 } as const;
    const refused = remember(actor, { ...fact, source: "turn-refused" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toContain("could not tell that a person in the room said it");
    expect(remember(actor, { ...fact, source: "turn-typed" }).ok).toBe(true);
  });
});
