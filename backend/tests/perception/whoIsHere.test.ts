// A face the robot does not know may be asked about, once, as a polite line inside a conversation a person opened; never unprompted.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { forgetFacesInView, noteUnnamedInView } from "@/lib/perception/faceInView";
import { __resetWhoIsHereForTests } from "@/lib/perception/askWhoIsHere";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

beforeEach(() => { resetDb(); __resetWhoIsHereForTests(); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const ASK = "you have not met";

async function setup() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { deviceId } = issueDeviceToken(owner.id, "robot", "Rivet");
  forgetFacesInView(deviceId);
  return { owner, deviceId };
}

async function turn(owner: PersonRow, deviceId: string, words: string, confirmed: boolean): Promise<string> {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const seen: ChatCompletionRequest[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    expect((await runTurnNext(owner, "robot", words, { deviceId, ...(confirmed ? { speakerEvidence: { person: owner.id, basis: "voice" as const, level: "confirmed" as const } } : {}) })).ok).toBe(true);
    return JSON.stringify(seen.map((r) => r.messages.at(-1))); // this turn only: earlier turns stay in the history
  } finally { await stub.stop(); }
}

describe("an unknown face prompts a polite who-is-this (plan P48)", () => {
  test("a confirmed adult's turn with one unnamed face in view may ask, once (plan P48)", async () => {
    const { owner, deviceId } = await setup();
    noteUnnamedInView(deviceId, "face-one", Date.now());
    expect(await turn(owner, deviceId, "my plants need water tomorrow, please sort it out", true)).toContain(ASK);
    expect(await turn(owner, deviceId, "and the kettle needs cleaning, please sort it out", true)).not.toContain(ASK);
  });
  test("an unrecognized voice, or nobody unknown in view, is never asked about (plan P48)", async () => {
    const { owner, deviceId } = await setup();
    expect(await turn(owner, deviceId, "my plants need water on friday, please sort it out", true)).not.toContain(ASK);
    noteUnnamedInView(deviceId, "face-two", Date.now());
    expect(await turn(owner, deviceId, "my plants need water on sunday, please sort it out", false)).not.toContain(ASK);
  });
});
