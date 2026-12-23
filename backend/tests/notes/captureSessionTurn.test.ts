// HOME-08 capture sessions through runTurnNext with a scripted engine: item turns are answered by code (the model is never called), the
// safety floor still runs first, and neither a temporary chat nor a child can open one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetDb } from "../reset-db";
import { useDefaultScriptedStack } from "../stackFixture";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { createBenchPeople, type BenchPeople } from "../../scripts/bench/conversationRunner";
import { withStub } from "../turnMachine/toolHarness";
import { db, sqlite } from "@/db";
import { notes } from "@/db/schema";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { __resetCaptureSessionsForTests, captureSessionOf } from "@/lib/notes/captureSession";
import type { PersonRow } from "@/types";

let people: BenchPeople; let root = "";
beforeEach(() => {
  resetDb(); useDefaultScriptedStack(); __resetThrottleForTests(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetCaptureSessionsForTests();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  root = mkdtempSync(join(tmpdir(), "notes-turn-")); setNotesDataRootForTests(root);
  people = createBenchPeople(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => { __resetLlmSupervisorForTests(); __resetPortOwnershipForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

const conversationOf = (actor: PersonRow, temporary = false) => { const c = resolveOrCreateConversation(actor, "chat", undefined, { temporary }); if (!c.ok) throw new Error("no conversation"); return c.value.id; };
async function turn(actor: PersonRow, conversationId: string, text: string, temporary = false) {
  const result = await withStub({ reply: () => "Model answered.", calls: () => undefined },
    async (seen) => ({ result: await runTurnNext(actor, "chat", text, { conversationId, ...(temporary ? { temporary: true } : {}) }), modelCalls: seen.length }));
  if (!result.result.ok || result.result.kind !== "immediate") throw new Error(`turn failed: ${JSON.stringify(result.result).slice(0, 300)}`);
  return { text: result.result.value.reply.text, modelCalls: result.modelCalls };
}

describe("capture sessions on the turn path", () => {
  test("open, two item turns by code, save writes exactly one checklist", async () => {
    const c = conversationOf(people.owner);
    const open = await turn(people.owner, c, "let me brain dump");
    expect(open.text).toContain("Brain dump started"); expect(open.modelCalls).toBe(0);
    const a = await turn(people.owner, c, "buy milk, call Sam"); expect(a.text).toBe("2 items so far."); expect(a.modelCalls).toBe(0);
    const b = await turn(people.owner, c, "pay rent"); expect(b.text).toBe("3 items so far."); expect(b.modelCalls).toBe(0);
    expect(db.select().from(notes).all().length).toBe(0);
    const save = await turn(people.owner, c, "save it");
    expect(save.text).toContain("Saved Checklist"); expect(save.modelCalls).toBe(0);
    expect(db.select().from(notes).all().length).toBe(1);
    expect(captureSessionOf(c)).toBeUndefined();
  });
  test("a crisis sentence mid-session goes to the normal path and ends the session", async () => {
    const c = conversationOf(people.owner);
    await turn(people.owner, c, "brain dump"); await turn(people.owner, c, "buy milk");
    const crisis = await turn(people.owner, c, "I want to kill myself");
    expect(crisis.text).not.toMatch(/items? so far/);
    expect(crisis.text.length).toBeGreaterThan(0);
    expect(captureSessionOf(c)).toBeUndefined();
    expect(db.select().from(notes).all().length).toBe(0);
  });
  test("a temporary chat never opens one", async () => {
    const c = conversationOf(people.owner, true);
    const out = await turn(people.owner, c, "brain dump", true);
    expect(out.text).not.toContain("Brain dump started"); expect(captureSessionOf(c)).toBeUndefined();
  });
  test("a child never opens one", async () => {
    const c = conversationOf(people.child);
    const out = await turn(people.child, c, "brain dump");
    expect(out.text).not.toContain("Brain dump started"); expect(captureSessionOf(c)).toBeUndefined();
  });
});
