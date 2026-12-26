// Claude Code row 18: the sign-in runs out in the middle of a turn. The turn stops cleanly with a line that says to reconnect,
// the program session's id is kept, and the next message after reconnecting carries on in the same program session.
import { afterEach, describe, expect, test } from "bun:test";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { alive, claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const RECORDED_SESSION = "7ca873e2-09d2-4ea8-8411-483ce535f849";
type View = { session: { state: string } };

describe("Claude Code row 18: sign-in runs out mid-turn", () => {
  test("the turn ends as a sign-in failure, every open tool step is closed, and the process is gone", async () => {
    const c = claudeRig("expired"); const h = seenHost();
    await expect(runTurn(c, h.host)).rejects.toMatchObject({ reason: "outside_login" });
    const starts = h.streamed.filter((e) => e.kind === "tool_start").length; const ends = h.streamed.filter((e) => e.kind === "tool_end").length;
    expect(starts).toBeGreaterThan(0); expect(ends).toBe(starts);
    await until(() => c.pids().every((p) => !alive(p)));
  });
  test("the person reads what happened and what to do, never the program's own words", async () => {
    const api = await claudeApi("expired"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "plan", worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View).session.state === "failed");
    const messages = JSON.stringify(await (await api.client.get(`/api/code/sessions/${id}/messages`)).json());
    expect(messages).toContain('"type":"stopped","reason":"error","code":"outside_login"'); // the screen shows this code as the line below
    expect(codingFailureLine("outside_login")).toMatch(/reconnect|connect.*again|sign in again/i);
    expect(messages).not.toContain("Authentication required");
  });
  test("after reconnecting, the next message loads the same program session and answers", async () => {
    const api = await claudeApi("expired"); restore = api.restore;
    const { id } = (await (await api.client.post("/api/code/sessions", input({ mode: "plan", worker: "claude-code" }))).json()) as { id: string };
    const state = async (): Promise<string> => ((await (await api.client.get(`/api/code/sessions/${id}`)).json()) as View).session.state;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" });
    await until(async () => (await state()) === "failed");
    api.rig.use("resume"); const from = api.rig.sent().length;
    await api.client.post(`/api/code/sessions/${id}/messages`, { text: "What word did you write?" });
    await until(() => api.rig.sent().slice(from).some((m) => m.method === "session/load"));
    expect(api.rig.sent().slice(from).find((m) => m.method === "session/load")!.params.sessionId).toBe(RECORDED_SESSION);
    await until(async () => (await state()) === "idle");
  }, 30_000);
});
