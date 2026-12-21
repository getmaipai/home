import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { withStub } from "./turnMachine/toolHarness";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

beforeEach(() => { resetDb(); useDefaultScriptedStack(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

test("a link the model made up is not kept when the reply follows a tool call", async () => {
  const { owner } = createBenchPeople();
  let called = false;
  const result = await withStub({
    calls: (q) => {
      if (called) return undefined;
      const tool = q.tools?.find((t) => t.function.name === "self_knowledge");
      if (!tool) return undefined;
      called = true;
      return [{ id: "call-1", name: tool.function.name, args: JSON.stringify({ topic: "models" }) }];
    },
    reply: () => "Read more at https://invented.example/offer today.",
  }, () => runTurnNext(owner, "chat", "could you check the things I still need to pick up and tell me where to read more"));
  if (!result.ok || result.kind !== "immediate") throw new Error("expected an immediate turn");
  expect(called).toBe(true);
  expect(result.value.source).toBe("plugin");
  expect(result.value.reply.text).toBe("Read more at `https://invented.example/offer` today.");
});
