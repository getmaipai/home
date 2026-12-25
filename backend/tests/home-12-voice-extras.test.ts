// HOME-12 voice extras, ledger file. Resume after an interruption lives in the frontend (voiceResume.test.ts); wait length in voiceWait.test.ts.
// This file proves the two that go through the model: translation mode set by a tool the model calls (held for the conversation), and a spoken request that starts a task.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { runAssistantTool, assistantVerdict } from "@/lib/assistant/tool";
import { getTranslationMode, setTranslationMode, __resetTranslationModeForTests } from "@/lib/translationMode";
import { replyLanguageLineFor, translationLineFor } from "@/lib/turnMachine/languageLine";
import { listErrands } from "@/lib/errands/errand";
import { parseVoiceWaitMs, withVoiceWait } from "@/lib/voiceWait";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

describe("HOME-12 translation mode by tool", () => {
  let sage: typeof people.$inferSelect;
  beforeEach(async () => {
    resetDb();
    __resetTranslationModeForTests();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  });
  const run = (args: Record<string, unknown>, conversationId = "conv-a") => runAssistantTool({ actor: sage, args, callId: "c1", conversationId });

  test("the tool turns translation on for this conversation only, and off again", async () => {
    const on = await run({ action: "translate_mode", value: "es" });
    expect(on.status).toBe("succeeded");
    expect(on.result?.reply?.text).toContain("Spanish");
    expect(getTranslationMode(sage.id, "conv-a")).toBe("es");
    expect(getTranslationMode(sage.id, "conv-b")).toBeUndefined();
    expect((await run({ action: "translate_mode", value: "off" })).status).toBe("succeeded");
    expect(getTranslationMode(sage.id, "conv-a")).toBeUndefined();
  });
  test("a language outside the closed list, or no conversation, is refused with a plain line and nothing is held", async () => {
    const bad = await run({ action: "translate_mode", value: "klingon" });
    expect(bad.status).toBe("failed");
    expect(bad.userMessage ?? "").toContain("Spanish");
    expect((await run({ action: "translate_mode", value: "es" }, "")).status).toBe("failed");
    expect(getTranslationMode(sage.id, "conv-a")).toBeUndefined();
  });
  test("a teen or child is not offered the action", () => {
    const verdict = (adult: boolean) => assistantVerdict({ actor: sage, args: { action: "translate_mode", value: "es" }, tainted: false, adult, sources: [] });
    expect(verdict(true)).toEqual({ allow: true });
    expect(verdict(false).allow).toBe(false);
  });
  test("a turn carrying untrusted text cannot switch translation on, and a minor cannot either", () => {
    const v = (tainted: boolean, adult: boolean, action = "translate_mode") => assistantVerdict({ actor: sage, args: { action, value: "es" }, tainted, adult, sources: [] });
    expect(v(true, true)).toEqual({ allow: false, reason: "not_available" });
    expect(v(false, true)).toEqual({ allow: true });
    expect(v(false, false).allow).toBe(false);
    expect(v(true, true, "status")).toEqual({ allow: true });
  });
  test("a minor's turn never gets the line, even with a mode held for its conversation", () => {
    setTranslationMode(sage.id, "conv-m", "es");
    expect(translationLineFor(getTranslationMode(sage.id, "conv-m"), "spoken", "teen")).toBe("");
    expect(translationLineFor(getTranslationMode(sage.id, "conv-m"), "written", "child")).toBe("");
  });
  test("the mode lasts 2 hours exactly, and the table keeps at most 200", () => {
    const now = Date.now();
    setTranslationMode(sage.id, "edge-in", "fr", now - (2 * 60 * 60_000 - 5_000));
    setTranslationMode(sage.id, "edge-out", "fr", now - (2 * 60 * 60_000 + 5_000));
    expect(getTranslationMode(sage.id, "edge-in")).toBe("fr");
    expect(getTranslationMode(sage.id, "edge-out")).toBeUndefined();
    for (let i = 0; i < 205; i++) setTranslationMode(sage.id, `bulk-${i}`, "de");
    expect(getTranslationMode(sage.id, "bulk-0")).toBeUndefined();
    expect(getTranslationMode(sage.id, "bulk-204")).toBe("de");
  });
  test("the held mode asks for a translation, only for an adult, and an explicit turn language still wins", () => {
    expect(translationLineFor("es", "spoken", "adult")).toContain("Spanish");
    expect(translationLineFor("es", "spoken", "adult")).toContain("only the translation");
    expect(translationLineFor("es", "spoken", "teen")).toBe("");
    expect(translationLineFor("es", "spoken", "child")).toBe("");
    expect(translationLineFor(undefined, "spoken", "adult")).toBe("");
    expect(replyLanguageLineFor("fr", "spoken", "adult", {})).toContain("French");
  });
  test("the held mode ends after a long quiet", () => {
    setTranslationMode(sage.id, "conv-a", "de", Date.now() - 3 * 60 * 60_000);
    expect(getTranslationMode(sage.id, "conv-a")).toBeUndefined();
  });
});

describe("HOME-12 other extras still hold", () => {
  test("wait length: Normal changes nothing and Long scales the timers", () => {
    const plain = { sampleRate: 16_000, silenceTimeoutS: 0.75, partialIntervalS: 1.5 };
    expect(withVoiceWait(plain, parseVoiceWaitMs(undefined))).toEqual(plain);
    expect(withVoiceWait(plain, 4000).silenceTimeoutS).toBeGreaterThan(plain.silenceTimeoutS * 3);
  });
  test("a spoken task request goes to the errand system and the tool says the result arrives in Activity", async () => {
    resetDb();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const me = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const out = await runAssistantTool({ actor: me, args: { action: "errand_start", goal: "Research how to reduce attic heat" }, callId: "c2" });
    expect(out.result?.reply?.text ?? "").toContain("Activity");
    expect(listErrands(me.id)).toHaveLength(1);
  });
  test("end to end: a spoken turn makes the model call the tool, and the next spoken turn of that conversation carries the translation line", async () => {
    resetDb();
    __resetTranslationModeForTests();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const me = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const { setHouseholdSettingValue } = await import("@/lib/settings");
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
    const { useDefaultScriptedStack } = await import("./stackFixture");
    const { withStub } = await import("./turnMachine/toolHarness");
    const { runTurnNext } = await import("@/lib/turnMachine/turnNext");
    const { ASSISTANT_TOOL_ID } = await import("@/lib/assistant/tool");
    useDefaultScriptedStack();
    const call = [{ id: "tr1", name: ASSISTANT_TOOL_ID, args: JSON.stringify({ action: "translate_mode", value: "es" }) }];
    let first = true;
    await withStub({ calls: (q) => { const offered = (q.tools ?? []).some((t) => t.function.name === ASSISTANT_TOOL_ID); const done = (q.messages ?? []).some((m) => m.role === "tool"); if (first && offered && !done) { first = false; return call; } return undefined; }, reply: () => "Listo." }, () => runTurnNext(me, "chat", "from now on, translate everything I say from English to Spanish for me", { spoken: true }));
    const { conversations } = await import("@/db/schema");
    const conversationId = db.select().from(conversations).where(eq(conversations.personId, me.id)).get()?.id;
    expect(conversationId).toBeTruthy();
    expect(getTranslationMode(me.id, conversationId)).toBe("es");
    let system = "";
    await withStub({ calls: () => undefined, reply: (q) => { system = (q.messages ?? []).filter((m) => m.role === "system").map((m) => String(m.content)).join("\n"); return "Hola."; } }, () => runTurnNext(me, "chat", "where is the library", { spoken: true, conversationId }));
    delete process.env.MAIPAI_LLAMA_SERVER_URL;
    const { __resetLlmSupervisorForTests } = await import("@/lib/llmSupervisor");
    __resetLlmSupervisorForTests();
    useDefaultScriptedStack();
    expect(system).toContain("Translation mode is on");
  });
});
