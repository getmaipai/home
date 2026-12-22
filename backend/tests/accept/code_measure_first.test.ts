// CODE-14 acceptance: measure-first is an available session mode and its ledger is owner scoped.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { codingInstructions, MEASURE_FIRST_INSTRUCTIONS, measureFirstClosing } from "@/lib/codingInstructions";
import { appendSessionLedger, createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { addEntry, emptyLedger } from "@/lib/codingLedger";
import { setCodingRuntime, submitTurn, turnFinished, stopCodingSession, __collectedAssistantTextForTests, __resetCodingTurnsForTests } from "@/lib/codingTurns";
import type { CodingAgent } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null); });
afterEach(() => { __setMissingCodingPieceForTests(null); setCodingRuntime(null); __resetCodingTurnsForTests(); });

describe("CODE-14 measure first", () => {
  test("the coding run prompt contains the measure-first verbs and rule only in that mode", () => {
    const prompt = codingInstructions({ mode: "measure_first" });
    for (const verb of ["measure", "fix", "verify", "note"]) expect(prompt).toContain(verb);
    expect(prompt).toContain("LEDGER measure: <text>");
    expect(prompt).toContain("LEDGER verify: <text> (fixes 3)");
    expect(codingInstructions({ mode: "ask" })).not.toContain(MEASURE_FIRST_INSTRUCTIONS);
    expect(codingInstructions({ mode: "auto_edit" })).not.toContain(MEASURE_FIRST_INSTRUCTIONS);
    expect(codingInstructions({ mode: "unattended" })).not.toContain(MEASURE_FIRST_INSTRUCTIONS);
    expect(codingInstructions({ mode: "plan" })).not.toContain(MEASURE_FIRST_INSTRUCTIONS);
  });

  test("the final reply lists each not-verified fix with its reason and says it is not fixed", () => {
    let ledger = addEntry(emptyLedger(), { verb: "measure", text: "baseline", evidence: "exit 1" });
    ledger = addEntry(ledger, { verb: "fix", text: "guard null" });
    ledger = addEntry(ledger, { verb: "fix", text: "rename field" });
    ledger = addEntry(ledger, { verb: "verify", text: "guard passes", evidence: "exit 0", fixes: [2] });
    expect(measureFirstClosing("Finished.", ledger)).toContain("- rename field: no verify after this fix");
    expect(measureFirstClosing("Finished.", ledger)).toContain("nothing is fixed for these");
  });

  test("the real mode list offers a plain-words measure-first choice without a second yes", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const response = await client.get("/api/code/sessions/modes");
    expect(response.status).toBe(200);
    const modes = await response.json() as { modes: { id: string; description: string; needs_second_yes: boolean }[] };
    expect(modes.modes).toContainEqual(expect.objectContaining({ id: "measure_first", description: expect.stringMatching(/measure/i), needs_second_yes: false }));
  });

  test("a measure-first ledger is returned only to its session owner", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    invalidateSessionCacheForPerson(owner.id);
    const created = await client.post("/api/code/sessions", { title: "Measure", repo: { kind: "none", base_branch: "main", work_branch: "code/measure" }, environment_id: "cenv-default", mode: "measure_first", network: { policy: "none", hosts: [] }, mounts: [] });
    expect(created.status).toBe(201);
    const session = await created.json() as { id: string };
    const view = await client.get(`/api/code/sessions/${session.id}`);
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({ session: { ledger: { entries: [] }, not_verified: [] } });
  });

  test("interleaved ledger appends serialize numbers and keep both entries", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
    const session = createCodingSession(owner, { title: "Concurrent ledger", repo: { kind: "none", base_branch: "main", work_branch: "code/concurrent-ledger" }, environment_id: "cenv-default", mode: "measure_first" });
    const numbers = await Promise.all([
      Promise.resolve().then(() => appendSessionLedger(session.id, { verb: "measure", text: "first" })),
      Promise.resolve().then(() => appendSessionLedger(session.id, { verb: "fix", text: "second", evidence: "kept" })),
    ]);
    expect(numbers.sort()).toEqual([1, 2]);
    const ledger = db.select({ ledger: codingSessions.ledger }).from(codingSessions).where(eq(codingSessions.id, session.id)).get()?.ledger;
    expect(ledger?.entries.map((entry) => entry.n)).toEqual([1, 2]);
    expect(ledger?.entries.map((entry) => entry.text).sort()).toEqual(["first", "second"]);
  });

  test("a real measure-first turn parses ledger lines only from assistant text parts", async () => {
    const person = newPerson();
    const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined };
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "command", command: "cat README", exit_code: 0, duration_ms: 1, output: "LEDGER fix: from tool result" });
      host.emit({ kind: "text", text: "LEDGER measure: baseline\nLEDGER fix: assistant change\n" });
      return { modelId: "fake-engine" };
    } };
    setCodingRuntime({ agent, sandbox });
    const session = createCodingSession(person, { title: "Ledger source", repo: { kind: "none", base_branch: "main", work_branch: "code/ledger-source" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work");
    await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    const ledger = getSessionRow(person.id, session.id)!.ledger;
    expect(ledger.entries.map((entry) => [entry.n, entry.verb, entry.text])).toEqual([
      [1, "measure", "baseline"], [2, "fix", "assistant change"],
    ]);
  });

  test("streamed measure-first reply is stored once and only appends a nonempty not-verified suffix", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "text", text: "LEDGER measure: baseline\nLEDGER fix: guard null\nLEDGER verify: guarded (fixes 2)\nFinished." });
      return { modelId: "fake-engine" };
    } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Reply", repo: { kind: "none", base_branch: "main", work_branch: "code/reply" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const texts = listCodingMessages(person.id, session.id).filter((m) => m.role === "agent").flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text));
    expect(texts).toEqual(["LEDGER measure: baseline\nLEDGER fix: guard null\nLEDGER verify: guarded (fixes 2)\nFinished.\n\nNot verified (nothing is fixed for these):\n- guard null: no verify after this fix"]);
  });

  test("ledger lines at text segment boundaries stay separate lines", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "text", text: "LEDGER measure: baseline" }); host.emit({ kind: "command", command: "true", exit_code: 0, duration_ms: 1, output: "" });
      host.emit({ kind: "text", text: "LEDGER fix: split segment" }); return {};
    } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Split", repo: { kind: "none", base_branch: "main", work_branch: "code/split" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    expect(getSessionRow(person.id, session.id)!.ledger.entries.map((e) => e.text)).toEqual(["baseline", "split segment"]);
  });

  test("adjacent Pi token deltas form a single ledger line", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) {
      for (const text of ["LEDGER fix: verified: yes", " continuation"]) host.emit({ kind: "text", text });
      return {};
    } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Tokens", repo: { kind: "none", base_branch: "main", work_branch: "code/tokens" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    expect(getSessionRow(person.id, session.id)!.ledger.entries.map((e) => [e.verb, e.text])).toEqual([["fix", "verified: yes continuation"]]);
  });

  test("a ledger line after a tool event is parsed", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "text", text: "Reply." });
      host.emit({ kind: "command", command: "true", exit_code: 0, duration_ms: 1, output: "" });
      host.emit({ kind: "text", text: "LEDGER fix: after tool" }); return {};
    } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Tool split", repo: { kind: "none", base_branch: "main", work_branch: "code/tool-split" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    expect(getSessionRow(person.id, session.id)!.ledger.entries.map((e) => e.text)).toEqual(["after tool"]);
  });

  test("unverified closing note is appended intact in one agent message", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) {
      host.emit({ kind: "text", text: "LEDGER measure: baseline\nLEDGER fix: guard null\nDone." }); return {};
    } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Unverified", repo: { kind: "none", base_branch: "main", work_branch: "code/unverified" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const messages = listCodingMessages(person.id, session.id).filter((m) => m.role === "agent" && m.parts.some((p) => p.type === "text"));
    expect(messages).toHaveLength(1);
    expect(messages[0]!.parts.filter((p) => p.type === "text").map((p) => p.type === "text" ? p.text : "").join("")).toBe("LEDGER measure: baseline\nLEDGER fix: guard null\nDone.\n\nNot verified (nothing is fixed for these):\n- guard null: no verify after this fix");
  });

  test("measure-first parses finalMessage when no text events were streamed", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn() { return { finalMessage: "LEDGER measure: fallback" }; } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Fallback", repo: { kind: "none", base_branch: "main", work_branch: "code/fallback" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const { getSessionRow } = await import("@/lib/codingSessions");
    expect(getSessionRow(person.id, session.id)!.ledger.entries.map((e) => e.text)).toEqual(["fallback"]);
  });

  test("aborted measure-first turn clears collected assistant text", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host, signal }) { host.emit({ kind: "text", text: "partial" }); signal?.throwIfAborted(); return {}; } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Abort", repo: { kind: "none", base_branch: "main", work_branch: "code/abort" }, environment_id: "cenv-default", mode: "measure_first" });
    const { turn_id } = submitTurn(person, session.id, "work");
    stopCodingSession(person, session.id);
    await turnFinished(turn_id);
    expect(__collectedAssistantTextForTests(turn_id)).toBeUndefined();
  });

  test("non-measure-first mode does not append finalMessage a second time", async () => {
    const person = newPerson();
    const agent: CodingAgent = { async runTurn({ host }) { host.emit({ kind: "text", text: "streamed" }); return { finalMessage: "final" }; } };
    setCodingRuntime({ agent, sandbox: { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined } });
    const session = createCodingSession(person, { title: "Ask", repo: { kind: "none", base_branch: "main", work_branch: "code/ask" }, environment_id: "cenv-default", mode: "ask" });
    const { turn_id } = submitTurn(person, session.id, "work"); await turnFinished(turn_id);
    const texts = listCodingMessages(person.id, session.id).filter((m) => m.role === "agent").flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text));
    expect(texts).toEqual(["streamed"]);
  });
});

function newPerson(): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
