// Claude Code row 16: the level can change mid-session. The program itself stays in its own "plan" or "default" (it asks Home every time);
// Home's level answers the asks. Full access is a Home level that answers yes inside the fence; it is never the default and the
// program's own skip-everything mode is never used.
import { afterEach, describe, expect, test } from "bun:test";
import { claudeModeFor } from "@/lib/codingWorkers/claudeCode";
import { claudeApi, claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
const modeSets = (sent: { method?: string; params?: any }[]): string[] => sent.filter((m) => m.method === "session/set_config_option" && m.params.configId === "mode").map((m) => String(m.params.value));

describe("Claude Code row 16: levels", () => {
  test("each Home level maps to one of the program's own modes, and never to its skip-everything modes", () => {
    expect(claudeModeFor("plan")).toBe("plan");
    for (const level of ["ask", "auto_edit", "full_access", "unattended", "measure_first"]) expect(claudeModeFor(level)).toBe("default");
    for (const level of ["plan", "ask", "auto_edit", "full_access", "unattended", "measure_first", "", null]) expect(["auto", "acceptEdits", "bypassPermissions"]).not.toContain(claudeModeFor(level));
  });
  test("a level changed between turns is set on the program at the next turn", async () => {
    const c = claudeRig("start");
    await runTurn(c, seenHost().host);
    c.choice.mode = "plan"; c.use("resume");
    await runTurn(c, seenHost().host);
    expect(modeSets(c.sent())).toEqual(["default", "plan"]);
  });
  test("a new session starts at ask first, and full access is not offered (held for the owner's word): the route refuses it", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const made = (await (await api.client.post("/api/code/sessions", input({ worker: "claude-code" }))).json()) as { id: string };
    const view = (await (await api.client.get(`/api/code/sessions/${made.id}`)).json()) as { session: { mode: string } };
    expect(view.session.mode).toBe("ask");
    expect((await api.client.put(`/api/code/sessions/${made.id}/mode`, { mode: "full_access", confirm: "allow" })).status).toBe(400);
    expect(((await (await api.client.get(`/api/code/sessions/${made.id}`)).json()) as { session: { mode: string } }).session.mode).toBe("ask");
  });
});
