// R3: the local coder's approval gate, end to end through the HTTP routes with the real Pi driver over a scripted sandbox.
import { afterEach, describe, expect, test } from "bun:test";
import { listCodingMessages } from "@/lib/codingTranscript";
import { listCodingEvents } from "@/lib/codingEvents";
import { turnFinished } from "@/lib/codingTurns";
import { __setLocalAskTimeoutForTests } from "@/lib/codingLocalAskTimeout";
import { commandsScript, localRig, until } from "./codeLocalRig";

let rig: Awaited<ReturnType<typeof localRig>> | undefined;
afterEach(() => { __setLocalAskTimeoutForTests(null); rig?.restore(); rig = undefined; });
const toolParts = (r: NonNullable<typeof rig>, id: string) => listCodingMessages(r.owner.id, id).flatMap((m) => m.parts).filter((p) => p.type === "tool");
const approvals = (r: NonNullable<typeof rig>, id: string) => listCodingMessages(r.owner.id, id).flatMap((m) => m.parts).filter((p) => p.type === "approval") as { status: string; detail?: string }[];
const waitingRequest = async (r: NonNullable<typeof rig>, id: string) => until(async () => { const v = await r.view(id); return v.requests[0] && v.session.state === "needs_you" ? v.requests[0] : false; }, "a pending request card");

describe("R3 the local coder gate", () => {
  test("an ask is a pending card; allow once runs that one thing and asks again for the next", async () => {
    rig = await localRig(commandsScript(["echo one", "echo two"]));
    const id = await rig.create("ask");
    const sent = await rig.say(id, "run both");
    const first = await waitingRequest(rig, id);
    expect(first.effect).toBe("command");
    expect(approvals(rig, id)).toEqual([expect.objectContaining({ status: "pending", detail: "echo one" })]);
    expect((await rig.answer(id, first.request_id, { answer: "allow", scope: "once" })).status).toBe(200);
    const second = await until(async () => { const v = await rig!.view(id); return v.requests[0] && v.requests[0].request_id !== first.request_id ? v.requests[0] : false; }, "the next ask");
    expect(approvals(rig, id).map((a) => [a.detail, a.status])).toEqual([["echo one", "allowed"], ["echo two", "pending"]]);
    expect((await rig.client.get(`/api/code/sessions/${id}/allowances`).then((r) => r.json()))).toEqual([]);
    await rig.answer(id, second.request_id, { answer: "allow", scope: "once" });
    await turnFinished(sent.body.turn_id!);
    expect(toolParts(rig, id).map((p) => (p as { summary: string }).summary)).toEqual(["echo one", "echo two"]);
  });

  test("allow for the session keeps an allowance that is listed, stops the same ask and can be removed", async () => {
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("ask");
    const t1 = await rig.say(id, "go");
    const card = await waitingRequest(rig, id);
    await rig.answer(id, card.request_id, { answer: "allow", scope: "session" });
    await turnFinished(t1.body.turn_id!);
    const listed = await rig.client.get(`/api/code/sessions/${id}/allowances`).then((r) => r.json()) as { id: string; effect: string; detail: string }[];
    expect(listed).toEqual([expect.objectContaining({ effect: "command", detail: "echo one" })]);
    const t2 = await rig.say(id, "again");
    await turnFinished(t2.body.turn_id!);
    expect(approvals(rig, id)).toHaveLength(1);
    expect((await rig.client.delete(`/api/code/sessions/${id}/allowances/${listed[0]!.id}`)).status).toBe(200);
    expect(await rig.client.get(`/api/code/sessions/${id}/allowances`).then((r) => r.json())).toEqual([]);
    const t3 = await rig.say(id, "third");
    const again = await waitingRequest(rig, id);
    expect(approvals(rig, id)).toHaveLength(2);
    await rig.answer(id, again.request_id, { answer: "deny" });
    await turnFinished(t3.body.turn_id!);
  });

  test("deny runs nothing and the agent is told not to try again", async () => {
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("ask");
    const sent = await rig.say(id, "go");
    const card = await waitingRequest(rig, id);
    await rig.answer(id, card.request_id, { answer: "deny" });
    await turnFinished(sent.body.turn_id!);
    expect(toolParts(rig, id)).toEqual([]);
    expect(approvals(rig, id)[0]!.status).toBe("denied");
    expect(rig.rounds.at(-1)!.message).toContain("Do not try it again");
    expect(rig.rounds.at(-1)!.message).toContain("Do not run anything");
    expect(rig.rounds).toHaveLength(2);
  });

  test("plan mode runs no write and no command, and never asks", async () => {
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("plan");
    const sent = await rig.say(id, "plan it");
    await turnFinished(sent.body.turn_id!);
    expect((await rig.view(id)).requests).toEqual([]);
    expect(approvals(rig, id)).toEqual([]);
    expect(toolParts(rig, id)).toEqual([]);
    const env = rig.rounds[0]!.env;
    expect(JSON.parse(env.MAIPAI_APPROVAL!).mode).toBe("plan");
    expect(env.PI_TOOLS!.split(",")).not.toContain("bash");
    expect(env.PI_TOOLS!.split(",")).not.toContain("write");
    expect(env.PI_TOOLS!.split(",")).not.toContain("edit");
  });

  test("silence is a no: a hub ask nobody answers in time closes as denied, says so plainly and is on the trail", async () => {
    __setLocalAskTimeoutForTests(60);
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("ask");
    const sent = await rig.say(id, "go");
    await waitingRequest(rig, id);
    await turnFinished(sent.body.turn_id!);
    expect((await rig.view(id)).requests).toEqual([]);
    expect((await rig.view(id)).session.state).not.toBe("needs_you");
    expect(approvals(rig, id)[0]!.status).toBe("denied");
    const notice = listCodingMessages(rig.owner.id, id).flatMap((m) => m.parts).find((p) => p.type === "notice") as { text: string } | undefined;
    expect(notice?.text).toMatch(/no answer/i);
    expect(notice?.text).toMatch(/ask again/i);
    expect(toolParts(rig, id)).toEqual([]);
    expect(rig.rounds.at(-1)!.message).toContain("declined");
    expect(listCodingEvents(rig.owner.id, id).some((e) => e.kind === "approval" && (e.detail as { answer?: string }).answer === "timed_out")).toBe(true);
  });

  test("an unattended run keeps asking without a time limit", async () => {
    __setLocalAskTimeoutForTests(30);
    rig = await localRig(commandsScript(["echo one"]));
    const id = await rig.create("unattended");
    await rig.say(id, "go");
    const card = await waitingRequest(rig, id);
    await new Promise((r) => setTimeout(r, 200));
    expect((await rig.view(id)).requests[0]?.request_id).toBe(card.request_id);
    await rig.answer(id, card.request_id, { answer: "deny" });
  });
});
