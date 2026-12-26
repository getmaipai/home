// Claude Code row 3: a permission ask is a "needs you" card. Allow once, allow for this session and deny each work. What Home's levels map to is pinned here.
import { afterEach, describe, expect, test } from "bun:test";
import { claudeModeFor } from "@/lib/codingWorkers/claudeCode";
import { listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const answers = (rig: ReturnType<typeof claudeRig>): string[] => rig.sent().filter((m) => m.method === undefined && m.result?.outcome).map((m) => m.result.outcome.optionId ?? m.result.outcome.outcome);

describe("Claude Code row 3: permission asks", () => {
  test("level map: the program always runs in its asking mode, except Plans only; it never runs in a mode that acts with no ask", () => {
    expect(claudeModeFor("ask")).toBe("default");          // Asks first: the program asks, Home shows the card
    expect(claudeModeFor("auto_edit")).toBe("default");    // Edits by itself: the program still asks, Home's brake answers file changes itself
    expect(claudeModeFor("unattended")).toBe("default");   // Works alone: the program still asks, Home's own rules answer
    expect(claudeModeFor("measure_first")).toBe("default");
    expect(claudeModeFor("plan")).toBe("plan");            // Plans only: the program's own plan mode, nothing is written
    for (const mode of ["ask", "auto_edit", "unattended", "plan", "measure_first", "", null]) expect(["auto", "acceptEdits", "bypassPermissions"]).not.toContain(claudeModeFor(mode));
  });
  test("Home puts the program in its asking mode before the first words", async () => {
    const rig = claudeRig("start"); await runTurn(rig, seenHost().host);
    expect(rig.sent().filter((m) => m.method === "session/set_config_option" && m.params.configId === "mode").map((m) => m.params.value)).toEqual(["default"]);
  });
  test("allow once: the ask names the file, offers once, this session and deny, and the program gets its own allow-once option", async () => {
    // The person takes a moment to answer, so the brake holds and the card is shown.
    const rig = claudeRig("start"); const seen = seenHost(async () => { await new Promise((r) => setTimeout(r, 30)); return "allow" as const; });
    await runTurn(rig, seen.host);
    expect(seen.asked).toHaveLength(1); expect(seen.asked[0]!.effect).toBe("file_write"); expect(String(seen.asked[0]!.detail?.path)).toMatch(/out\.txt$/);
    const ask = seen.streamed.find((e) => e.kind === "approval_ask")!;
    expect((ask.detail.options as { id: string }[]).map((o) => o.id)).toEqual(["allow", "allow_session", "reject"]);
    expect(answers(rig)).toEqual(["allow-once"]);
  });
  test("an ask the brake answers at once (an allowance, a level that allows it) shows no card", async () => {
    const rig = claudeRig("start"); const seen = seenHost("allow");
    await runTurn(rig, seen.host);
    expect(seen.asked).toHaveLength(1);
    expect(seen.streamed.some((e) => e.kind === "approval_ask")).toBe(false);
    expect(answers(rig)).toEqual(["allow-once"]);
  });
  test("deny: the program gets its reject option and the tool ends in error", async () => {
    const rig = claudeRig("deny"); const seen = seenHost((r) => (r.effect === "file_write" ? "deny" : "allow"));
    await runTurn(rig, seen.host);
    expect(answers(rig)).toContain("reject");
    expect(seen.streamed.filter((e) => e.kind === "tool_end").some((e) => e.detail.status === "error")).toBe(true);
    // the program's own "allow all edits during this session" option is never sent back: the session allowance is Home's
    expect(answers(rig)).not.toContain("allow-with-updates");
  });
  test("through Home's routes: the session reads needs_you with a card; Allow for this session is kept as Home's allowance and the turn finishes", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    const view = (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string }; requests: { request_id: string; effect: string }[] };
    expect(view.session.state).toBe("needs_you"); expect(view.requests[0]!.effect).toBe("file_write");
    const res = await api.client.post(`/api/code/sessions/${id}/requests/${view.requests[0]!.request_id}`, { answer: "allow", scope: "session" });
    expect(res.status).toBe(200);
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { session: { state: string } }).session.state === "idle");
    expect(listAllowances(id).map((a) => a.effect)).toEqual(["file_write"]);
    expect(answers(api.rig)).toEqual(["allow-once"]);
  });
});
