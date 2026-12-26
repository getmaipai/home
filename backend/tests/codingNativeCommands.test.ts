// P2 item 11: the outside agent's own slash commands reach the composer through a read-only route, and a message that starts with one passes to the adapter unchanged.
// The commands come from the recorded Claude Code adapter's `available_commands_update` (tests/fixtures/acp-claude/commands.ndjson, same shape as the Codex recordings).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __resetNativeCommandsForTests, HOME_COMMANDS, isNativeCommandMessage, leadingCommandOf, nativeCommandsOf, promptFor, recordNativeCommands } from "@/lib/codingNativeCommands";
import { claudeApi, claudeRig, runTurn, seenHost, SESSION, until } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
beforeEach(() => __resetNativeCommandsForTests());
afterEach(() => { restore?.(); restore = null; });
const prompts = (sent: { method?: string; params?: any }[]): string[] => sent.filter((m) => m.method === "session/prompt").map((m) => String(m.params.prompt[0].text)).filter((t) => !t.startsWith("/remote-control"));
const update = (cmds: unknown[]) => ({ sessionUpdate: "available_commands_update", availableCommands: cmds });

describe("P2 item 11: reading the adapter's command list", () => {
  test("names, descriptions and hints are kept; sign-in commands, odd names and repeats are dropped", () => {
    recordNativeCommands("s1", update([
      { name: "review", description: "Review changes", input: { hint: "optional review instructions" } },
      { name: "/init", description: "Make a CLAUDE.md", input: null },
      { name: "logout", description: "Sign out of Codex.", input: null },
      { name: "login", description: "Sign in", input: null },
      { name: "$documents:documents", description: "Edit Word files", input: null },
      { name: "review", description: "again", input: null },
      { name: "bad name", description: "x", input: null },
      { name: "", description: "x" }, { description: "no name" }, null, 7,
    ]));
    expect(nativeCommandsOf("s1")).toEqual([
      { name: "review", description: "Review changes", hint: "optional review instructions" },
      { name: "init", description: "Make a CLAUDE.md", hint: null },
      { name: "$documents:documents", description: "Edit Word files", hint: null },
    ]);
    expect(nativeCommandsOf("other")).toEqual([]);
  });
  test("another kind of update, or a list that is not a list, changes nothing", () => {
    recordNativeCommands("s1", update([{ name: "init", description: "d", input: null }]));
    recordNativeCommands("s1", { sessionUpdate: "plan", entries: [] }); recordNativeCommands("s1", { sessionUpdate: "available_commands_update", availableCommands: "no" }); recordNativeCommands("s1", null);
    expect(nativeCommandsOf("s1").map((c) => c.name)).toEqual(["init"]);
  });
  test("lengths are capped so a huge list or description cannot fill memory", () => {
    recordNativeCommands("s1", update(Array.from({ length: 1000 }, (_, i) => ({ name: `c${i}`, description: "x".repeat(5000), input: { hint: "h".repeat(5000) } }))));
    const list = nativeCommandsOf("s1");
    expect(list.length).toBeLessThanOrEqual(300);
    expect(list[0]!.description.length).toBeLessThanOrEqual(300); expect(list[0]!.hint!.length).toBeLessThanOrEqual(120);
  });
});

describe("P2 item 11: a message that starts with a listed command passes through unchanged", () => {
  test("only a leading /name counts, and only when the agent listed it", () => {
    expect(leadingCommandOf("/review the diff")).toBe("review"); expect(leadingCommandOf("/init")).toBe("init");
    expect(leadingCommandOf("please /review")).toBeNull(); expect(leadingCommandOf(" /review")).toBeNull(); expect(leadingCommandOf("//etc/passwd")).toBeNull(); expect(leadingCommandOf("/")).toBeNull();
    recordNativeCommands("s1", update([{ name: "review", description: "d", input: null }]));
    expect(isNativeCommandMessage("s1", "/review the diff")).toBe(true);
    expect(isNativeCommandMessage("s1", "/reviewer")).toBe(false);
    expect(isNativeCommandMessage("s1", "/nothere")).toBe(false);
    expect(isNativeCommandMessage("s2", "/review")).toBe(false);
  });
  test("Home's own commands keep priority on a name clash: Home's names are never passed to the agent as its own", () => {
    for (const name of ["compact", "status", "plan", "mode", "model", "stop", "new", "todo"]) expect(HOME_COMMANDS).toContain(name);
    recordNativeCommands("s1", update([{ name: "compact", description: "d", input: null }, { name: "plan", description: "d", input: null }, { name: "review", description: "d", input: null }]));
    expect(isNativeCommandMessage("s1", "/compact")).toBe(false);
    expect(isNativeCommandMessage("s1", "/plan")).toBe(false);
    expect(isNativeCommandMessage("s1", "/review")).toBe(true);
  });
  test("Home's earlier-thread summary goes before a plain message but never before a command", () => {
    recordNativeCommands("s1", update([{ name: "review", description: "d", input: null }]));
    expect(promptFor("s1", "SUMMARY\n\n", "fix the bug")).toBe("SUMMARY\n\nfix the bug");
    expect(promptFor("s1", "SUMMARY\n\n", "/review the diff")).toBe("/review the diff");
    expect(promptFor("s1", "SUMMARY\n\n", "/unlisted thing")).toBe("SUMMARY\n\n/unlisted thing");
    expect(promptFor("s1", "", "/review")).toBe("/review");
  });
  test("after a restart (no list yet) a leading /word still goes unchanged, except Home's names and the sign-in commands", () => {
    expect(promptFor("fresh", "SUMMARY\n\n", "/review the diff")).toBe("/review the diff");
    expect(promptFor("fresh", "SUMMARY\n\n", "/logout")).toBe("SUMMARY\n\n/logout");
    expect(promptFor("fresh", "SUMMARY\n\n", "/login")).toBe("SUMMARY\n\n/login");
    expect(promptFor("fresh", "SUMMARY\n\n", "/compact")).toBe("SUMMARY\n\n/compact");
    expect(promptFor("fresh", "SUMMARY\n\n", "plain words")).toBe("SUMMARY\n\nplain words");
  });
  test("through the real ACP agent: the list is read from the adapter before the prompt, and the prompt text reaches the adapter exactly as typed", async () => {
    const rig = claudeRig("commands", { prior: false });
    await runTurn(rig, seenHost().host, "hello");
    expect(nativeCommandsOf(SESSION).map((c) => c.name)).toEqual(["compact", "init", "review", "security-review", "status", "plan", "release-notes:draft"]);
    await runTurn(rig, seenHost().host, "/review the diff");
    expect(prompts(rig.sent())).toEqual(["hello", "/review the diff"]);
  });
});

describe("P2 item 11: GET /api/code/sessions/{id}/commands", () => {
  test("lists the agent's commands per session with Home's clashes marked, read only, and nothing is written to the person's trail", async () => {
    const api = await claudeApi("commands"); restore = api.restore;
    const made = (await (await api.client.post("/api/code/sessions", input({ worker: "claude-code" }))).json()) as { id: string };
    const before = (await (await api.client.get(`/api/code/sessions/${made.id}/commands`)).json()) as any;
    expect(before).toMatchObject({ worker: "claude-code", available: false, commands: [] });
    expect(before.note).toMatch(/after the first message/i);
    await api.client.post(`/api/code/sessions/${made.id}/messages`, { text: "hello" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${made.id}/commands`)).json()) as any).available === true);
    const view = (await (await api.client.get(`/api/code/sessions/${made.id}/commands`)).json()) as { available: boolean; commands: { name: string; description: string; hint: string | null; home_owns_name: boolean }[] };
    const byName = Object.fromEntries(view.commands.map((c) => [c.name, c]));
    expect(Object.keys(byName)).toEqual(["compact", "init", "review", "security-review", "status", "plan", "release-notes:draft"]);
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${made.id}`)).json()) as { session: { state: string } }).session.state === "idle");
    expect(byName.review).toEqual({ name: "review", description: "Review a pull request", hint: "[pull request]", home_owns_name: false });
    expect(byName.compact!.home_owns_name).toBe(true); expect(byName.status!.home_owns_name).toBe(true); expect(byName.plan!.home_owns_name).toBe(true); expect(byName.init!.home_owns_name).toBe(false);
    expect(byName.login).toBeUndefined(); expect(byName.logout).toBeUndefined();
    // Read only, and the names stay out of the audit trail and the transcript.
    expect((await api.client.post(`/api/code/sessions/${made.id}/commands`, {})).status).toBeGreaterThanOrEqual(400);
    const trail = JSON.stringify(await (await api.client.get(`/api/code/sessions/${made.id}/events`)).json());
    expect(trail).not.toContain("security-review"); expect(trail).not.toContain("release-notes");
  });
  test("a message that starts with a listed command reaches the adapter unchanged through the message route", async () => {
    const api = await claudeApi("commands"); restore = api.restore;
    const made = (await (await api.client.post("/api/code/sessions", input({ worker: "claude-code" }))).json()) as { id: string };
    await api.client.post(`/api/code/sessions/${made.id}/messages`, { text: "hello" });
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${made.id}/commands`)).json()) as any).available === true);
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${made.id}`)).json()) as { session: { state: string } }).session.state === "idle");
    await api.client.post(`/api/code/sessions/${made.id}/messages`, { text: "/init" });
    await until(() => prompts(api.rig.sent()).length === 2);
    expect(prompts(api.rig.sent())[1]).toBe("/init");
    await until(async () => ((await (await api.client.get(`/api/code/sessions/${made.id}`)).json()) as { session: { state: string } }).session.state === "idle");
  });
  test("an unknown session is not found", async () => {
    const api = await claudeApi("commands"); restore = api.restore;
    expect((await api.client.get("/api/code/sessions/csess-zzzzzz/commands")).status).toBe(404);
  });
  test("a local-coder session has no agent commands: an empty list, not an error", async () => {
    const api = await claudeApi("commands"); restore = api.restore;
    const made = (await (await api.client.post("/api/code/sessions", input({}))).json()) as { id: string };
    const res = await api.client.get(`/api/code/sessions/${made.id}/commands`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ worker: "local", available: false, commands: [] });
  });
});
