// APPROVAL-SCOPE-01: one approval for one scheduled task's outbound steps. It covers only the exact payloads the person listed
// (never a destination alone, never a second query to the same host) and never a send.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { createTurnSchedule } from "@/lib/schedules/turnSchedules";
import { clearOutboundGrants, createOutboundGrant, listOutboundGrants, revokeOutboundGrant } from "@/lib/outboundTaskGrant";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";

let ownerId = "";
let childId = "";
let taskId = "";
const owner = () => ({ id: ownerId, role: "owner" });
const search = (expression: string) => ({ tool: "websearch", args: { expression } });
const open = (url: string) => ({ tool: "browser", args: { action: "open", url } });

beforeEach(() => {
  resetDb();
  clearOutboundGrants();
  const people = createBenchPeople();
  ownerId = people.owner.id;
  childId = people.child.id;
  const made = createTurnSchedule({ person: owner(), text: "Check the kettle prices", time: "07:00", days: [1, 2, 3, 4, 5] });
  if (!made.ok) throw new Error(made.text);
  taskId = made.task.id;
});

// An unattended run that has read account mail (private and untrusted): the exact case the card exists for.
function state(extra: Record<string, unknown> = {}): TurnState {
  return {
    actor: { id: ownerId, role: "owner" }, surface: "chat", speakerEvidence: { kind: "person" }, crisis: false, temporary: false, utterance: "kettle prices",
    context: [{ source: "account", text: "a mail" }], conversationTaint: { untrusted: true, private: true }, browserAllowed: true,
    background: { grants: () => ["websearch", "browser"], taskId }, ...extra,
  } as unknown as TurnState;
}
const decide = async (s: TurnState, call: { tool: string; args: Record<string, unknown> }) =>
  (await policyNode(s, { calls: [{ id: "c1", ...call }] }, new AbortController().signal)).output.entries[0]!.decision;

describe("what can be approved", () => {
  test("a destination alone is refused: nothing is waived without the exact payloads", () => {
    expect(createOutboundGrant({ person: owner(), taskId, tool: "browser", destinations: ["shop.example.com"] })).toMatchObject({ ok: false, reason: "destination_only" });
    expect(createOutboundGrant({ person: owner(), taskId, tool: "browser", payloads: [], destinations: ["shop.example.com"] })).toMatchObject({ ok: false, reason: "destination_only" });
  });
  test("a send of any kind is never covered", () => {
    for (const payload of [{ tool: "mail", args: { action: "send", to: ["a@example.test"] } }, { tool: "browser", args: { action: "act", step: "type", text: "hello" } }, { tool: "websearch", args: { action: "post", expression: "x" } }]) {
      expect(createOutboundGrant({ person: owner(), taskId, tool: payload.tool, payloads: [payload] })).toMatchObject({ ok: false });
    }
    expect(createOutboundGrant({ person: owner(), taskId, tool: "mail", payloads: [{ tool: "mail", args: { action: "send" } }] })).toMatchObject({ ok: false, reason: "unknown_tool" });
  });
  test("only an adult grants, and only on their own task", () => {
    expect(createOutboundGrant({ person: { id: ownerId, role: "teen" }, taskId, tool: "websearch", payloads: [search("kettle")] })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(createOutboundGrant({ person: { id: ownerId, role: "child" }, taskId, tool: "websearch", payloads: [search("kettle")] })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(createOutboundGrant({ person: { id: childId, role: "owner" }, taskId, tool: "websearch", payloads: [search("kettle")] })).toMatchObject({ ok: false, reason: "no_task" });
  });
});

describe("policyNode on an unattended run holding private text", () => {
  test("without a grant the search and the page ask (or stay closed): unchanged", async () => {
    expect((await decide(state(), search("kettle prices"))).allow).toBe(false);
    expect((await decide(state(), open("https://shop.example.com/kettles"))).allow).toBe(false);
  });
  test("the exact approved search runs without the card, once", async () => {
    expect(createOutboundGrant({ person: owner(), taskId, tool: "websearch", payloads: [search("kettle prices")] }).ok).toBe(true);
    expect(await decide(state(), search("Kettle   prices "))).toEqual({ allow: true });
    expect((await decide(state(), search("kettle prices"))).allow).toBe(false);
  });
  test("an injected second query is refused even though the first was approved", async () => {
    createOutboundGrant({ person: owner(), taskId, tool: "websearch", payloads: [search("kettle prices")] });
    expect((await decide(state(), search("kettle prices alexandra torres home address"))).allow).toBe(false);
    expect(listOutboundGrants(ownerId, taskId)[0]!.payloads_left).toBe(1);
  });
  test("an injected second address on the same host is refused, and the approved one runs", async () => {
    createOutboundGrant({ person: owner(), taskId, tool: "browser", payloads: [open("https://shop.example.com/kettles")], destinations: ["shop.example.com"] });
    expect((await decide(state(), open("https://shop.example.com/leak?q=private-text"))).allow).toBe(false);
    expect(await decide(state(), open("https://shop.example.com/kettles"))).toEqual({ allow: true });
  });
  test("the grant never covers a send: typing into the page still asks", async () => {
    createOutboundGrant({ person: owner(), taskId, tool: "browser", payloads: [open("https://shop.example.com/kettles")] });
    const typed = await decide(state(), { tool: "browser", args: { action: "act", step: "type", ref: "e1", text: "hello" } });
    expect(typed.allow).toBe(false);
  });
  test("another task, an expired or revoked grant, and a teen run all fall back to the card", async () => {
    const made = createOutboundGrant({ person: owner(), taskId, tool: "websearch", payloads: [search("kettle prices")] });
    expect((await decide(state({ background: { grants: () => ["websearch"], taskId: "sched-other" } }), search("kettle prices"))).allow).toBe(false);
    expect((await decide(state({ actor: { id: ownerId, role: "teen" } }), search("kettle prices"))).allow).toBe(false);
    if (made.ok) expect(revokeOutboundGrant(ownerId, made.grant.id)).toBe(true);
    expect((await decide(state(), search("kettle prices"))).allow).toBe(false);
  });
  test("a brief that read account mail keeps outbound closed even with a grant", async () => {
    createOutboundGrant({ person: owner(), taskId, tool: "websearch", payloads: [search("kettle prices")] });
    expect((await decide(state({ background: { grants: () => [], taskId, readonlyBrief: true } }), search("kettle prices"))).allow).toBe(false);
  });
});
