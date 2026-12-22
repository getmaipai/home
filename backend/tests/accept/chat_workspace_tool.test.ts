import { describe, expect, test } from "bun:test";
import { codeToolSpec, runCodeTool } from "@/lib/coding/chatTool";
import { beforeEach } from "bun:test";
import { resetDb } from "../reset-db";
import { insertBenchPerson, startRecordingProxy } from "../../scripts/bench/conversationRunner";
import { useDefaultScriptedStack } from "../stackFixture";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime } from "@/lib/codingTurns";
import { fakeAgent, fakeSandbox } from "../codingFakes";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

let adult: PersonRow;
beforeEach(() => {
  resetDb(); useDefaultScriptedStack();
  adult = insertBenchPerson("Willow", "adult");
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
});

async function run(call: Record<string, unknown> | null, conversationId?: string) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  let offered: string[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Okay.", scriptedToolCalls: (request: ChatCompletionRequest) => { offered = request.tools?.map((t) => t.function.name) ?? []; return request.tools?.length && call ? [{ id: "code-call", type: "function" as const, function: { name: "code", arguments: JSON.stringify(call) } }] : undefined; } });
  const proxy = startRecordingProxy(stub.url); process.env.MAIPAI_LLAMA_SERVER_URL = proxy.url;
  try { const result = await runTurnNext(adult, "chat", "work on this", { ...(conversationId ? { conversationId } : {}) }); return { result, offered }; }
  finally { proxy.stop(); await stub.stop(); }
}

describe("attached chat workspace code tool", () => {
  test("offers code only for an attached workspace and exposes the safe action set", () => {
    const spec = codeToolSpec();
    const actions = (spec.args as { properties: { action: { enum: string[] } } }).properties.action.enum;
    expect(actions).toContain("start");
    expect(JSON.stringify(spec.args)).not.toMatch(/attach|detach|allow|answer|apply/i);
  });
  test("attached adult offer defaults session id and has no attach/allow/answer/apply action", async () => {
    const session = createCodingSession(adult, { title: "Workspace", repo: { kind: "none", base_branch: "main", work_branch: "w" }, environment_id: "cenv-default" });
    const { createConversation } = await import("@/lib/conversationHistory");
    const { db } = await import("@/db");
    const { conversations } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const convo = createConversation(adult, { surface: "chat" });
    if (!convo.ok) throw new Error("conversation create failed");
    db.update(conversations).set({ codingSessionId: session.id }).where(eq(conversations.id, convo.value.id)).run();
    const { offered } = await run(null, convo.value.id);
    expect(offered).toContain("code");
    expect(JSON.stringify(codeToolSpec(true).args)).not.toContain("places");
    const result = await runCodeTool({ actor: adult, args: { action: "status", session_id: "wrong-session" }, callId: "test", allowed: true, approved: false, tainted: false, attachedSessionId: session.id });
    expect(result.result?.data).toEqual({ codeSessionId: session.id });
  });
});
