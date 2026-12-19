// DRAFT-OFFER-01: found on the dev hub. With no mail account, a reply claimed it had saved a draft that did not exist and nothing checked it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, startRecordingProxy } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __setClaimJudgeForTests } from "@/lib/turnMachine/nodes/answer";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { isolateQueueProvidersForTests } from "@/lib/jobs/householdQueue";

let restore: () => void = () => undefined;
beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetLlmSupervisorForTests();
  restore = isolateQueueProvidersForTests();
});
afterEach(() => {
  __setClaimJudgeForTests(undefined);
  restore();
  __resetLlmSupervisorForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

test("a reply that claims a saved draft with no mail account is corrected, and keeps the wording", async () => {
  const people = createBenchPeople();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  __setClaimJudgeForTests(async () => JSON.stringify({ effects: ["drafted"] }));
  const reply = "I saved a draft for you:\n\nHi Marlow, Friday works.";
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => reply });
  const proxy = startRecordingProxy(stub.url);
  process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  __resetLlmSupervisorForTests();
  try {
    const result = await runTurnNext(people.owner, "chat", "Draft a reply to Marlow about Friday", {});
    if (!result.ok || result.kind !== "immediate") throw new Error(`turn failed: ${JSON.stringify(result)}`);
    expect(result.value.reply.text).toStartWith("No draft was saved in your mail.");
    expect(result.value.reply.text).toContain("Hi Marlow, Friday works.");
  } finally {
    proxy.stop();
    await stub.stop();
  }
});
