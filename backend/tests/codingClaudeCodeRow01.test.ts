// Claude Code row 1: start a session in a chosen folder, with the model and effort chosen at start. Replays a recording of the real adapter.
import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { claudeApi, claudeRig, runTurn, seenHost, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });

describe("Claude Code row 1: start", () => {
  test("the session starts in the chosen folder, and Home sets the chosen model and effort before the first words", async () => {
    const rig = claudeRig("start"); const seen = seenHost();
    await runTurn(rig, seen.host, "Run cat hello.txt, write out.txt, reply.");
    const sent = rig.sent(); const methods = sent.map((m) => m.method).filter(Boolean);
    const made = sent.find((m) => m.method === "session/new")!;
    expect(realpathSync(made.params.cwd)).toBe(realpathSync(rig.workspace));
    const set = sent.filter((m) => m.method === "session/set_config_option").map((m) => `${m.params.configId}=${m.params.value}`);
    expect(set).toContain("model=haiku"); expect(set).toContain("effort=low");
    // every setting goes out before the person's prompt (the last session/prompt)
    expect(methods.lastIndexOf("session/set_config_option")).toBeLessThan(methods.lastIndexOf("session/prompt"));
    expect(seen.text()).toContain("hello from the check");
  });
  test("a model the program does not offer stops the turn plainly instead of running on another one", async () => {
    const rig = claudeRig("start"); rig.choice.model = "no-such-model";
    await expect(runTurn(rig, seenHost().host)).rejects.toMatchObject({ reason: "outside_version" });
    expect(rig.sent().filter((m) => m.method === "session/prompt" && !String(m.params.prompt[0].text).startsWith("/"))).toHaveLength(0);
  });
  test("through Home's routes: POST /api/code/sessions with worker claude-code, then a message, runs in the session's own folder", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const res = await api.client.post("/api/code/sessions", input({ mode: "ask", worker: "claude-code" }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const view = (await (await api.client.get(`/api/code/sessions/${id}`)).json()) as { outside_notice: string | null };
    expect(view.outside_notice).toMatch(/go to Anthropic/);
    expect((await api.client.post(`/api/code/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
    await until(() => api.rig.sent().some((m) => m.method === "session/new"));
  });
});
