// When the speech model was not sure of the words, the robot turn is told to ask before acting on them.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import * as stack from "@/lib/stackEngine";
import { transcribeUtterance } from "@/lib/stt";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => resetDb());
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

/** Transcribes a clip whose words the model is this sure of, then runs the robot turn on them and answers what the chat model was sent. */
async function heardThenAsked(words: string, confidence: number | undefined): Promise<string> {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { deviceId } = issueDeviceToken(owner.id, "robot", "Rivet");
  const stubbed = spyOn(stack, "getStackClient").mockReturnValue({ transcribe: async () => ({ data: { text: words, ...(confidence === undefined ? {} : { text_confidence: confidence }) }, identity: {} }) } as never);
  const said = await transcribeUtterance(new Float32Array(16000), 16000);
  stubbed.mockRestore();
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const seen: ChatCompletionRequest[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    expect((await runTurnNext(owner, "robot", said, { deviceId })).ok).toBe(true);
    return JSON.stringify(seen.map((r) => r.messages));
  } finally { await stub.stop(); }
}

const ASK = "may have been misheard";

describe("a low-confidence transcript asks first (plan P38)", () => {
  test("unsure words tell the turn to confirm what was heard (plan P38)", async () => {
    expect(await heardThenAsked("my plants need water tomorrow, please sort it out", 0.4)).toContain(ASK);
  });
  test("clear words, and an engine that gives no score, change nothing (plan P38)", async () => {
    expect(await heardThenAsked("my plants need water tomorrow, please sort it out", 0.97)).not.toContain(ASK);
    resetDb();
    expect(await heardThenAsked("my plants need water on friday, please sort it out", undefined)).not.toContain(ASK);
  });
});
