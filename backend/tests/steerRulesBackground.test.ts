import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { setHouseholdSettingValue } from "@/lib/settings";
import { policyRefusalLine } from "@/lib/turnMachine/nodes/answer";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { listErrands } from "@/lib/errands/errand";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { withStub } from "./turnMachine/toolHarness";
import { useDefaultScriptedStack } from "./stackFixture";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

describe("written rules on unattended runs", () => {
  beforeEach(() => {
    resetDb();
    useDefaultScriptedStack();
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
  });
  afterEach(() => {
    __resetLlmSupervisorForTests();
    delete process.env.MAIPAI_LLAMA_SERVER_URL;
  });

  test("saved ask rule stops a background errand action and tells the person", async () => {
    const owner = createBenchPeople().owner;
    db.insert(settingsValues).values({ scope: `person:${owner.id}`, key: "approvals.plain_rules", value: JSON.stringify([{ action: "purchase", decision: "ask" }]), hlc: nextHlc(), source: "user", setBy: "self", updatedAt: new Date().toISOString() }).run();
    const seen: ChatCompletionRequest[] = [];
    const result = await withStub({
      reply: (request) => { seen.push(request); return "I need you here before I can do that."; },
      calls: (request) => {
        seen.push(request);
        if (request.tool_choice === "none" || request.messages.some((m) => m.role === "tool")) return undefined;
        return [{ id: "call-errand", name: "assistant", args: JSON.stringify({ action: "errand_start", goal: "Find a quiet robot vacuum under 300" }) }];
      },
    }, async () => {
      const run = await runTurnNext(owner, "chat", "Find a quiet robot vacuum", { background: { grants: () => ["assistant"] } });
      if (!run.ok || run.kind !== "immediate") throw new Error(`turn failed: ${JSON.stringify(run).slice(0, 300)}`);
      return run.value;
    });
    expect(listErrands(owner.id)).toHaveLength(0);
    expect(policyRefusalLine("background_not_allowed").toLowerCase()).toContain("this action needs the person");
  });
});
