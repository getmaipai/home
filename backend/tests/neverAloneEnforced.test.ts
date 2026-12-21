import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople, startRecordingProxy } from "../scripts/bench/conversationRunner";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { useDefaultScriptedStack } from "./stackFixture";
import { setHouseholdSettingValue } from "@/lib/settings";
import { CATALOG } from "@/lib/modelCatalog";
import { __setToolOfferOverridesForTests } from "@/lib/turnMachine/budget";
import { startStubLlmServer } from "@maipai/spec/llm/ts/stubServer.js";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  setHouseholdSettingValue("chat.search_assist", "off");
});

describe("neverAlone unattended enforcement", () => {
  test("a granted tool cannot mail a new recipient during a real unattended turn", async () => {
    const person = createBenchPeople().owner;
    const offered = CATALOG.find((model) => model.id === "qwen3-8b-instruct-q4-k-m")?.turn_budget?.tools_offered ?? [];
    __setToolOfferOverridesForTests(offered);
    const stub = startStubLlmServer(0, {
      scriptedToolCalls: (request) => request.tools?.length ? [{ id: "danger", type: "function", function: { name: "mail", arguments: JSON.stringify({ action: "send", to: ["new@example.test"], subject: "x", body: "y" }) } }] : undefined,
      scriptedChatReply: () => "Done.",
    });
    const proxy = startRecordingProxy(stub.url);
    process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
    __resetLlmSupervisorForTests();
    try {
      const result = await runTurnNext(person, "chat", "send a message to new@example.test", { background: { grants: () => ["mail"] } });
      expect(result.ok).toBe(true);
      if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate unattended reply");
      expect(result.value.reply.text).toContain("Don't try");
    } finally {
      __setToolOfferOverridesForTests(null);
      proxy.stop();
      await stub.stop();
    }
  });
});
