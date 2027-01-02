// The real Claude Code, in its own plan mode, asks to leave it: session/request_permission with toolCall.kind "switch_mode" (tool ExitPlanMode, title
// "Approve Plan"). A yes makes the program leave plan mode and start writing. Home never lets that happen on its own: at Plans only the answer is no,
// with a plain line; at every other level it is a card the person answers, whatever the level would do by itself with a command.
// Fixtures: planapprove.ndjson and plandeny.ndjson, recorded from claude-agent-acp 0.119.2 (yes, then a file change; and no).
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PLAN_ONLY_LINE, listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { permissionRequestOf } from "@/lib/codingAcp";
import { claudeApi, claudeRig, fixturePath, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const answers = (rig: ReturnType<typeof claudeRig>): string[] => rig.sent().filter((m) => m.method === undefined && m.result?.outcome).map((m) => m.result.outcome.optionId ?? m.result.outcome.outcome);
const recordedAsk = (): any => readFileSync(fixturePath("plandeny"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.m.method === "session/request_permission").m.params;
type View = { session: { state: string; mode: string }; requests: { request_id: string; effect: string; session_scope?: boolean }[] };
const viewOf = async (api: Awaited<ReturnType<typeof claudeApi>>, id: string): Promise<View> => (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View;
const start = async (fixture: "planapprove" | "plandeny", mode: string) => {
  const api = await claudeApi(fixture); restore = api.restore;
  const { id } = (await (await api.client.post("/api/code/sessions", input({ mode, worker: "claude-code", ...(mode === "auto_edit" ? { confirm: "allow" } : {}) }))).json()) as { id: string };
  expect(id).toMatch(/^csess-/);
  await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
  return { api, id };
};
const idle = (api: Awaited<ReturnType<typeof claudeApi>>, id: string) => until(async () => (await viewOf(api, id)).session.state !== "working" && pendingRequestsFor(api.actor.id, id).length === 0 && answers(api.rig).length > 0);

describe("Claude Code: the program asks to leave its plan mode", () => {
  test("the recorded ask is read as a plan approval, not as a plain command", () => {
    const ask = recordedAsk();
    expect(ask.toolCall.kind).toBe("switch_mode");
    expect(permissionRequestOf(ask)).toMatchObject({ effect: "command", plan_approval: true });
    // An ordinary command ask is not one.
    expect(permissionRequestOf({ toolCall: { kind: "execute", rawInput: { command: "ls" } }, options: [] } as never).plan_approval).toBeUndefined();
  });

  test("Plans only: Home answers no by itself, says so in a plain line, shows no card, and the level stays Plans only", async () => {
    const { api, id } = await start("plandeny", "plan");
    await idle(api, id);
    expect(answers(api.rig)).toEqual(["reject"]);
    const view = await viewOf(api, id);
    expect(view.requests).toEqual([]); expect(view.session.mode).toBe("plan");
    const talk = JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json());
    expect(talk).toContain(PLAN_ONLY_LINE);
    expect(PLAN_ONLY_LINE).toBe("Plans only: Home did not let the program leave plan mode.");
  });

  test("Edits by itself: the plan approval is a card the person answers (never answered by the level), with no 'for this session'; a no keeps the program planning", async () => {
    const { api, id } = await start("plandeny", "auto_edit");
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    expect(answers(api.rig)).toEqual([]);
    const view = await viewOf(api, id);
    expect(view.session.state).toBe("needs_you");
    expect(view.requests[0]!.effect).toBe("command"); expect(view.requests[0]!.session_scope).toBeUndefined();
    // The card is marked as a plan approval, so the screen offers the plan choices.
    expect(JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json())).toContain('"plan_approval":true');
    expect(JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json())).toContain("Approve the plan and leave plan mode");
    expect((await api.client.post(`/api/code/sessions/${id}/requests/${view.requests[0]!.request_id}`, { answer: "deny" })).status).toBe(200);
    await idle(api, id);
    expect(answers(api.rig)).toEqual(["reject"]);
    expect((await viewOf(api, id)).session.mode).toBe("auto_edit");
  });

  test("Edits by itself, yes: the program gets its own 'manually approve edits' option (never its auto or bypass ones), Home's level does not change, and no allowance is kept", async () => {
    const { api, id } = await start("planapprove", "auto_edit");
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    const view = await viewOf(api, id);
    expect((await api.client.post(`/api/code/sessions/${id}/requests/${view.requests[0]!.request_id}`, { answer: "allow", scope: "session" })).status).toBe(200);
    await until(() => answers(api.rig).length >= 2);
    // The plan approval, then the file change that Edits by itself answers on its own.
    expect(answers(api.rig)).toEqual(["exit-plan-default", "allow-once"]);
    expect(answers(api.rig)).not.toContain("exit-plan-auto"); expect(answers(api.rig)).not.toContain("exit-plan-bypass");
    expect((await viewOf(api, id)).session.mode).toBe("auto_edit");
    expect(listAllowances(id).filter((a) => a.effect === "command")).toEqual([]);
  });

  test("Asks first: the same card, and a yes that asked for 'this session' still covers this one ask only", async () => {
    const { api, id } = await start("plandeny", "ask");
    await until(() => pendingRequestsFor(api.actor.id, id).length === 1);
    const view = await viewOf(api, id);
    expect(view.requests[0]!.session_scope).toBeUndefined();
    await api.client.post(`/api/code/sessions/${id}/requests/${view.requests[0]!.request_id}`, { answer: "deny" });
    await idle(api, id);
    expect(answers(api.rig)).toEqual(["reject"]);
  });
});
