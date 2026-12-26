// Matrix row 3: a Codex permission ask becomes a needs-you card with allow once, allow for this session and deny. Recorded real adapter (fixture `permission`:
// a Home tool passed through MCP, asked in read-only mode; real options were Allow, Allow for this session, Always allow, Cancel).
import { describe, expect, test } from "bun:test";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { codexRig, recorded } from "./fixture";

const realAsk = recorded("permission").find((e) => e.dir === "in" && e.msg.method === "session/request_permission")!.msg.params;
const idOf = (kind: string): string => realAsk.options.find((o: any) => o.kind === kind).optionId;
const answerSent = (rig: ReturnType<typeof codexRig>): any => rig.sent().find((m) => m.id !== undefined && !m.method && m.result?.outcome)?.result.outcome;

describe("Codex row 3: permission", () => {
  test("the ask reaches Home's brake and the card offers the three answers", async () => {
    const rig = codexRig("permission", { answer: "deny" });
    await rig.turn("call home_ping");
    expect(rig.asked.length).toBe(1);
    const card = rig.streamed.find((e) => e.kind === "approval_ask")!;
    expect(CodingEventBody.safeParse(card).success).toBe(true);
    expect((card.detail.options as { id: string }[]).map((o) => o.id)).toEqual(["allow", "allow_session", "reject"]);
  }, 30_000);
  test("deny sends Codex its own reject option", async () => {
    const rig = codexRig("permission", { answer: "deny" }); await rig.turn("call home_ping");
    expect(answerSent(rig)).toEqual({ outcome: "selected", optionId: idOf("reject_once") });
  }, 30_000);
  test("allow sends allow once; Codex's own always-allow is never sent, so nothing is written to the person's Codex settings", async () => {
    const rig = codexRig("permission", { answer: "allow" }); await rig.turn("call home_ping");
    expect(answerSent(rig)).toEqual({ outcome: "selected", optionId: idOf("allow_once") });
    const always = realAsk.options.filter((o: any) => o.kind === "allow_always").map((o: any) => o.optionId);
    expect(always.length).toBe(2);
    expect(always).not.toContain(answerSent(rig).optionId);
  }, 30_000);
});
