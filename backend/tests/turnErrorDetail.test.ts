// THIN-1E (rule 6): the admin-only error detail of a turn whose lookup or
// generation failed, and the proof that the raw text reaches nobody else.
import { describe, expect, test, beforeEach } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { child, owner, teen } from "./support/testAuth";
import { db } from "@/db";
import { conversationTurns, people } from "@/db/schema";
import { newConversationTurnId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { createConversation, exportPerson, list, listConversationTurns } from "@/lib/conversationHistory";
import { toolNode } from "@/lib/turnMachine/nodes/tool";
import type { ActionProposal, TurnState } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";
import type { TurnStats, TurnValue } from "@/wire";
import { valueForViewer } from "@/lib/turnErrorDetail";

beforeEach(() => resetDb());

const RAW = "SearXNG answered 502 at http://10.0.0.7:8080/search?q=weather";
const GEN_RAW = "chat model unavailable: engine returned 500 {\"detail\":\"slot crashed\"}";
// Built at run time so the secrets scan does not read a fake key in this file as a real one.
const SECRET = ["sk", "live", "abcdef0123456789abcdef0123456789"].join("-");

function stats(): TurnStats {
  return {
    prompt_tokens: 1, predicted_tokens: 1, tokens_per_second: 1, time_to_first_token_ms: 1, total_time_ms: 1, context_tokens: 1,
    cache_reuse_tokens: null, cache_reuse_percent: null, engine: "x", stop_reason: "stop", thinking: false,
    generations: [{
      reason: "answer", thinking: false, max_tokens: null, prompt_n: null, cache_n: null, prompt_ms: null, predicted_n: null, predicted_ms: null,
      request_sent_ms: 0, first_delta_ms: null, tool_call_raw_args: null, envelope_parsed: false, error: GEN_RAW,
      offline_reason: "The chat engine waited 15 s for memory and gave up.", http_status: 503, state: "offline", stack_error: "No engine is ready for role 'chat'.", raw_body: "{\"error\":\"No engine is ready for role 'chat'.\"}", engine_id: "local b10797", model_id: "qwen3-8b",
    }],
  };
}

function insertFailedTurn(personId: string, conversationId: string | null): string {
  const id = newConversationTurnId();
  db.insert(conversationTurns).values({
    id, personId, conversationId, surface: "chat", userText: "weather?", replyText: "I could not look that up.", source: "model",
    safetyAction: "allow", minorSpeaker: false, createdAt: new Date().toISOString(), hlc: nextHlc(),
    outcomes: JSON.stringify([{ callId: "c1", packageId: "websearch", status: "failed", via: "tool_call", at: "2026-10-04T10:00:00.000Z", durationMs: 812, errorCode: "search_unavailable", failureKind: "unavailable", detail: `${RAW} token=${SECRET}` }]),
    stats: JSON.stringify(stats()),
  }).run();
  return id;
}

async function owned() {
  const { client, row } = await owner();
  return { client, row, turnId: insertFailedTurn(row.id, null) };
}

describe("GET /api/turn-error-detail/:id", () => {
  test("an admin reads the stored outcome detail: tool, kind, raw text, timing and the Stack's reason", async () => {
    const { client, turnId } = await owned();
    const res = await client.get(`/api/turn-error-detail/${turnId}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.turn_id).toBe(turnId);
    expect(body.tools).toHaveLength(1);
    expect(body.tools[0]).toMatchObject({ tool_id: "websearch", kind: "unavailable", error_code: "search_unavailable", duration_ms: 812, at: "2026-10-04T10:00:00.000Z" });
    expect(body.tools[0].error_text).toContain("SearXNG answered 502");
    expect(body.found).toBe(true);
    expect(body.generations[0]).toMatchObject({ reason: "answer", offline_reason: "The chat engine waited 15 s for memory and gave up.", http_status: 503, state: "offline", engine_id: "local b10797", model_id: "qwen3-8b" });
    // CHAT-CALM-ERRORS-01b: the Stack's own error leads; its body rides beside it.
    expect(body.generations[0].error).toBe("No engine is ready for role 'chat'.");
    expect(body.generations[0].raw_body).toContain("No engine is ready");
    expect(body.advice).toMatchObject({ cause: "The computer was too low on memory to run the chat engine.", next_step: "Free some memory, then retry." });
  });

  test("secrets and tokens are redacted from the detail", async () => {
    const { client, turnId } = await owned();
    const text = await (await client.get(`/api/turn-error-detail/${turnId}`)).text();
    expect(text).not.toContain(SECRET);
  });

  test("a turn with no failure reads as an empty detail, an unknown id is reported as not saved", async () => {
    const { client, row } = await owner();
    const id = newConversationTurnId();
    db.insert(conversationTurns).values({ id, personId: row.id, surface: "chat", userText: "hi", replyText: "hello", source: "model", safetyAction: "allow", minorSpeaker: false, createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
    expect(await (await client.get(`/api/turn-error-detail/${id}`)).json()).toEqual({ turn_id: id, found: true, tools: [], generations: [] });
    // CHAT-CALM-ERRORS-01b: a missing row is a fact to report, never a 404 the popover reads as "could not be read".
    const unknown = newConversationTurnId();
    const missing = await client.get(`/api/turn-error-detail/${unknown}`);
    expect(missing.status).toBe(200);
    expect(await missing.json()).toEqual({ turn_id: unknown, found: false, tools: [], generations: [] });
  });

  test("a teen, a child and a signed-out caller get no detail", async () => {
    const { client, turnId } = await owned();
    const teenClient = await teen(client);
    const { client: childClient } = await child(client);
    for (const who of [teenClient, childClient]) {
      const res = await who.get(`/api/turn-error-detail/${turnId}`);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("SearXNG");
    }
    expect([401, 403]).toContain((await new TestClient().get(`/api/turn-error-detail/${turnId}`)).status);
  });
});

describe("whose turns an admin may open", () => {
  test("an admin reads a child's failed turn but never a teen's", async () => {
    const { client } = await owner();
    await teen(client);
    await child(client);
    const teenRow = db.select().from(people).where(eq(people.displayName, "Bramble")).get()! as PersonRow;
    const childRow = db.select().from(people).where(eq(people.displayName, "Poppy")).get()! as PersonRow;
    const teenTurn = insertFailedTurn(teenRow.id, null);
    const childTurn = insertFailedTurn(childRow.id, null);
    const refused = await client.get(`/api/turn-error-detail/${teenTurn}`);
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("SearXNG");
    expect((await client.get(`/api/turn-error-detail/${childTurn}`)).status).toBe(200);
  });
});

describe("the raw text never rides a payload a non-admin gets", () => {
  test("the per-person export for a teen and a child carries neither the tool error nor the generation error, and an admin's keeps both", async () => {
    const { client, row } = await owner();
    await teen(client);
    await child(client);
    for (const name of ["Bramble", "Poppy"]) {
      const person = db.select().from(people).where(eq(people.displayName, name)).get()! as PersonRow;
      insertFailedTurn(person.id, null);
      const exported = exportPerson(person, person.id);
      if (!exported.ok) throw new Error("no export");
      const wire = JSON.stringify(exported.value);
      expect(wire).not.toContain("SearXNG");
      expect(wire).not.toContain("slot crashed");
      expect(wire).not.toContain("memory and gave up");
      for (const raw of ["engine_id", "http_status", "raw_body", "stack_error", "local b10797", "No engine is ready"]) expect(wire).not.toContain(raw);
      expect(exported.value).toHaveLength(1);
    }
    insertFailedTurn(row.id, null);
    const own = exportPerson(row, row.id);
    if (!own.ok) throw new Error("no export");
    expect(JSON.stringify(own.value)).toContain("slot crashed");
  });

  test("a stored turn listing for a teen and a child carries neither the tool error nor the generation error", async () => {
    const { client } = await owner();
    await teen(client);
    await child(client);
    for (const name of ["Bramble", "Poppy"]) {
      const person = db.select().from(people).where(eq(people.displayName, name)).get()! as PersonRow;
      const conversation = createConversation(person, { surface: "chat" });
      if (!conversation.ok) throw new Error("no conversation");
      insertFailedTurn(person.id, conversation.value.id);
      const listed = listConversationTurns(person, conversation.value.id);
      if (!listed.ok) throw new Error("no listing");
      const wire = JSON.stringify(listed.value);
      expect(wire).not.toContain("SearXNG");
      expect(wire).not.toContain("slot crashed");
      expect(wire).not.toContain("memory and gave up");
      expect(listed.value).toHaveLength(1);
      // the flat, cross-conversation list the chat history reloads through
      const flat = JSON.stringify(list(person));
      expect(flat).not.toContain("SearXNG");
      expect(flat).not.toContain("slot crashed");
      for (const raw of ["engine_id", "http_status", "raw_body", "stack_error", "local b10797", "No engine is ready"]) {
        expect(wire).not.toContain(raw);
        expect(flat).not.toContain(raw);
      }
    }
  });

  test("an admin's own stored listing keeps its shape", async () => {
    const { row } = await owner();
    const conversation = createConversation(row, { surface: "chat" });
    if (!conversation.ok) throw new Error("no conversation");
    insertFailedTurn(row.id, conversation.value.id);
    const listed = listConversationTurns(row, conversation.value.id);
    if (!listed.ok) throw new Error("no listing");
    expect(listed.value[0]!.stats?.generations[0]?.error).toBe(GEN_RAW);
  });

  test("the done value sent to a non-admin drops the generation error and the Stack's reason; an admin's is untouched", async () => {
    const { row } = await owner();
    const value = { stats: stats() } as unknown as TurnValue;
    const adult = { ...row, role: "adult" } as PersonRow;
    const forAdult = JSON.stringify(valueForViewer(value, adult));
    expect(forAdult).not.toContain("slot crashed");
    expect(forAdult).not.toContain("memory and gave up");
    for (const raw of ["engine_id", "http_status", "raw_body", "stack_error", "local b10797", "No engine is ready"]) expect(forAdult).not.toContain(raw);
    expect(JSON.stringify(valueForViewer(value, row))).toContain("slot crashed");
  });

  test("a failed done reply exposes only its marker to an adult admin, never its raw 400 body to a child or teen", async () => {
    const { row } = await owner();
    const contextError = 'chat model unavailable: 400 {"error":{"code":400,"message":"request (6013 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6013,"n_ctx":4096}}';
    const value = { failed_generation: true, stats: { ...stats(), generations: [{ ...stats().generations[0]!, error: contextError }] } } as unknown as TurnValue;
    const adult = { ...row, role: "adult" } as PersonRow;
    const adminPayload = JSON.stringify(valueForViewer(value, row));
    expect(adminPayload).toContain("exceed_context_size_error");
    expect(adminPayload).toContain('"failed_generation":true');
    for (const member of [adult, { ...adult, role: "child" }, { ...adult, role: "teen" }]) {
      const payload = JSON.stringify(valueForViewer(value, member));
      expect(payload).not.toContain("exceed_context_size_error");
      expect(payload).not.toContain('"failed_generation":true');
    }
  });

  test("the tool_error line on the stream carries the failure kind, not the tool's error text", async () => {
    const state = { turnId: "t", conversationId: "c", actor: {} } as unknown as TurnState;
    const proposal: ActionProposal = { kind: "read_only", request: { tool: "not-a-real-package", args: {}, callId: "call-1" } };
    const { output } = await toolNode(state, { proposals: [proposal] }, new AbortController().signal);
    const failed = output.outcomes[0]!;
    expect(failed.detail).toBeTruthy();
    const line = output.toolEvents.find((e) => (e as { t: string }).t === "tool_error") as { error: string };
    expect(line.error).not.toContain(failed.detail!);
    expect(["unavailable", "timed_out", "found_nothing", "errored", "bad_arguments"]).toContain(line.error);
    expect(typeof failed.durationMs).toBe("number");
  });
});

describe("stats that carry only a background note", () => {
  test("a turn whose stats hold no generations (a memory pass wrote only its time) reads for a child without failing", async () => {
    const { statsForViewer } = await import("@/lib/turnErrorDetail");
    const kid = (await child((await owner()).client)).row;
    const out = statsForViewer({ memory_hindsight_at: "2026-12-26T06:26:45.315Z" } as never, kid);
    expect((out as { memory_hindsight_at?: string }).memory_hindsight_at).toBe("2026-12-26T06:26:45.315Z");
  });
});
