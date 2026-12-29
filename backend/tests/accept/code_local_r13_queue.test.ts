// R13 (local coder): the message queue and Send now, through the HTTP API.
// Already worked before this slice: queue while a turn runs, list as queued with an id, cancel, run in order when the turn ends, survive a restart,
// Send now at the next completed tool step with the interrupted output kept and marked stopped.
// Built here: Send now while the round waits on an ask (no tool step can end it) closes the ask and stops the round at once.
// Not possible and not faked: steering a live Pi round. One `pi --mode json` process runs per round, so the documented behavior is interrupt, then send.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetCodingTurnsForTests, __setSessionCapForTests, activeTurnOf, setCodingRuntime, turnFinished, turnState } from "@/lib/codingTurns";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { CodingHost } from "@/lib/codingBridge";
import { TestClient } from "../client";
import { fakeAgent } from "../codingFakes";
import { ENV, settled, startRig } from "../codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
const hosts: CodingHost[] = []; const asks: Promise<string>[] = [];
async function fresh(askFirst = false) {
  hosts.length = 0; asks.length = 0;
  rig = startRig({ script: async (host) => { hosts.push(host); if (askFirst && hosts.length === 1) asks.push(host.permit({ effect: "command", detail: { command: "make" } })); } });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => { rig?.restore(); __setSessionCapForTests(null); });

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
const send = async (id: string, text: string) => (await client.post(`/api/code/sessions/${id}/messages`, { text })).json() as Promise<{ turn_id?: string; queued_message_id?: string; position?: number }>;
type View = { queued: { id: string; text: string }[]; requests: { request_id: string }[] };
const view = async (id: string) => (await (await client.get(`/api/code/sessions/${id}`)).json()) as View;
const userTexts = (id: string) => listCodingMessages(actor.id, id).filter((m) => m.role === "user").map((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join(""));

describe("R13 queue (already worked)", () => {
  test("a message sent while a turn runs is listed as queued with an id, and runs next, in order", async () => {
    await fresh();
    const s = await make();
    expect((await send(s.id, "one")).turn_id).toBeTruthy(); await settled();
    const two = await send(s.id, "two"); const three = await send(s.id, "three");
    expect(two.queued_message_id).toMatch(/^cqm-/); expect(three.position).toBe(2);
    expect((await view(s.id)).queued).toEqual([{ id: two.queued_message_id!, text: "two" }, { id: three.queued_message_id!, text: "three" }]);
    const first = activeTurnOf(s.id)!;
    rig.agent.finishAll(); await turnFinished(first); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
    rig.agent.finishAll(); await settled(); rig.agent.finishAll(); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two", "three"]);
    expect(userTexts(s.id)).toEqual(["one", "two", "three"]);
  });
  test("a queued message can be taken back with DELETE /queue/{id}, and it never runs", async () => {
    await fresh();
    const s = await make();
    await send(s.id, "one"); await settled();
    const two = await send(s.id, "two"); const three = await send(s.id, "three");
    expect((await client.delete(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}`)).status).toBe(200);
    expect((await client.delete(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}`)).status).toBe(404);
    expect((await view(s.id)).queued.map((q) => q.id)).toEqual([three.queued_message_id!]);
    const first = activeTurnOf(s.id)!;
    rig.agent.finishAll(); await turnFinished(first); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "three"]);
  });
  test("queued messages survive a restart and run in order", async () => {
    await fresh();
    const s = await make();
    await send(s.id, "one"); await settled();
    const two = await send(s.id, "two"); const three = await send(s.id, "three");
    __resetCodingTurnsForTests();
    const next = fakeAgent();
    setCodingRuntime({ agent: next.agent, sandbox: rig.sandbox.sandbox });
    expect((await view(s.id)).queued.map((q) => q.id)).toEqual([two.queued_message_id!, three.queued_message_id!]);
    await send(s.id, "four"); await settled();
    expect(next.calls.map((c) => c.message)).toEqual(["two"]);
    expect((await view(s.id)).queued.map((q) => q.text)).toEqual(["three", "four"]);
  });
});

describe("R13 Send now", () => {
  test("stops the running round at its next tool step, keeps its partial output marked stopped, and starts the new message", async () => {
    await fresh();
    const s = await make();
    await send(s.id, "one"); await settled();
    const two = await send(s.id, "two");
    const running = activeTurnOf(s.id)!;
    hosts[0]!.emit({ kind: "text", text: "partial answer" });
    expect((await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`)).status).toBe(200);
    hosts[0]!.emit({ kind: "file_write", path: "src/a.ts" });
    await turnFinished(running); await settled();
    expect(turnState(running)).toBe("cancelled");
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
    const agentParts = listCodingMessages(actor.id, s.id).filter((m) => m.role === "agent").flatMap((m) => m.parts);
    expect(agentParts.some((p) => p.type === "text" && p.text.includes("partial answer"))).toBe(true);
    expect(agentParts.some((p) => p.type === "stopped")).toBe(true);
    expect(userTexts(s.id)).toEqual(["one", "two"]);
  });
  test("with a slot cap of one, Send now never opens a gap: the replacement is queued in the same step the old round ends, behind earlier waiters (first come, first served)", async () => {
    await fresh();
    __setSessionCapForTests(1);
    const a = await make();
    await send(a.id, "a-one"); await settled();
    const aTwo = await send(a.id, "a-two");
    const b = await make();
    await send(b.id, "b-one"); await settled(); // waits for the slot, asked before a-two becomes a turn
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["a-one"]);
    const running = activeTurnOf(a.id)!;
    await client.post(`/api/code/sessions/${a.id}/queue/${aTwo.queued_message_id}/now`);
    hosts[0]!.emit({ kind: "command", command: "ls", exit_code: 0, duration_ms: 1 });
    await turnFinished(running); await settled();
    // b-one was waiting first, so it takes the freed slot; a-two is already its own queued turn (not lost, not left in the message queue).
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["a-one", "b-one"]);
    expect((await view(a.id)).queued).toEqual([]);
    expect(activeTurnOf(a.id)).toBeTruthy();
    const bTurn = activeTurnOf(b.id)!;
    rig.agent.finishAll(); await turnFinished(bTurn); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["a-one", "b-one", "a-two"]);
  });
  test("while the round waits on an ask, Send now closes the ask and starts the new message at once", async () => {
    await fresh(true);
    const s = await make();
    await send(s.id, "one"); await settled();
    expect((await view(s.id)).requests.length).toBe(1);
    const two = await send(s.id, "two");
    const running = activeTurnOf(s.id)!;
    expect((await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`)).status).toBe(200);
    await turnFinished(running); await settled();
    expect(await asks[0]).toBe("deny");
    expect((await view(s.id)).requests).toEqual([]);
    expect(turnState(running)).toBe("cancelled");
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
  });
  test("Stop right after Send now, before any tool step ends, stops everything: the promoted message never runs", async () => {
    await fresh();
    const s = await make();
    await send(s.id, "one"); await settled();
    const two = await send(s.id, "two");
    const running = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`);
    await client.post(`/api/code/sessions/${s.id}/stop`);
    await turnFinished(running); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one"]);
  });
  test("with an ask open, Send now has already started the new message, and Stop then ends that one and leaves no ask open", async () => {
    await fresh(true);
    const s = await make();
    await send(s.id, "one"); await settled();
    const two = await send(s.id, "two");
    const running = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/queue/${two.queued_message_id}/now`);
    await turnFinished(running); await settled();
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
    const second = activeTurnOf(s.id)!;
    await client.post(`/api/code/sessions/${s.id}/stop`);
    await turnFinished(second); await settled();
    expect(turnState(second)).toBe("cancelled");
    expect((await view(s.id)).requests).toEqual([]);
    expect(rig.agent.calls.map((c) => c.message)).toEqual(["one", "two"]);
  });
});
