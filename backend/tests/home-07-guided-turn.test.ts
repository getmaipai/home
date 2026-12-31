// HOME-07: a package holds "step N of M" across turns. The package declares the session (contributes.guided_sessions: steps with a prompt and an
// optional check); the hub keeps the position in the conversation; the model sees the current step on every turn and changes the position only
// through its guided_step tool call (next, back, start over, where was I). Driven through the real turn stream with a fake model, and through the
// HTTP routes a person's app uses. Nothing here reads the person's words to move the position.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurns, packageInstalls, people } from "@/db/schema";
import { PACKAGES_DIR, installedPackageVersionDir } from "@/lib/paths";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTaint } from "@/lib/accounts/taint";
import { markConversationTaint } from "@/lib/accounts/taintConversation";
import { getCurrentGuided, requestGuidedAdvance } from "@/lib/guidedSessionStore";
import { guidedStepContextItem, runGuidedStepTool } from "@/lib/guidedSessionTool";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { streamTurnEvents } from "@/routes/turn";
import { TestClient } from "./client";
import { createTimer } from "@/lib/comingUp";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";

const PKG = "remind";
const VERSION = "9.9.8";
const DECLARED = [{
  id: "bake", title: "Bake a cake",
  steps: [
    { title: "Gather", prompt: "Put the flour, sugar and eggs on the counter.", check: "Ask the person to say all three are out." },
    { title: "Mix", prompt: "Whisk the eggs, then fold in the flour." },
    { title: "Bake", prompt: "Bake for 25 minutes at 350 degrees.", check: "The cake is golden on top." },
  ],
}];

let owner: TestClient;
let actor: typeof people.$inferSelect;

function installPackage(guided: unknown): void {
  const dir = installedPackageVersionDir(PKG, VERSION);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".."), { recursive: true });
  cpSync(join(PACKAGES_DIR, PKG), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf-8"));
  manifest.version = VERSION;
  manifest.contributes = { ...(manifest.contributes ?? {}), guided_sessions: guided };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  db.delete(packageInstalls).where(eq(packageInstalls.packageId, PKG)).run();
  db.insert(packageInstalls).values({ packageId: PKG, version: VERSION, previousVersion: null, channel: "stable", sourceCommit: "test", permissions: "[]", installedAt: "2026-12-01T00:00:00.000Z" }).run();
  __resetPackageCachesForTests();
}

beforeEach(async () => {
  resetDb();
  useDefaultScriptedStack();
  owner = new TestClient();
  const res = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(res.status).toBe(201);
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  // A record, so the turn offers its tools.
  setHouseholdSettingValue("chat.model_id", "qwen3-6-35b-a3b-ud-q4-k-xl");
  installPackage(DECLARED);
});

afterEach(() => {
  rmSync(installedPackageVersionDir(PKG, VERSION), { recursive: true, force: true });
  db.delete(packageInstalls).where(eq(packageInstalls.packageId, PKG)).run();
  __resetPackageCachesForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
  __resetLlmSupervisorForTests();
});

async function newChat(): Promise<string> {
  const res = await owner.post("/api/conversations", {});
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
async function startDeclared(conversation_id: string, session_id = "bake", package_id = PKG, client = owner): Promise<Response> {
  return client.post("/api/guided-sessions", { conversation_id, package_id, session_id });
}
async function current(conversation_id: string, client = owner): Promise<{ session: { current_step: number; total_steps: number; state: string; label: string; created_at: string; updated_at: string; steps: Array<{ title: string; text: string; check?: string }> } | null }> {
  const res = await client.get(`/api/guided-sessions/current?conversation_id=${encodeURIComponent(conversation_id)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as never;
}

async function turnText(conversationId: string, utterance: string, call: { action: string }): Promise<string> { return (await turn(conversationId, utterance, call, "Done.")).text; }

/** One turn through the real turn stream. The fake model calls guided_step with `call` on its first round (when the tool is offered), then answers `reply`. */
async function turn(conversationId: string, utterance: string, call: { action: string } | null, reply: string) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const requests: ChatCompletionRequest[] = [];
  let sent = false;
  const stub = startStubLlmServer(0, {
    scriptedChatReply: (req: ChatCompletionRequest) => { requests.push(req); return reply; },
    scriptedToolCalls: (req: ChatCompletionRequest) => {
      if (!call || sent || !req.tools || req.tools.length === 0 || (req as { response_format?: unknown }).response_format) return undefined;
      sent = true;
      return [{ id: "call-0", type: "function" as const, function: { name: "guided_step", arguments: JSON.stringify(call) } }];
    },
  });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  __resetLlmSupervisorForTests();
  try {
    const stream = await runTurnNextStream(actor as never, "chat", utterance, { conversationId });
    if (!stream.ok || stream.kind !== "stream") throw new Error("expected a stream result");
    const events: Array<{ type: string; value?: unknown }> = [];
    for await (const event of streamTurnEvents(stream, actor.id)) events.push(event as { type: string; value?: unknown });
    const done = events.find((e) => e.type === "done")?.value as { turn_id?: string } | undefined;
    const row = done?.turn_id ? db.select().from(conversationTurns).where(eq(conversationTurns.id, done.turn_id)).get() : undefined;
    const outcomes = row?.outcomes ? (JSON.parse(row.outcomes) as Array<{ packageId: string; status: string }>) : [];
    const toolNames = requests.flatMap((r) => ((r.tools ?? []) as Array<{ function?: { name?: string } }>).map((t) => t.function?.name));
    const doneReply = (events.find((e) => e.type === "done")?.value as { reply?: { text?: string } } | undefined)?.reply?.text ?? "";
    const text = events.filter((e) => e.type === "delta").map((e) => (e as { text?: string }).text ?? "").join("") + doneReply;
    return { requests, outcomes, toolNames, prompt: JSON.stringify(requests.map((r) => r.messages)), text };
  } finally {
    await stub.stop();
  }
}

describe("HOME-07 a package declares the session", () => {
  test("starting from the declaration stores every step with its prompt and check, at step 1 of 3, running", async () => {
    const chat = await newChat();
    const res = await startDeclared(chat);
    expect(res.status).toBe(201);
    const view = (await res.json()) as { label: string; package_id: string; title: string; steps: Array<{ title: string; text: string; check?: string }> };
    expect(view.label).toBe("Step 1 of 3");
    expect(view.package_id).toBe(PKG);
    expect(view.title).toBe("Bake a cake");
    expect(view.steps.map((s) => s.title)).toEqual(["Gather", "Mix", "Bake"]);
    expect(view.steps[0]!.text).toContain("flour, sugar and eggs");
    expect(view.steps[0]!.check).toBe("Ask the person to say all three are out.");
    expect(view.steps[1]!.check).toBeUndefined();
  });

  test("an unknown session id, an undeclared package and a malformed declaration are refused in plain words", async () => {
    const chat = await newChat();
    const missing = await startDeclared(chat, "nope");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toContain("does not declare");
    expect((await startDeclared(chat, "bake", "no-such-package")).status).toBe(404);
    installPackage([{ id: "bake", title: "Bake", steps: [] }]);
    expect((await startDeclared(chat)).status).toBe(400);
    expect((await current(chat)).session).toBeNull();
  });

  test("another person cannot start a session in my chat", async () => {
    const chat = await newChat();
    const other = new TestClient();
    const made = await owner.post("/api/people", { displayName: "Bramble", role: "adult", secret: "correcthorse" });
    expect(made.status).toBe(201);
    await other.post("/api/auth/verify-secret", { personId: ((await made.json()) as { id: string }).id, secret: "correcthorse" });
    expect((await startDeclared(chat, "bake", PKG, other)).status).toBe(404);
  });
});

describe("HOME-07 the position is held across turns and moved only by the model's tool call", () => {
  test("the model is told the current step, its prompt and its check on every turn, and guided_step is offered", async () => {
    const chat = await newChat();
    expect((await startDeclared(chat)).status).toBe(201);
    const r = await turn(chat, "what should I do now", null, "Put the flour, sugar and eggs on the counter, then tell me when they are out.");
    expect(r.toolNames).toContain("guided_step");
    expect(r.prompt).toContain("Step 1 of 3");
    expect(r.prompt).toContain("Put the flour, sugar and eggs on the counter.");
    expect(r.prompt).toContain("Ask the person to say all three are out.");
    expect((await current(chat)).session!.label).toBe("Step 1 of 3");
  });

  test("while a step timer runs the model may offer the next step (plan P65)", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const quiet = await turn(chat, "where am I", null, "Step 1.");
    expect(quiet.prompt).not.toContain("A timer is running");
    expect(createTimer(actor, { label: "Rise", minutes: 10 }).ok).toBe(true);
    const cooking = await turn(chat, "what now while this goes", null, "You can start on step 2.");
    expect(cooking.prompt).toContain("A timer is running");
    expect(cooking.prompt).toContain("Step 2 of 3: Mix");
    expect((await current(chat)).session!.current_step).toBe(1); // offering never moves the step
  });

  test("words alone never move it: 'next' with no tool call leaves the step where it was", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    await turn(chat, "next", null, "Sure.");
    await turn(chat, "start over", null, "Sure.");
    expect((await current(chat)).session!.current_step).toBe(1);
  });

  test("next: an advance call moves to step 2 once the answer is stored, and it survives a fresh read", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const r = await turn(chat, "next", { action: "advance" }, "Step 1 is done. Step 2 of 3 is next: whisk the eggs, then fold in the flour.");
    expect(r.outcomes.some((o) => o.packageId === "guided_step" && o.status === "succeeded")).toBe(true);
    const s = (await current(chat)).session!;
    expect(s.current_step).toBe(2);
    expect(s.label).toBe("Step 2 of 3");
  });

  test("back: a back call returns to step 1 and the answer can say so", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    await turn(chat, "next", { action: "advance" }, "Step 2 of 3 is next.");
    expect((await current(chat)).session!.current_step).toBe(2);
    const r = await turn(chat, "back", { action: "back" }, "Back on step 1 of 3: put the flour, sugar and eggs on the counter.");
    expect(r.outcomes.some((o) => o.packageId === "guided_step" && o.status === "succeeded")).toBe(true);
    expect((await current(chat)).session!.current_step).toBe(1);
  });

  test("start over: a restart call from step 3 returns to step 1", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    await turn(chat, "next", { action: "advance" }, "Step 2 of 3 is next.");
    await turn(chat, "next", { action: "advance" }, "Step 3 of 3 is next.");
    expect((await current(chat)).session!.current_step).toBe(3);
    await turn(chat, "start over", { action: "restart" }, "Starting over at step 1 of 3.");
    const s = (await current(chat)).session!;
    expect(s.current_step).toBe(1);
    expect(s.state).toBe("running");
  });

  test("where was I: a current call changes nothing and the step text reaches the model", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    await turn(chat, "next", { action: "advance" }, "Step 2 of 3 is next.");
    const before = (await current(chat)).session!;
    const r = await turn(chat, "where was I", { action: "current" }, "You are on step 2 of 3: mix.");
    expect(r.outcomes.some((o) => o.packageId === "guided_step" && o.status === "succeeded")).toBe(true);
    expect(r.prompt).toContain("Whisk the eggs, then fold in the flour.");
    const after = (await current(chat)).session!;
    expect(after.current_step).toBe(2);
    expect(after.updated_at).toBe(before.updated_at);
  });

  test("back on step 1 is refused by the tool and nothing moves", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const r = await turn(chat, "back", { action: "back" }, "You are already on the first step.");
    expect(r.outcomes.some((o) => o.packageId === "guided_step" && o.status !== "succeeded")).toBe(true);
    expect((await current(chat)).session!.current_step).toBe(1);
  });

  test("the position is stored with start and last-touched times, which move when the step moves", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const first = (await current(chat)).session!;
    await new Promise((r) => setTimeout(r, 15));
    await turn(chat, "next", { action: "advance" }, "Step 2 of 3 is next.");
    const second = (await current(chat)).session!;
    expect(second.created_at).toBe(first.created_at);
    expect(second.updated_at > first.updated_at).toBe(true);
  });

  test("a paused session injects nothing and offers no tool; resuming brings both back", async () => {
    const chat = await newChat();
    const started = (await (await startDeclared(chat)).json()) as { id: string };
    expect((await owner.post(`/api/guided-sessions/${started.id}/pause`, {})).status).toBe(200);
    const paused = await turn(chat, "hello", null, "Hello.");
    expect(paused.toolNames).not.toContain("guided_step");
    expect(paused.prompt).not.toContain("Bake a cake");
    expect((await owner.post(`/api/guided-sessions/${started.id}/resume`, {})).status).toBe(200);
    const resumed = await turn(chat, "hello", null, "Hello.");
    expect(resumed.toolNames).toContain("guided_step");
    expect(resumed.prompt).toContain("Bake a cake");
  });
});

// A stored turn row: every required column filled by its type, then the ones that matter here.
function turnRow(id: string, conversationId: string, over: Record<string, string | number> = {}): void {
  const columns = sqlite.query("PRAGMA table_info(conversation_turns)").all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
  const values: Record<string, string | number> = { id, person_id: actor.id, surface: "chat", conversation_id: conversationId, user_text: "done", reply_text: "Step 1 is done. Step 2 of 3 is next.", source: "model", status: "done", safety_action: "allow", created_at: new Date().toISOString(), ...over };
  const row: Record<string, string | number> = {};
  for (const c of columns) {
    if (c.name in values) row[c.name] = values[c.name]!;
    else if (c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "x";
  }
  const names = Object.keys(row);
  sqlite.query(`INSERT INTO conversation_turns (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
}
const setTurn = (id: string, set: string, value: string): void => { sqlite.query(`UPDATE conversation_turns SET ${set} = ? WHERE id = ?`).run(value, id); };

describe("HOME-07 review fixes", () => {
  test("the step item is not taint: a guided chat is not untrusted by it, a real page item still is", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const item = guidedStepContextItem(actor.id, chat)!;
    expect(item).not.toBeNull();
    expect(runTaint([item]).untrusted).toBe(false);
    expect(runTaint([item, { source: "page" }]).untrusted).toBe(true);
    expect(runTaint([{ source: "search_result" }]).untrusted).toBe(true);
  });

  test("two overlapping turns: B reading the session cannot drop A's pending advance; A moves the step when A's answer is stored", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    turnRow("turn-a", chat, { status: "running", reply_text: "" });
    expect(requestGuidedAdvance(actor.id, chat, "turn-a")).not.toBeNull();
    turnRow("turn-b", chat, { status: "running", reply_text: "" });
    const out = await runGuidedStepTool({ actor, conversationId: chat, turnId: "turn-b", args: { action: "current" }, callId: "c" });
    expect(out.status).toBe("succeeded");
    expect(getCurrentGuided(actor.id, chat, "turn-b")!.current_step).toBe(1);
    setTurn("turn-a", "status", "done"); setTurn("turn-a", "reply_text", "Step 1 is done. Step 2 of 3 is next.");
    expect(getCurrentGuided(actor.id, chat)!.current_step).toBe(2);
  });

  test("a refused, policy, failed or cancelled answer, or an empty one, never advances; a normal one does", async () => {
    const cases: Array<[string, Record<string, string | number>, number]> = [
      ["safety refuse", { source: "safety_refuse", safety_action: "refuse" }, 1],
      ["policy", { source: "policy" }, 1],
      ["refuse action on a model source", { safety_action: "refuse" }, 1],
      ["failed", { status: "failed" }, 1],
      ["cancelled", { status: "cancelled" }, 1],
      ["empty", { reply_text: "  " }, 1],
      ["normal", {}, 2],
    ];
    for (const [name, over, step] of cases) {
      const chat = await newChat();
      await startDeclared(chat);
      expect(requestGuidedAdvance(actor.id, chat, `turn-${name.replace(/ /g, "-")}`)).not.toBeNull();
      turnRow(`turn-${name.replace(/ /g, "-")}`, chat, over);
      expect([name, getCurrentGuided(actor.id, chat)!.current_step]).toEqual([name, step]);
    }
  });

  test("a running turn that died long ago stops holding a request", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    requestGuidedAdvance(actor.id, chat, "turn-old");
    turnRow("turn-old", chat, { status: "running", reply_text: "", created_at: new Date(Date.now() - 3 * 3600_000).toISOString() });
    expect(getCurrentGuided(actor.id, chat)!.current_step).toBe(1);
    turnRow("turn-new", chat, { status: "running", reply_text: "" });
    expect(requestGuidedAdvance(actor.id, chat, "turn-new")).not.toBeNull();
    setTurn("turn-old", "status", "done"); setTurn("turn-old", "reply_text", "late");
    expect(getCurrentGuided(actor.id, chat)!.current_step).toBe(1);
  });

  test("only the session's own person reads or moves it", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    const made = await owner.post("/api/people", { displayName: "Bramble", role: "adult", secret: "correcthorse" });
    const otherId = ((await made.json()) as { id: string }).id;
    expect(getCurrentGuided(otherId, chat)).toBeNull();
    expect(requestGuidedAdvance(otherId, chat, "turn-x")).toBeNull();
    const out = await runGuidedStepTool({ actor: { id: otherId }, conversationId: chat, turnId: "turn-x", args: { action: "restart" }, callId: "c" });
    expect(out.status).not.toBe("succeeded");
    expect(getCurrentGuided(actor.id, chat)!.current_step).toBe(1);
  });

  test("tainted chat: advance, back and restart are refused by the policy gate and nothing moves; current still answers", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    await turn(chat, "next", { action: "advance" }, "Step 2 of 3 is next.");
    expect((await current(chat)).session!.current_step).toBe(2);
    markConversationTaint(chat, { untrusted: true, private: false });
    for (const action of ["advance", "back", "restart"]) {
      const r = await turn(chat, action, { action }, "Done.");
      expect(r.outcomes.some((o) => o.packageId === "guided_step" && o.status === "succeeded")).toBe(false);
      expect((await current(chat)).session!.current_step).toBe(2);
    }
    // The refused call reaches the person as the true reason and the next step, not a writing-format line.
    const refused = await turnText(chat, "next", { action: "advance" });
    expect(refused).toContain("I can't move the step on my own after reading outside content in this chat.");
    expect(refused).toContain("Use the Next, Back or Start over buttons on the step card.");
    // The person's own click is the intent: the chip's routes still move a tainted chat.
    const sid = ((await current(chat)).session as unknown as { id: string }).id;
    expect((await owner.post(`/api/guided-sessions/${sid}/advance`, {})).status).toBe(200);
    expect((await current(chat)).session!.current_step).toBe(3);
    expect((await owner.post(`/api/guided-sessions/${sid}/back`, {})).status).toBe(200);
    expect((await owner.post(`/api/guided-sessions/${sid}/restart`, {})).status).toBe(200);
    expect((await current(chat)).session!.current_step).toBe(1);
    await owner.post(`/api/guided-sessions/${sid}/advance`, {});
    const read = await turn(chat, "where was I", { action: "current" }, "You are on step 2 of 3.");
    expect(read.outcomes.some((o) => o.packageId === "guided_step" && o.status === "succeeded")).toBe(true);
  });

  test("a legacy pending row holding one bare turn id still applies when that turn is answered", async () => {
    const chat = await newChat();
    await startDeclared(chat);
    sqlite.query("UPDATE guided_sessions SET pending_advance_turn = ? WHERE conversation_id = ?").run("turn-legacy", chat);
    turnRow("turn-legacy", chat, { status: "running", reply_text: "" });
    expect(getCurrentGuided(actor.id, chat, "turn-other")!.current_step).toBe(1);
    setTurn("turn-legacy", "status", "done"); setTurn("turn-legacy", "reply_text", "Step 2 of 3 is next.");
    expect(getCurrentGuided(actor.id, chat)!.current_step).toBe(2);
    expect(sqlite.query("SELECT pending_advance_turn AS p FROM guided_sessions WHERE conversation_id = ?").get(chat)).toEqual({ p: null });
    sqlite.query("UPDATE guided_sessions SET pending_advance_turn = ? WHERE conversation_id = ?").run("turn-gone", chat);
    expect(getCurrentGuided(actor.id, chat, "turn-next")!.current_step).toBe(2);
    expect(sqlite.query("SELECT pending_advance_turn AS p FROM guided_sessions WHERE conversation_id = ?").get(chat)).toEqual({ p: null });
  });

  test("a duplicate session id, a duplicate step id, too many steps and a too-long step are refused with a plain line", async () => {
    const chat = await newChat();
    installPackage([...DECLARED, DECLARED[0]]);
    const dupSession = await startDeclared(chat);
    expect(dupSession.status).toBe(400);
    expect(((await dupSession.json()) as { error: string }).error).toContain("more than once");
    installPackage([{ id: "bake", title: "Bake", steps: [{ id: "a", title: "One", prompt: "x" }, { id: "a", title: "Two", prompt: "y" }] }]);
    const dupStep = await startDeclared(chat);
    expect(dupStep.status).toBe(400);
    expect(((await dupStep.json()) as { error: string }).error).toContain("same step id twice");
    installPackage([{ id: "bake", title: "Bake", steps: Array.from({ length: 51 }, (_, i) => ({ title: `S${i}`, prompt: "x" })) }]);
    expect((await startDeclared(chat)).status).toBe(400);
    installPackage([{ id: "bake", title: "Bake", steps: [{ title: "One", prompt: "x".repeat(2001) }] }]);
    expect((await startDeclared(chat)).status).toBe(400);
    expect((await current(chat)).session).toBeNull();
  });
});
