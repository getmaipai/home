// R15 (local coder): PUT /{id}/mode between plan, ask and auto_edit, through the HTTP API with the real Pi driver and a recording sandbox.
// Already worked: the route, the turn-start read of the mode, refusing unattended (not in the route's choices) and refusing a person Code no longer admits.
// Built here: a switch made while a turn runs (a round, or an ask pending) applies from the next round of that same turn; plan strips every allowance and grant.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createPiAgent } from "@/lib/codingPi";
import { markSessionTainted } from "@/lib/codingBridge";
import { listCodingMessages } from "@/lib/codingTranscript";
import { activeTurnOf, setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { TestClient } from "../client";
import { ENV, settled, startRig, isVersionCheck, versionReply } from "../codingRig";

let calls0 = () => 0;
let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
afterEach(() => rig?.restore());
const line = (v: unknown) => JSON.stringify(v) + "\n";
const blockedWrite = (path: string) => line({ type: "tool_execution_end", toolName: "edit", args: { path, edits: [{ oldText: "a", newText: "b" }] }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "edit", path })}` }] } });
const text = (t: string) => line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: t } });
const round = (events: string[], gate?: Promise<void>) => (async function* (): AsyncIterable<ExecChunk> { await gate; for (const t of events) yield { stream: "stdout", text: t }; yield { exit: 0 }; })();

async function fresh(play: (n: number, i: ExecInput) => string[], gate?: Promise<void> | Promise<void>[]) {
  rig = startRig();
  const calls: ExecInput[] = []; let rounds = 0; // only Pi rounds; the sandbox is also used for change counts and test runs after a turn
  const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => { if (isVersionCheck(i)) return versionReply(); if (!i.env?.MAIPAI_APPROVAL) return round([]); calls.push(i); const n = rounds++; return round(play(n, i), Array.isArray(gate) ? gate[n] : n === 0 ? gate : undefined); } };
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "session-secret" }), sandbox });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  calls0 = () => calls.length;
  return calls;
}
const body = (mode: string) => ({ title: "Fix it", mode, repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
const make = async (mode = "ask") => (await (await client.post("/api/code/sessions", { ...body(mode), ...(mode === "auto_edit" ? { confirm: "allow" } : {}) })).json()) as { id: string };
const put = (id: string, mode: string, extra: object = {}) => client.put(`/api/code/sessions/${id}/mode`, { mode, ...extra });
type View = { session: { mode: string }; requests: { request_id: string }[] };
const view = async (id: string) => (await (await client.get(`/api/code/sessions/${id}`)).json()) as View;
const approval = (c: ExecInput) => JSON.parse(c.env!.MAIPAI_APPROVAL!) as { mode: string; allowWrites: boolean; allowCommands: boolean; grants: unknown[] };

describe("R15 modes", () => {
  test("a switch between turns applies to the next turn, and the session view reports the mode", async () => {
    const calls = await fresh(() => [text("done")]);
    const s = await make("ask");
    expect((await view(s.id)).session.mode).toBe("ask");
    expect((await put(s.id, "plan")).status).toBe(200);
    expect((await view(s.id)).session.mode).toBe("plan");
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "look around" }); await settled();
    expect(approval(calls[0]!).mode).toBe("plan");
    const first = activeTurnOf(s.id);
    if (first) await turnFinished(first);
    expect((await put(s.id, "ask")).status).toBe(200);
    expect((await put(s.id, "auto_edit", { confirm: "allow" })).status).toBe(200);
    expect((await view(s.id)).session.mode).toBe("auto_edit");
  });
  test("auto_edit needs the person's Allow first", async () => {
    await fresh(() => [text("x")]);
    const s = await make("ask");
    const res = await put(s.id, "auto_edit");
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("Allow");
    expect((await view(s.id)).session.mode).toBe("ask");
  });
  test("unattended cannot be set by this route", async () => {
    await fresh(() => [text("x")]);
    const s = await make("ask");
    expect((await put(s.id, "unattended", { confirm: "allow" })).status).toBe(400);
    expect((await view(s.id)).session.mode).toBe("ask");
  });
  test("switching to plan while an ask is pending: the ask stays pending as asked, and the next round runs in plan with no write allowed", async () => {
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : [text("Plan only.")]));
    const s = await make("ask");
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write a.txt" }); await settled();
    const turn = activeTurnOf(s.id)!;
    const before = await view(s.id);
    expect(before.requests.length).toBe(1);
    expect(approval(calls[0]!).mode).toBe("ask");
    expect((await put(s.id, "plan")).status).toBe(200);
    const mid = await view(s.id);
    expect(mid.session.mode).toBe("plan");
    expect(mid.requests.map((r) => r.request_id)).toEqual(before.requests.map((r) => r.request_id)); // still pending, not re-asked or dropped
    expect(calls).toHaveLength(1); // the switch did not touch the round in flight
    // The person answers allow under the rule the ask was made under. The next round is the first one that sees plan.
    expect((await client.post(`/api/code/sessions/${s.id}/requests/${before.requests[0]!.request_id}`, { answer: "allow" })).status).toBe(200);
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(2);
    const next = approval(calls[1]!);
    expect(next.mode).toBe("plan");
    expect(next.allowWrites).toBe(false); expect(next.allowCommands).toBe(false);
    expect(next.grants).toEqual([]); // the one-time grant given under ask cannot write once the session is in plan
  });
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); expect(ok()).toBe(true); };
  test("tightening from auto_edit to ask mid-turn is obeyed from the next round: no auto allowances, and the blocked write asks", async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : [text("ok")]), gate);
    const s = await make("auto_edit");
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write" });
    await until(() => calls.length === 1);
    const first = approval(calls[0]!);
    expect(first.mode).toBe("auto_edit"); expect(first.allowWrites).toBe(true); expect(first.allowCommands).toBe(true);
    const turn = activeTurnOf(s.id)!;
    expect((await put(s.id, "ask")).status).toBe(200);
    release();
    // The blocked write now asks the person (the mode is read live), instead of passing silently as it would in auto_edit.
    let held: View = await view(s.id);
    for (let i = 0; i < 200 && held.requests.length === 0; i++) { await new Promise((r) => setTimeout(r, 5)); held = await view(s.id); }
    expect(held.requests.length).toBe(1);
    expect((await client.post(`/api/code/sessions/${s.id}/requests/${held.requests[0]!.request_id}`, { answer: "allow" })).status).toBe(200);
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(2);
    const next = approval(calls[1]!);
    expect(next.mode).toBe("ask");
    expect(next.allowWrites).toBe(false); expect(next.allowCommands).toBe(false);
  });
  test("loosening from ask to auto_edit mid-turn follows the create rule: refused without the person's Allow, applied from the next round with it", async () => {
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : [text("ok")]), gate);
    const s = await make("ask");
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write" });
    await until(() => calls.length === 1);
    const turn = activeTurnOf(s.id)!;
    expect(approval(calls[0]!).allowWrites).toBe(false);
    expect((await put(s.id, "auto_edit")).status).toBe(403); // no Allow: nothing changes
    expect((await view(s.id)).session.mode).toBe("ask");
    expect((await put(s.id, "auto_edit", { confirm: "allow" })).status).toBe(200);
    release();
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(2);
    expect(approval(calls[1]!).mode).toBe("auto_edit");
    expect(approval(calls[1]!).allowWrites).toBe(true);
  });
  // The auto-accept allowance is asked once per mode, not once per round. In a tainted session (a git host repository) the brake asks for a bare `command`, which no
  // session allowance can cover, so a per-round ask would show as a new card every round.
  const cards = (id: string, effect: string) => listCodingMessages(actor.id, id).flatMap((m) => m.parts).filter((p) => p.type === "approval" && p.effect === effect).length;
  const answerNext = async (id: string) => {
    let held: View = await view(id);
    for (let i = 0; i < 200 && held.requests.length === 0; i++) { await new Promise((r) => setTimeout(r, 5)); held = await view(id); }
    expect(held.requests.length).toBe(1);
    expect((await client.post(`/api/code/sessions/${id}/requests/${held.requests[0]!.request_id}`, { answer: "allow" })).status).toBe(200);
  };
  test("tainted auto_edit over three rounds: one card for the auto-accept allowance at turn start, none on rounds 2 and 3", async () => {
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : n === 1 ? [blockedWrite("/workspace/b.txt")] : [text("done")]));
    const s = await make("auto_edit");
    markSessionTainted(s.id);
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write two files" });
    const turn = activeTurnOf(s.id)!;
    await answerNext(s.id); // the one card: may it run commands by itself
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(3);
    expect(cards(s.id, "command")).toBe(1);
    expect(cards(s.id, "file_write")).toBe(0); // the write itself is auto-accepted in this mode
    for (const c of calls) { expect(approval(c).mode).toBe("auto_edit"); expect(approval(c).allowWrites).toBe(true); expect(approval(c).allowCommands).toBe(true); }
    expect((await view(s.id)).requests).toEqual([]);
  });
  test("untainted auto_edit over three rounds shows no card at all", async () => {
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : n === 1 ? [blockedWrite("/workspace/b.txt")] : [text("done")]));
    const s = await make("auto_edit");
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write two files" });
    const turn = activeTurnOf(s.id)!;
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(3);
    expect(cards(s.id, "command")).toBe(0); expect(cards(s.id, "file_write")).toBe(0);
  });
  test("tainted: auto_edit, then ask, then auto_edit again mid-turn: the allowance is asked once more after the switch back, not per round", async () => {
    let g0!: () => void; let g1!: () => void;
    const gates = [new Promise<void>((r) => { g0 = r; }), new Promise<void>((r) => { g1 = r; })];
    const calls = await fresh((n) => (n === 0 ? [blockedWrite("/workspace/a.txt")] : n === 1 ? [blockedWrite("/workspace/b.txt")] : [text("done")]), gates);
    const s = await make("auto_edit");
    markSessionTainted(s.id);
    await client.post(`/api/code/sessions/${s.id}/messages`, { text: "write two files" });
    const turn = activeTurnOf(s.id)!;
    await answerNext(s.id); // turn start: the allowance card, once
    await until(() => calls.length === 1);
    expect(cards(s.id, "command")).toBe(1);
    expect((await put(s.id, "ask")).status).toBe(200);
    g0(); // round 1's blocked write now asks as a write, in ask mode
    await answerNext(s.id);
    await until(() => calls.length === 2);
    expect(approval(calls[1]!).mode).toBe("ask");
    expect(approval(calls[1]!).allowWrites).toBe(false); expect(approval(calls[1]!).allowCommands).toBe(false);
    expect(cards(s.id, "command")).toBe(1); // ask mode asks for no allowance
    expect((await put(s.id, "auto_edit", { confirm: "allow" })).status).toBe(200);
    g1();
    await answerNext(s.id); // the switch back asks for the allowance once more, at the start of the next round
    await turnFinished(turn); await settled();
    expect(calls).toHaveLength(3);
    expect(cards(s.id, "command")).toBe(2);
    expect(cards(s.id, "file_write")).toBe(1);
    expect(approval(calls[2]!).mode).toBe("auto_edit");
    expect(approval(calls[2]!).allowCommands).toBe(true);
  });
  test("a person whose role became teen is refused on every route that changes or runs the session", async () => {
    await fresh(() => [text("x")]);
    const s = await make("ask");
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run();
    invalidateSessionCacheForPerson(actor.id); // what the role-change path does
    const id = s.id;
    const refused = [
      await put(id, "plan"),
      await client.put(`/api/code/sessions/${id}/tier`, { tier: "boost" }),
      await client.post(`/api/code/sessions/${id}/messages`, { text: "hello" }),
      await client.post(`/api/code/sessions/${id}/retry`),
      await client.post(`/api/code/sessions/${id}/resume`),
      await client.post(`/api/code/sessions/${id}/compact`, {}),
      await client.post(`/api/code/sessions/${id}/requests/creq-abc123`, { answer: "allow" }),
    ];
    expect(refused.map((r) => r.status)).toEqual(refused.map(() => 403));
    await settled();
    expect(calls0()).toBe(0);
  });
  test("another person cannot switch a session they do not own", async () => {
    await fresh(() => [text("x")]);
    const s = await make("ask");
    const created = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "whatever123" });
    const nova = new TestClient();
    await nova.post("/api/auth/verify-secret", { personId: ((await created.json()) as { id: string }).id, secret: "whatever123" });
    expect((await nova.put(`/api/code/sessions/${s.id}/mode`, { mode: "plan" })).status).toBe(404);
    expect((await view(s.id)).session.mode).toBe("ask");
  });
});
