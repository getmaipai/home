// Local coder, row R9 (sub-sessions): helpers of a local session are real `local` sessions nested under it through /api/code/sessions/{id}/children, capped by
// coding.max_children_per_session, one level deep, owner-only, ended with the parent, and their tokens roll up to it. An outside agent (Codex, Claude Code) that calls the Home tool
// start_local_helper gets a `local` child that runs on the local coder and takes a local queue slot. The Pi driver and the turn queue are the real ones over a scripted sandbox.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { grants, people, sessions } from "@/db/schema";
import { isSessionTainted, markSessionTainted } from "@/lib/codingBridge";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { readCodingTranscriptForTurn } from "@/lib/codingTurnTranscript";
import { createCodingSession, getCodingSession, listCodingSessions } from "@/lib/codingSessions";
import { __setExternalCapForTests, __setSessionCapForTests, registerCodingAgent, submitTurn, turnFinished } from "@/lib/codingTurns";
import { callHomeTool, childrenOf, usageWithChildren } from "@/lib/codingChildren";
import type { ExecChunk, ExecSandbox } from "@/lib/codingSandbox";
import type { PersonRow } from "@/types";
import { TestClient } from "../client";
import { fakeAgent } from "../codingFakes";
import { input, isVersionCheck, person as makePerson, settled, versionReply } from "../codingRig";
import { isPiRound, line, localRig, said, usageLine, until } from "./codeLocalRig";

setDefaultTimeout(30_000);

interface PiRound { sessionId: string; message: string; aborted: boolean; ended: boolean }
/** A sandbox whose Pi rounds either hang until their request is aborted (like a Pi that is still working) or answer at once with 100 tokens in and 40 out. */
function sandboxWith(state: { hold: boolean }) {
  const rounds: PiRound[] = [];
  const sandbox: ExecSandbox = {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i) => (async function* (): AsyncIterable<ExecChunk> {
      if (isVersionCheck(i)) { yield* versionReply(); return; }
      if (isPiRound(i)) {
        const round: PiRound = { sessionId: i.sessionId, message: i.argv[4] ?? "", aborted: false, ended: false }; rounds.push(round);
        if (state.hold) {
          await new Promise<void>((resolve) => { if (i.signal.aborted) resolve(); i.signal.addEventListener("abort", () => { round.aborted = true; resolve(); }); });
          round.ended = true; yield { exit: 130 }; return;
        }
        yield { stream: "stdout", text: said("Done.") }; yield { stream: "stdout", text: usageLine(100, 40) };
        round.ended = true;
      }
      yield { exit: 0 };
    })(),
  };
  return { sandbox, rounds };
}

let rig: Awaited<ReturnType<typeof localRig>>; let state = { hold: true }; let pi = sandboxWith(state);
async function start(hold = true) {
  state = { hold }; pi = sandboxWith(state);
  rig = await localRig(() => [], { sandbox: pi.sandbox });
  __setSessionCapForTests(10);
}
afterEach(() => { setOutsideCredentialCheck(null); __setExternalCapForTests(null); __setSessionCapForTests(null); rig?.restore(); });

const clientFor = (who: PersonRow): TestClient => {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
};
type Spawned = { child: { id: string; worker?: string | null; agent_kind: string; parent: { session_id: string; kind: string } | null; parent_session_id: string | null }; turn_id: string };
const spawn = (id: string, brief: string, client = rig.client) => client.post(`/api/code/sessions/${id}/children`, { worker: "local", brief });
const roundOf = (sessionId: string) => pi.rounds.find((r) => r.sessionId === sessionId);

describe("R9 helpers of a local session", () => {
  beforeEach(() => start());

  test("a_local_helper_started_through_the_route_is_a_real_local_session_listed_by_the_parent", async () => {
    const parent = await rig.create();
    const res = await spawn(parent, "Write the parser tests");
    expect(res.status).toBe(201);
    const made = await res.json() as Spawned;
    expect(made.child.parent).toEqual({ session_id: parent, kind: "delegate" }); expect(made.child.parent_session_id).toBe(parent);
    expect(made.child.agent_kind).toBe("local"); expect(made.child.worker ?? "local").toBe("local");
    expect(made.child.id).not.toBe(parent);
    await until(() => roundOf(made.child.id), "the helper's Pi round");
    expect(roundOf(made.child.id)!.message).toContain("Write the parser tests"); // the local coder's agent received the brief
    const view = await (await rig.client.get(`/api/code/sessions/${parent}`)).json() as { children: { session_id: string; worker: string; kind: string; state: string }[] };
    expect(view.children.map((c) => [c.session_id, c.worker, c.kind])).toEqual([[made.child.id, "local", "delegate"]]);
    const listed = await (await rig.client.get(`/api/code/sessions/${parent}/children`)).json() as { children: { session_id: string }[] };
    expect(listed.children.map((c) => c.session_id)).toEqual([made.child.id]);
    expect(getCodingSession(rig.owner, made.child.id)).not.toBeNull(); // it opens as a session of its own
  });

  test("the_cap_from_the_household_setting_refuses_the_next_helper_in_plain_words", async () => {
    setHouseholdSettingValue("coding.max_children_per_session", 2);
    const parent = await rig.create();
    expect((await spawn(parent, "one")).status).toBe(201); expect((await spawn(parent, "two")).status).toBe(201);
    const before = listCodingSessions(rig.owner).length;
    const third = await spawn(parent, "three");
    expect(third.status).toBe(409);
    const message = ((await third.json()) as { error: string }).error;
    expect(message).toMatch(/at most 2 helpers/i); expect(message).toMatch(/delete one/i); expect(message).toMatch(/Settings, AI and media, Coding/);
    expect(listCodingSessions(rig.owner).length).toBe(before); // a refused helper leaves no empty row behind
    // A helper that is deleted frees its place.
    const [first] = childrenOf(rig.owner, parent);
    expect((await rig.client.delete(`/api/code/sessions/${first!.session_id}`)).status).toBeLessThan(300);
    expect((await spawn(parent, "three")).status).toBe(201);
  });

  test("a_helpers_helper_is_refused_because_helpers_do_not_nest", async () => {
    const parent = await rig.create();
    const made = await (await spawn(parent, "part one")).json() as Spawned;
    const before = listCodingSessions(rig.owner).length;
    const nested = await spawn(made.child.id, "nested");
    expect(nested.status).toBe(403);
    expect(((await nested.json()) as { error: string }).error).toMatch(/cannot start helpers of its own.*main session/i);
    expect(listCodingSessions(rig.owner).length).toBe(before);
  });

  test("another_person_cannot_see_or_start_helpers_on_the_session", async () => {
    const parent = await rig.create();
    const made = await (await spawn(parent, "part one")).json() as Spawned;
    const other = clientFor(makePerson("adult"));
    expect((await other.get(`/api/code/sessions/${parent}/children`)).status).toBe(404);
    expect((await spawn(parent, "sneak in", other)).status).toBe(404);
    expect(childrenOf(rig.owner, parent).map((c) => c.session_id)).toEqual([made.child.id]);
  });

  test("stop_on_the_parent_aborts_a_running_helper_and_cancels_a_waiting_one", async () => {
    const parent = await rig.create();
    const a = await (await spawn(parent, "part a")).json() as Spawned; const b = await (await spawn(parent, "part b")).json() as Spawned;
    await until(() => roundOf(a.child.id), "helper a running"); // the local lane runs one round at a time: helper b waits its turn
    expect((await rig.view(b.child.id)).session.state).toBe("queued");
    expect((await rig.client.post(`/api/code/sessions/${parent}/stop`, {})).status).toBe(200);
    await until(() => roundOf(a.child.id)!.ended, "helper a's round ended");
    expect(roundOf(a.child.id)!.aborted).toBe(true);
    await settled(); await settled();
    expect(roundOf(b.child.id)).toBeUndefined(); // the waiting helper never starts after its parent was stopped
    for (const id of [a.child.id, b.child.id]) expect((await rig.view(id)).session.state).toBe("idle");
  });
  test("stop_on_a_busy_parent_leaves_no_helper_to_start_behind_it", async () => {
    const parent = await rig.create();
    await rig.say(parent, "main work"); await until(() => roundOf(parent), "the parent's own round");
    const a = await (await spawn(parent, "part a")).json() as Spawned;
    expect((await rig.view(a.child.id)).session.state).toBe("queued");
    expect((await rig.client.post(`/api/code/sessions/${parent}/stop`, {})).status).toBe(200);
    await until(() => roundOf(parent)!.ended, "the parent's round ended"); await settled(); await settled();
    expect(roundOf(a.child.id)).toBeUndefined();
    expect((await rig.view(a.child.id)).session.state).toBe("idle");
  });

  test("deleting_the_parent_ends_its_helpers_rounds", async () => {
    const parent = await rig.create();
    const a = await (await spawn(parent, "part a")).json() as Spawned;
    await until(() => roundOf(a.child.id), "the helper running");
    expect((await rig.client.delete(`/api/code/sessions/${parent}`)).status).toBeLessThan(300);
    await until(() => roundOf(a.child.id)!.ended, "the helper's round ended");
    expect(roundOf(a.child.id)!.aborted).toBe(true);
  });

  test("the_parents_usage_rolls_up_the_helpers_tokens", async () => {
    state.hold = false;
    const parent = await rig.create();
    const one = await (await spawn(parent, "part 1")).json() as Spawned; const two = await (await spawn(parent, "part 2")).json() as Spawned;
    await turnFinished(one.turn_id); await turnFinished(two.turn_id);
    expect(childrenOf(rig.owner, parent).map((c) => c.usage)).toEqual([{ input_tokens: 100, output_tokens: 40 }, { input_tokens: 100, output_tokens: 40 }]);
    expect(usageWithChildren(rig.owner, parent)).toEqual({ own: { input_tokens: 0, output_tokens: 0 }, children: { input_tokens: 200, output_tokens: 80 }, with_children: { input_tokens: 200, output_tokens: 80 } });
    expect(getCodingSession(rig.owner, parent)!.usage_with_children).toEqual({ input_tokens: 200, output_tokens: 80 });
  });

  test("the_local_coders_own_agent_is_offered_no_mcp_home_tool", async () => {
    const parent = await rig.create();
    await expect(callHomeTool(rig.owner, parent, "start_local_helper", { brief: "x" })).rejects.toThrow(/not offered/i); // Pi has no MCP: it uses the code agent's own tool, below
  });
});

/** What real Pi emits when its start_local_helper tool runs (tests/codingPi.test.ts proves the shape against the pinned Pi). */
const askedForHelper = (brief: string, tool = "start_local_helper") => line({ type: "tool_execution_end", toolName: tool, result: { content: [{ type: "text", text: JSON.stringify({ type: "helper_request", marker: "MAIPAI_START_HELPER", brief, title: "Todo sweep" }) }] } });

describe("R9 the local coder's agent starts a helper by itself", () => {
  let asking = "start_local_helper";
  async function startAsking() {
    asking = "start_local_helper";
    rig = await localRig((round) => [round.message.startsWith("Delegate") ? askedForHelper("Grep for TODOs", asking) : said("Done.")]);
    __setSessionCapForTests(10);
  }
  beforeEach(startAsking);
  const offered = (n: number) => (rig.rounds[n]!.env.PI_TOOLS ?? "").split(",");
  const delegate = async (mode = "ask") => { const parent = await rig.create(mode); await rig.say(parent, "Delegate this"); return parent; };
  const card = (parent: string) => until(async () => (await rig.view(parent)).requests[0], "the approval card");
  const idle = (parent: string) => until(async () => (await rig.view(parent)).session.state === "idle" && rig.rounds.length >= 2, "the parent's turn to end");

  test("ask_mode_shows_a_card_first_and_allow_starts_a_helper_that_asks_for_itself", async () => {
    const parent = await delegate();
    const request = await card(parent);
    expect(request.effect).toBe("command");
    const part = readCodingTranscriptForTurn(rig.owner.id, parent).flatMap((m) => m.parts).find((p) => p.type === "approval") as { session_scope?: boolean; detail?: unknown };
    expect(part.session_scope).toBeUndefined(); // this once only
    expect(JSON.stringify(part.detail)).toContain("Todo sweep"); // the card names the title too
    expect(childrenOf(rig.owner, parent)).toEqual([]); // nothing starts before the answer
    expect(offered(0)).toContain("start_local_helper");
    expect((await rig.answer(parent, request.request_id, { answer: "allow" })).status).toBeLessThan(300);
    await until(() => childrenOf(rig.owner, parent).length === 1 && rig.rounds.length >= 3, "the helper and the parent's next round");
    const [child] = childrenOf(rig.owner, parent);
    expect((await rig.view(child!.session_id)).session.mode).toBe("ask");
    expect(rig.rounds.some((r) => r.message.includes(child!.session_id))).toBe(true); // the parent is told the id
    expect(rig.rounds.find((r) => r.message.includes("Grep for TODOs") && !r.message.startsWith("Delegate"))!.env.PI_TOOLS).not.toContain("start_local_helper"); // a helper is offered none
  });

  test("a_full_session_shows_no_card_and_says_why", async () => {
    setHouseholdSettingValue("coding.max_children_per_session", 1);
    const parent = await rig.create();
    expect((await spawn(parent, "already here")).status).toBe(201);
    await rig.say(parent, "Delegate this");
    await until(() => rig.rounds.some((r) => r.message.includes("at most 1 helper")), "the reason reaching the agent");
    expect((await rig.view(parent)).requests).toEqual([]);
    expect(childrenOf(rig.owner, parent).length).toBe(1);
  });

  test("a_refused_card_starts_nothing", async () => {
    const parent = await delegate();
    await rig.answer(parent, (await card(parent)).request_id, { answer: "deny" });
    await idle(parent);
    expect(childrenOf(rig.owner, parent)).toEqual([]);
    expect(rig.rounds[1]!.message).toContain("not_started");
  });

  test("plan_mode_offers_no_helper_and_starts_none", async () => {
    const parent = await delegate("plan");
    await until(async () => (await rig.view(parent)).session.state === "idle" && rig.rounds.length >= 1, "the turn to end");
    expect(offered(0)).not.toContain("start_local_helper");
    expect(childrenOf(rig.owner, parent)).toEqual([]);
  });

  test("a_teen_with_the_coding_grant_is_offered_no_helper_and_gets_none", async () => {
    const parent = await rig.create();
    db.update(people).set({ role: "teen" }).where(eq(people.id, rig.owner.id)).run();
    const at = new Date().toISOString();
    db.insert(grants).values({ id: "grant-teencode1", person: rig.owner.id, action: "use:code", effect: "allow", grantedByPersonId: rig.owner.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    invalidateSessionCacheForPerson(rig.owner.id);
    await rig.say(parent, "Delegate this");
    await until(() => rig.rounds.length >= 1, "a round"); await settled(); await settled();
    expect(offered(0)).not.toContain("start_local_helper");
    expect(childrenOf(rig.owner, parent)).toEqual([]);
  });

  test("a_command_that_prints_the_marker_is_not_a_request", async () => {
    asking = "bash";
    const parent = await delegate("auto_edit");
    await until(async () => (await rig.view(parent)).session.state === "idle" && rig.rounds.length >= 1, "the turn to end");
    await settled();
    expect(childrenOf(rig.owner, parent)).toEqual([]);
  });

  test("a_helper_of_a_session_that_read_outside_content_starts_tainted", async () => {
    const parent = await rig.create();
    markSessionTainted(parent);
    await rig.say(parent, "Delegate this");
    await rig.answer(parent, (await card(parent)).request_id, { answer: "allow" });
    const child = await until(() => childrenOf(rig.owner, parent)[0], "the helper");
    expect(isSessionTainted(child.session_id)).toBe(true);
  });
});

describe("R9 an outside agent asks for a local helper", () => {
  let codex: ReturnType<typeof fakeAgent>;
  beforeEach(async () => { await start(); codex = fakeAgent(); registerCodingAgent("codex", codex.agent); setOutsideCredentialCheck(() => true); });

  test("the_helper_is_local_runs_on_the_local_coder_and_takes_a_local_slot_not_an_outside_one", async () => {
    __setExternalCapForTests(1);
    const parent = createCodingSession(rig.owner, input({ worker: "codex" }));
    submitTurn(rig.owner, parent.id, "main work"); await settled();
    expect(codex.calls.length).toBe(1); // the outside agent holds the only outside slot
    const made = await callHomeTool(rig.owner, parent.id, "start_local_helper", { brief: "Grep for TODOs" });
    const child = getCodingSession(rig.owner, made.child_session_id)!;
    expect(child.parent).toEqual({ session_id: parent.id, kind: "delegate" }); expect(child.agent_kind).toBe("local"); expect(child.worker ?? "local").toBe("local");
    await until(() => roundOf(made.child_session_id), "the fake Pi receives the helper's round");
    expect(roundOf(made.child_session_id)!.message).toContain("Grep for TODOs");
    expect(codex.calls.length).toBe(1); // nothing new went to the outside agent
    expect(getCodingSession(rig.owner, made.child_session_id)!.state).toBe("working"); // not queued behind the full outside lane
    // With one local slot, the next helper waits for the local lane, while the outside agent keeps its own slot.
    __setSessionCapForTests(1);
    const second = await callHomeTool(rig.owner, parent.id, "start_local_helper", { brief: "Second task" }); await settled();
    expect(getCodingSession(rig.owner, second.child_session_id)!.state).toBe("queued");
    expect(roundOf(second.child_session_id)).toBeUndefined();
    expect(getCodingSession(rig.owner, parent.id)!.state).toBe("working");
    codex.finishAll();
  });
});
